#!/usr/bin/env bash
set -euo pipefail

# Veilig productie-update-script voor Servicedesk Hub Lite op Debian 13
#
# Eigenschappen:
# - Voorkomt gelijktijdige updates via flock
# - Draait npm install / lint / build in een geïsoleerde staging-map onder een niet-rootgebruiker
# - Houdt de live-applicatie tijdens het bouwen online
# - Stopt de service pas na een geslaagde build
# - Maakt direct vóór activatie een consistente, geverifieerde SQLite-back-up
# - Activeert de nieuwe versie atomair op hetzelfde bestandssysteem
# - Voert een uitgebreide healthcheck uit (service + /api/health + DB + API + frontend)
# - Herstelt automatisch applicatie én database (inclusief WAL/SHM-opruiming) bij elke fout

APP_DIR="${APP_DIR:-/opt/servicedeskhub}"
PREV_DIR="${PREV_DIR:-/opt/servicedeskhub.prev}"
ENV_FILE="${ENV_FILE:-/etc/servicedeskhub/env}"
SERVICE_NAME="${SERVICE_NAME:-servicedeskhub}"
SERVICE_USER="${SERVICE_USER:-servicedesk}"
BRANCH="${BRANCH:-main}"
UPDATE_LOCK_FILE="${UPDATE_LOCK_FILE:-/var/lock/servicedeskhub-update.lock}"
BACKUP_LOCK_FILE="${BACKUP_LOCK_FILE:-/var/lock/servicedeskhub-backup.lock}"
SERVICE_CMD="${SERVICE_CMD:-systemctl}"
FORCE_UPDATE="${1:-}"

if [[ "$(id -u)" -ne 0 && "${ALLOW_NON_ROOT_TEST:-0}" != "1" ]]; then
  echo "[FOUT] Voer dit script uit als root (bijv. sudo servicedesk-update)." >&2
  exit 1
fi

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

PORT="${PORT:-3000}"
DB_PATH="${DATABASE_PATH:-/var/lib/servicedeskhub/hub.db}"
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"
BASE_URL="http://127.0.0.1:${PORT}"

# Kies een niet-rootgebruiker voor npm install / build
select_build_user() {
  if [[ -n "${BUILD_USER:-}" ]]; then
    echo "$BUILD_USER"
    return
  fi
  if id servicedesk-build >/dev/null 2>&1; then
    echo "servicedesk-build"
  elif id nobody >/dev/null 2>&1; then
    echo "nobody"
  else
    echo "$SERVICE_USER"
  fi
}

BUILD_USER_SELECTED="$(select_build_user)"

run_as_build_user() {
  if [[ "$(id -u)" -eq 0 ]]; then
    runuser -u "$BUILD_USER_SELECTED" -- "$@"
  else
    "$@"
  fi
}

# Lockfile voor exclusieve update-uitvoering
if ! touch "$UPDATE_LOCK_FILE" >/dev/null 2>&1; then
  UPDATE_LOCK_FILE="/tmp/servicedeskhub-update.lock"
fi
exec 9>"$UPDATE_LOCK_FILE"
if ! flock -n 9; then
  echo "[FOUT] Er draait al een updateproces (${UPDATE_LOCK_FILE}). Probeer het later opnieuw." >&2
  exit 1
fi

if [[ ! -d "${APP_DIR}/.git" ]]; then
  echo "[FOUT] Geen Git-repository gevonden in ${APP_DIR}." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "[FOUT] Het commando 'curl' ontbreekt maar is vereist voor de healthcheck." >&2
  exit 1
fi

STAGING_ROOT="$(mktemp -d /tmp/servicedeskhub-staging.XXXXXX)"
STAGING_DIR="${STAGING_ROOT}/app"
BUILD_HOME="${STAGING_ROOT}/home"
NEXT_DIR="$(dirname "$APP_DIR")/.$(basename "$APP_DIR").next.$$"

cleanup() {
  rm -rf "$STAGING_ROOT" "$NEXT_DIR"
}
trap cleanup EXIT

service_stop() {
  "$SERVICE_CMD" stop "$SERVICE_NAME" 8>&- 9>&-
  local i
  for ((i = 1; i <= 20; i++)); do
    if ! "$SERVICE_CMD" is-active --quiet "$SERVICE_NAME" 2>/dev/null 8>&- 9>&-; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

service_start() {
  "$SERVICE_CMD" start "$SERVICE_NAME" 8>&- 9>&-
}

get_schema_version() {
  local target_db="$1"
  if [[ ! -f "$target_db" ]]; then
    echo "none"
    return
  fi
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$target_db" "SELECT COALESCE(MAX(version), 0) FROM schema_migrations;" 2>/dev/null || echo "error"
  else
    NODE_PATH="${APP_DIR}/node_modules" node --input-type=module -e "
      import Database from 'better-sqlite3';
      try {
        const db = new Database(process.argv[1], { readonly: true });
        const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get();
        db.close();
        console.log(String(row?.v ?? 0));
      } catch {
        console.log('error');
      }
    " "$target_db" 2>/dev/null || echo "error"
  fi
}

check_db_integrity() {
  local target_db="$1"
  if [[ ! -f "$target_db" ]]; then
    echo "missing"
    return 0
  fi
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$target_db" "PRAGMA integrity_check;" 2>/dev/null || echo "error"
  else
    NODE_PATH="${APP_DIR}/node_modules" node --input-type=module -e "
      import Database from 'better-sqlite3';
      try {
        const db = new Database(process.argv[1], { readonly: true });
        const res = db.pragma('integrity_check', { simple: true });
        db.close();
        console.log(String(res));
      } catch {
        console.log('error');
      }
    " "$target_db" 2>/dev/null || echo "error"
  fi
}

get_db_fingerprint() {
  local target_db="$1"
  local db_hash="missing"
  local wal_hash="missing"
  local schema_ver
  if [[ -f "$target_db" ]]; then
    db_hash="$(sha256sum "$target_db" | awk '{print $1}')"
  fi
  if [[ -f "${target_db}-wal" ]]; then
    wal_hash="$(sha256sum "${target_db}-wal" | awk '{print $1}')"
  fi
  schema_ver="$(get_schema_version "$target_db")"
  echo "${db_hash}:${wal_hash}:${schema_ver}"
}

verify_health() {
  local attempts=20
  local i
  for ((i = 1; i <= attempts; i++)); do
    if ! "$SERVICE_CMD" is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
      sleep 1
      continue
    fi

    local health_json tasks_json events_json html_body asset_path
    health_json="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null || true)"
    if [[ "$health_json" != *'"ok":true'* || "$health_json" != *'"database":"connected"'* ]]; then
      sleep 1
      continue
    fi

    tasks_json="$(curl -fsS --max-time 3 "${BASE_URL}/api/tasks" 2>/dev/null || true)"
    events_json="$(curl -fsS --max-time 3 "${BASE_URL}/api/events" 2>/dev/null || true)"
    if [[ "$tasks_json" != *'"tasks":'* || "$events_json" != *'"events":'* ]]; then
      sleep 1
      continue
    fi

    html_body="$(curl -fsS --max-time 3 "${BASE_URL}/" 2>/dev/null || true)"
    if [[ "$html_body" != *"<title>Servicedesk Hub Lite</title>"* ]]; then
      sleep 1
      continue
    fi

    asset_path="$(echo "$html_body" | grep -oE '/assets/[^"'\'' ]+\.js' | head -n 1 || true)"
    if [[ -n "$asset_path" ]]; then
      if ! curl -fsS --max-time 3 "${BASE_URL}${asset_path}" >/dev/null 2>&1; then
        sleep 1
        continue
      fi
    fi

    return 0
  done
  return 1
}

echo "[1/7] Controleren op updates vanaf GitHub (branch: ${BRANCH})..."
git -c core.hooksPath=/dev/null -C "$APP_DIR" fetch origin "$BRANCH" --quiet

LOCAL_REV="$(git -C "$APP_DIR" rev-parse HEAD)"
REMOTE_REV="$(git -C "$APP_DIR" rev-parse "origin/${BRANCH}")"

if [[ "$LOCAL_REV" == "$REMOTE_REV" && "$FORCE_UPDATE" != "--force" ]]; then
  echo "[OK] Servicedesk Hub Lite is al up-to-date (commit ${LOCAL_REV:0:7})."
  exit 0
fi

echo "[2/7] Update gevonden: ${LOCAL_REV:0:7} -> ${REMOTE_REV:0:7}"

# Bouwen in geïsoleerde staging-map onder niet-rootgebruiker; live-applicatie blijft online!
echo "[3/7] Broncode exporteren naar staging en bouwen als niet-rootgebruiker (${BUILD_USER_SELECTED})..."
mkdir -p "$STAGING_DIR" "$BUILD_HOME"
git -c core.hooksPath=/dev/null -C "$APP_DIR" archive "$REMOTE_REV" | tar --no-same-owner -x -C "$STAGING_DIR"

if [[ "$(id -u)" -eq 0 ]]; then
  chown -R "${BUILD_USER_SELECTED}:${BUILD_USER_SELECTED}" "$STAGING_ROOT" 2>/dev/null || chown -R "$BUILD_USER_SELECTED" "$STAGING_ROOT"
  chmod 700 "$STAGING_ROOT"
fi

if [[ -f "${STAGING_DIR}/package-lock.json" ]]; then
  run_as_build_user env PATH="/usr/local/bin:/usr/bin:/bin" NODE_ENV=development HOME="$BUILD_HOME" npm_config_cache="${BUILD_HOME}/.npm" \
    npm --prefix "$STAGING_DIR" ci --include=dev --no-audit --no-fund
else
  echo "[WAARSCHUWING] Geen package-lock.json gevonden; npm install wordt uitgevoerd."
  run_as_build_user env PATH="/usr/local/bin:/usr/bin:/bin" NODE_ENV=development HOME="$BUILD_HOME" npm_config_cache="${BUILD_HOME}/.npm" \
    npm --prefix "$STAGING_DIR" install --include=dev --no-audit --no-fund
fi

run_as_build_user env PATH="/usr/local/bin:/usr/bin:/bin" NODE_ENV=development HOME="$BUILD_HOME" npm_config_cache="${BUILD_HOME}/.npm" \
  npm --prefix "$STAGING_DIR" run lint
run_as_build_user env PATH="/usr/local/bin:/usr/bin:/bin" NODE_ENV=production HOME="$BUILD_HOME" npm_config_cache="${BUILD_HOME}/.npm" \
  npm --prefix "$STAGING_DIR" run build

if [[ ! -f "${STAGING_DIR}/dist/index.html" || ! -f "${STAGING_DIR}/server.ts" ]]; then
  echo "[FOUT] Build onvolledig (dist/index.html of server.ts ontbreekt). Live-omgeving is niet aangeraakt." >&2
  exit 1
fi

echo "[4/7] Nieuwe release voorbereiden met veilige bestandsrechten..."
mkdir -p "$NEXT_DIR"
cp -a "${STAGING_DIR}/." "$NEXT_DIR/"
cp -a "${APP_DIR}/.git" "${NEXT_DIR}/.git"

# Behoud eventuele lokale mappen buiten productieconfiguratie (indien aanwezig)
if [[ -d "${APP_DIR}/data" ]]; then
  cp -a "${APP_DIR}/data" "${NEXT_DIR}/data"
fi
if [[ -f "${APP_DIR}/.env" ]]; then
  cp -a "${APP_DIR}/.env" "${NEXT_DIR}/.env"
fi

if [[ "$(id -u)" -eq 0 ]]; then
  if id "$SERVICE_USER" >/dev/null 2>&1; then
    chown -R "root:${SERVICE_USER}" "$NEXT_DIR"
  else
    chown -R root:root "$NEXT_DIR"
  fi
  chmod -R u+rwX,go=rX "$NEXT_DIR"
  chmod 755 "${NEXT_DIR}/scripts/backup.sh" "${NEXT_DIR}/scripts/update.sh" "${NEXT_DIR}/scripts/servicedesk-update" 2>/dev/null || true
  chown -R root:root "${NEXT_DIR}/.git"
  chmod -R go-rwx "${NEXT_DIR}/.git"
  if [[ -d "${NEXT_DIR}/data" ]]; then
    if id "$SERVICE_USER" >/dev/null 2>&1; then
      chown -R "${SERVICE_USER}:${SERVICE_USER}" "${NEXT_DIR}/data"
    fi
    chmod 750 "${NEXT_DIR}/data"
  fi
fi

git -c core.hooksPath=/dev/null -c "safe.directory=${NEXT_DIR}" -C "$NEXT_DIR" reset --mixed "$REMOTE_REV" --quiet

# Pas NU de service stoppen (build is al succesvol afgerond)
echo "[5/7] Build geslaagd. Service '${SERVICE_NAME}' stoppen voor consistente back-up en activatie..."
if ! service_stop; then
  echo "[FOUT] Service '${SERVICE_NAME}' kon niet netjes worden gestopt. Update afgebroken vóór activatie." >&2
  exit 1
fi

# Direct vóór activatie een consistente, geverifieerde databaseback-up maken
BACKUP_FILE=""
PRE_DB_FP="$(get_db_fingerprint "$DB_PATH")"
if [[ -f "$DB_PATH" ]]; then
  echo "[6/7] Consistente databaseback-up maken direct vóór activatie..."
  if ! BACKUP_OUTPUT="$("${APP_DIR}/scripts/backup.sh")"; then
    echo "[FOUT] Pre-activatie back-up mislukt. Vorige applicatieversie wordt weer gestart zonder wijzigingen..." >&2
    service_start || true
    exit 1
  fi
  echo "$BACKUP_OUTPUT"
  BACKUP_FILE="$(echo "$BACKUP_OUTPUT" | sed -n 's/^\[OK\] Back-up succesvol opgeslagen en geverifieerd: //p' | tail -n 1)"
else
  echo "[6/7] Nog geen bestaand databasebestand op ${DB_PATH}; back-up overgeslagen."
fi

perform_rollback() {
  local reason="$1"
  echo "[FOUT] ${reason} Automatische rollback wordt gestart..." >&2

  # 1. Stop applicatie altijd eerst voordat bestanden of database worden hersteld
  service_stop || true

  # 2. Herstel vorige werkende applicatieversie
  if [[ -d "$PREV_DIR" ]]; then
    local failed_app_dir="${APP_DIR}.failed.$(date +%Y%m%d-%H%M%S)"
    if [[ -d "$APP_DIR" ]]; then
      mv "$APP_DIR" "$failed_app_dir" 2>/dev/null || rm -rf "$APP_DIR"
    fi
    if mv "$PREV_DIR" "$APP_DIR"; then
      rm -rf "$failed_app_dir"
    else
      echo "[KRITIEK] Kon ${PREV_DIR} niet terugplaatsen naar ${APP_DIR}!" >&2
    fi
  fi

  # 3. Controleer database op wijzigingen, gedeeltelijke migraties of integriteitsfouten
  if [[ -n "$BACKUP_FILE" && -f "$BACKUP_FILE" ]]; then
    local lock_path="$BACKUP_LOCK_FILE"
    if ! touch "$lock_path" >/dev/null 2>&1; then
      lock_path="/tmp/servicedeskhub-backup.lock"
    fi
    exec 8>"$lock_path"
    if flock -w 60 8; then
      local post_db_fp post_integrity
      post_db_fp="$(get_db_fingerprint "$DB_PATH")"
      post_integrity="$(check_db_integrity "$DB_PATH")"

      if [[ "$post_db_fp" != "$PRE_DB_FP" || "$post_integrity" != "ok" ]]; then
        local ts failed_base
        ts="$(date +%Y%m%d-%H%M%S)"
        failed_base="${DB_PATH}.failed.${ts}"
        echo "[WAARSCHUWING] Database is gewijzigd, gemigreerd of beschadigd tijdens mislukte update." >&2
        echo "[INFO] Mislukte database (inclusief WAL/SHM) wordt veiliggesteld met prefix ${failed_base}..." >&2

        [[ -f "$DB_PATH" ]] && cp -a "$DB_PATH" "$failed_base"
        [[ -f "${DB_PATH}-wal" ]] && cp -a "${DB_PATH}-wal" "${failed_base}-wal"
        [[ -f "${DB_PATH}-shm" ]] && cp -a "${DB_PATH}-shm" "${failed_base}-shm"

        # Verwijder oude WAL/SHM-bestanden zodat deze nooit op de herstelde back-up worden toegepast
        rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"

        cp -a "$BACKUP_FILE" "$DB_PATH"
        if [[ "$(id -u)" -eq 0 ]] && id "$SERVICE_USER" >/dev/null 2>&1; then
          chown "${SERVICE_USER}:${SERVICE_USER}" "$DB_PATH"
        fi
        chmod 640 "$DB_PATH"

        local restored_integrity
        restored_integrity="$(check_db_integrity "$DB_PATH")"
        if [[ "$restored_integrity" != "ok" ]]; then
          echo "[KRITIEK] Integriteitscontrole van herstelde database mislukt (${restored_integrity})!" >&2
        else
          echo "[OK] Database succesvol hersteld vanaf geverifieerde back-up: ${BACKUP_FILE}" >&2
        fi
      else
        echo "[INFO] Database is ongewijzigd en integer gebleven; back-up terugzetten niet nodig." >&2
      fi
      exec 8>&-
    else
      echo "[KRITIEK] Kon back-uplock niet verkrijgen voor databaseherstel!" >&2
    fi
  fi

  # 4. Start vorige versie en controleer opnieuw de volledige gezondheid
  if service_start && verify_health; then
    echo "[HERSTELD] Vorige applicatieversie (${LOCAL_REV:0:7}) is succesvol hersteld en volledig gezond." >&2
  else
    echo "[KRITIEK] Ook de rollback-herstart of healthcheck is mislukt! Controleer direct: journalctl -u ${SERVICE_NAME} -n 100 --no-pager" >&2
  fi
}

echo "[7/7] Nieuwe versie atomair activeren, service starten en healthcheck uitvoeren..."

# Vanaf hier elke fout zelf opvangen om gegarandeerd rollback uit te voeren
set +e

rm -rf "$PREV_DIR"
if ! mv "$APP_DIR" "$PREV_DIR"; then
  set -e
  echo "[FOUT] Kon huidige applicatiemap niet verplaatsen naar ${PREV_DIR}. Vorige versie wordt hersteld..." >&2
  service_start || true
  exit 1
fi

if ! mv "$NEXT_DIR" "$APP_DIR"; then
  set -e
  perform_rollback "Activeren van de nieuwe release naar ${APP_DIR} is mislukt."
  exit 1
fi

if ! service_start; then
  set -e
  perform_rollback "Starten van service '${SERVICE_NAME}' met de nieuwe release is mislukt."
  exit 1
fi

if ! verify_health; then
  set -e
  perform_rollback "Uitgebreide healthcheck (service, database, API en frontend) is mislukt."
  exit 1
fi

set -e
echo "[OK] Update naar ${REMOTE_REV:0:7} succesvol geactiveerd en volledig geverifieerd (${HEALTH_URL})."
