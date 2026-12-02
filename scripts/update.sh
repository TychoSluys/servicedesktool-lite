#!/usr/bin/env bash
set -euo pipefail

# Vertrouwd productie-update-script voor Servicedesk Hub Lite op Debian 13
# Installeren als: /usr/local/lib/servicedeskhub/update.sh (buiten de Git-repository)
#
# Eigenschappen:
# - Voorkomt gelijktijdige updates via /run/servicedeskhub/update.lock
# - Draait npm ci / lint / build in een geïsoleerde staging-map uitsluitend als gebruiker servicedesk-build met env -i
# - Controleert staging-bestanden en symbolische links vóór root-bewerkingen
# - Houdt de live-applicatie tijdens het bouwen online
# - Stopt de service pas nadat de build succesvol is afgerond
# - Maakt en verifieert direct vóór activatie een consistente SQLite-back-up (uitgevoerd als servicedesk)
# - Houdt /run/servicedeskhub/backup.lock vast tijdens releasewissel, activatie en eventuele rollback
# - Voert een gecontroleerde mappenwissel uit terwijl de service gestopt is (niet-atomair over meerdere mv-stappen)
# - Voert JSON-gevalideerde healthchecks, verplichte JS-assetcontrole en post-activatie DB-integriteitscontrole uit
# - Voert bij fouten of signalen een strikte rollback uit waarbij de service aantoonbaar gestopt blijft als herstel faalt

umask 022

readonly BUILD_USER="servicedesk-build"
APP_DIR="${APP_DIR:-/opt/servicedeskhub}"
PREV_DIR="${PREV_DIR:-/opt/servicedeskhub.prev}"
ENV_FILE="${ENV_FILE:-/etc/servicedeskhub/env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/servicedeskhub}"
TRUSTED_BACKUP_SCRIPT="${TRUSTED_BACKUP_SCRIPT:-/usr/local/lib/servicedeskhub/backup.sh}"
UPDATE_LOCK_FILE="${UPDATE_LOCK_FILE:-/run/servicedeskhub/update.lock}"
BACKUP_LOCK_FILE="${BACKUP_LOCK_FILE:-/run/servicedeskhub/backup.lock}"
BACKUP_LOCK_TIMEOUT="${BACKUP_LOCK_TIMEOUT:-120}"
SERVICE_NAME="${SERVICE_NAME:-servicedeskhub}"
SERVICE_USER="${SERVICE_USER:-servicedesk}"
BRANCH="${BRANCH:-main}"
SERVICE_CMD="${SERVICE_CMD:-systemctl}"
FORCE_UPDATE="${1:-}"

PHASE="init"
SWAP_STATE="none"
BACKUP_LOCK_HELD=0
UPDATE_LOCK_HELD=0
BACKUP_FILE=""
PRE_DB_FP=""
STAGING_ROOT=""
NEXT_DIR=""
OLD_PREV_DIR=""
LOCAL_REV=""
REMOTE_REV=""

if [[ "$(id -u)" -ne 0 ]]; then
  echo "[FOUT] Voer dit script uit als root (bijv. sudo servicedesk-update)." >&2
  exit 1
fi

if [[ -z "$SERVICE_USER" || "$SERVICE_USER" == "root" ]]; then
  echo "[FOUT] SERVICE_USER mag niet leeg of root zijn." >&2
  exit 1
fi

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  echo "[FOUT] Vereiste servicegebruiker '${SERVICE_USER}' ontbreekt." >&2
  exit 1
fi

if ! id "$BUILD_USER" >/dev/null 2>&1; then
  echo "[FOUT] Vereiste bouwgebruiker '${BUILD_USER}' ontbreekt. Maak deze aan zonder fallback te gebruiken." >&2
  exit 1
fi

if [[ "$(id -u "$BUILD_USER")" -eq 0 || "$BUILD_USER" == "$SERVICE_USER" || "$BUILD_USER" == "nobody" ]]; then
  echo "[FOUT] Ongeldige configuratie voor bouwgebruiker '${BUILD_USER}'." >&2
  exit 1
fi

verify_root_owned_ancestors() {
  local target="$1"
  if [[ "$target" != /* ]]; then
    echo "[FOUT] Pad '${target}' is geen absoluut pad." >&2
    return 1
  fi
  local dir
  dir="$(dirname "$target")"
  local IFS='/'
  read -r -a parts <<< "${dir#/}"
  local current=""
  for part in "${parts[@]}"; do
    [[ -z "$part" ]] && continue
    current="${current}/${part}"
    if [[ ! -d "$current" || -L "$current" ]]; then
      echo "[FOUT] Onveilige bovenliggende map '${current}' (ontbreekt, geen map of symbolische link)." >&2
      return 1
    fi
    local uid mode
    uid="$(stat -c '%u' "$current")"
    mode="$(stat -c '%a' "$current")"
    if [[ "$uid" != "0" ]]; then
      echo "[FOUT] Bovenliggende map '${current}' is geen eigendom van root (uid=${uid})." >&2
      return 1
    fi
    if (( (8#${mode} & 8#6022) != 0 )); then
      echo "[FOUT] Bovenliggende map '${current}' heeft onveilige rechten (${mode})." >&2
      return 1
    fi
  done
}

verify_trusted_root_file() {
  local target="$1"
  local require_exec="${2:-1}"
  if [[ "$target" != /* || ! -f "$target" || -L "$target" ]]; then
    echo "[FOUT] Vertrouwd bestand '${target}' ontbreekt of is een symbolische link." >&2
    return 1
  fi
  verify_root_owned_ancestors "$target"
  local uid mode
  uid="$(stat -c '%u' "$target")"
  mode="$(stat -c '%a' "$target")"
  if [[ "$uid" != "0" ]] || (( (8#${mode} & 8#6022) != 0 )); then
    echo "[FOUT] Onveilig eigendom of schrijfrechten op '${target}' (uid=${uid}, mode=${mode})." >&2
    return 1
  fi
  if [[ "$require_exec" == "1" && ! -x "$target" ]]; then
    echo "[FOUT] Vertrouwd bestand '${target}' is niet uitvoerbaar." >&2
    return 1
  fi
}

verify_self_location() {
  local self_dir self_path
  self_dir="$(cd -P "$(dirname "$0")" && pwd)"
  self_path="${self_dir}/$(basename "$0")"
  verify_trusted_root_file "$self_path" 1
}

read_env_var() {
  local file="$1"
  local key="$2"
  env -i PATH="/usr/bin:/bin" bash -c '
    set -euo pipefail
    set -a
    # shellcheck disable=SC1090
    source "$1"
    set +a
    printf "%s" "${!2:-}"
  ' _ "$file" "$key"
}

verify_self_location
verify_trusted_root_file "$TRUSTED_BACKUP_SCRIPT" 1

# Controleer omgevingsbestand veilig zonder variabelen naar de bouwomgeving te exporteren
if [[ ! -f "$ENV_FILE" || -L "$ENV_FILE" ]]; then
  echo "[FOUT] Omgevingsbestand '${ENV_FILE}' ontbreekt of is een symbolische link." >&2
  exit 1
fi
verify_root_owned_ancestors "$ENV_FILE"
ENV_UID="$(stat -c '%u' "$ENV_FILE")"
ENV_MODE="$(stat -c '%a' "$ENV_FILE")"
if [[ "$ENV_UID" != "0" ]] || (( (8#${ENV_MODE} & 8#6027) != 0 )); then
  echo "[FOUT] Onveilige rechten op omgevingsbestand '${ENV_FILE}' (uid=${ENV_UID}, mode=${ENV_MODE})." >&2
  exit 1
fi

PORT="$(read_env_var "$ENV_FILE" "PORT")"
PORT="${PORT:-3000}"
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo "[FOUT] Ongeldige PORT in ${ENV_FILE}: '${PORT}'." >&2
  exit 1
fi

DB_PATH="$(read_env_var "$ENV_FILE" "DATABASE_PATH")"
DB_PATH="${DB_PATH:-/var/lib/servicedeskhub/hub.db}"
if [[ "$DB_PATH" != /* ]]; then
  echo "[FOUT] DATABASE_PATH moet een absoluut pad zijn: '${DB_PATH}'." >&2
  exit 1
fi

HEALTH_URL="http://127.0.0.1:${PORT}/api/health"
BASE_URL="http://127.0.0.1:${PORT}"

# Controleer verplichte commando's
for cmd in git tar npm node curl flock runuser realpath stat; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[FOUT] Vereist commando '${cmd}' ontbreekt." >&2
    exit 1
  fi
done

# Controleer lockbestanden streng (geen fallback naar /tmp)
validate_lock_paths() {
  local service_uid
  service_uid="$(id -u "$SERVICE_USER")"

  for lf in "$UPDATE_LOCK_FILE" "$BACKUP_LOCK_FILE"; do
    if [[ "$lf" != /* || "$lf" == /tmp/* || "$lf" == /var/tmp/* ]]; then
      echo "[FOUT] Ongeldige locklocatie '${lf}'. Lockbestanden mogen nooit onder /tmp staan." >&2
      return 1
    fi
    verify_root_owned_ancestors "$lf"
    local ldir ldir_mode
    ldir="$(dirname "$lf")"
    ldir_mode="$(stat -c '%a' "$ldir")"
    if (( (8#${ldir_mode} & 8#007) != 0 )); then
      echo "[FOUT] Lockmap '${ldir}' mag niet wereldtoegankelijk zijn (${ldir_mode})." >&2
      return 1
    fi
    if [[ ! -f "$lf" || -L "$lf" ]]; then
      echo "[FOUT] Lockbestand '${lf}' ontbreekt of is een symbolische link. Activeer systemd-tmpfiles (/etc/tmpfiles.d/servicedeskhub.conf)." >&2
      return 1
    fi
  done

  local u_uid u_mode b_uid b_mode
  u_uid="$(stat -c '%u' "$UPDATE_LOCK_FILE")"
  u_mode="$(stat -c '%a' "$UPDATE_LOCK_FILE")"
  if [[ "$u_uid" != "0" ]] || (( (8#${u_mode} & 8#6077) != 0 )); then
    echo "[FOUT] Updatelock '${UPDATE_LOCK_FILE}' heeft onveilig eigendom of rechten (uid=${u_uid}, mode=${u_mode})." >&2
    return 1
  fi

  b_uid="$(stat -c '%u' "$BACKUP_LOCK_FILE")"
  b_mode="$(stat -c '%a' "$BACKUP_LOCK_FILE")"
  if [[ "$b_uid" != "$service_uid" ]] || (( (8#${b_mode} & 8#6007) != 0 )); then
    echo "[FOUT] Back-uplock '${BACKUP_LOCK_FILE}' heeft onveilig eigendom of rechten (uid=${b_uid}, mode=${b_mode})." >&2
    return 1
  fi
}

validate_lock_paths

# Verkrijg exclusieve update-lock (Lockvolgorde: update.lock -> backup.lock, nooit andersom)
exec 9>"$UPDATE_LOCK_FILE"
if ! flock -n 9; then
  echo "[FOUT] Er draait al een updateproces (${UPDATE_LOCK_FILE}). Probeer het later opnieuw." >&2
  exit 1
fi
UPDATE_LOCK_HELD=1

# Controleer doelpaden en rechten van applicatie, database en back-ups
verify_root_owned_ancestors "$APP_DIR"
if [[ ! -d "$APP_DIR" || -L "$APP_DIR" || ! -d "${APP_DIR}/.git" || -L "${APP_DIR}/.git" ]]; then
  echo "[FOUT] Ongeldige applicatiemap of Git-repository in '${APP_DIR}'." >&2
  exit 1
fi
if [[ -L "$PREV_DIR" ]]; then
  echo "[FOUT] '${PREV_DIR}' mag geen symbolische link zijn." >&2
  exit 1
fi

SERVICE_UID="$(id -u "$SERVICE_USER")"
verify_root_owned_ancestors "$(dirname "$DB_PATH")"
DB_DIR="$(dirname "$DB_PATH")"
if [[ ! -d "$DB_DIR" || -L "$DB_DIR" ]]; then
  echo "[FOUT] Databasemap '${DB_DIR}' ontbreekt of is een symbolische link." >&2
  exit 1
fi
if [[ -e "$DB_PATH" && ( ! -f "$DB_PATH" || -L "$DB_PATH" ) ]]; then
  echo "[FOUT] Databasepad '${DB_PATH}' is geen regulier bestand." >&2
  exit 1
fi

verify_root_owned_ancestors "$BACKUP_DIR"
if [[ ! -d "$BACKUP_DIR" || -L "$BACKUP_DIR" ]]; then
  echo "[FOUT] Back-upmap '${BACKUP_DIR}' ontbreekt of is een symbolische link." >&2
  exit 1
fi
BACKUP_DIR_UID="$(stat -c '%u' "$BACKUP_DIR")"
BACKUP_DIR_MODE="$(stat -c '%a' "$BACKUP_DIR")"
if [[ "$BACKUP_DIR_UID" != "$SERVICE_UID" ]] || (( (8#${BACKUP_DIR_MODE} & 8#6007) != 0 )); then
  echo "[FOUT] Back-upmap '${BACKUP_DIR}' moet eigendom zijn van '${SERVICE_USER}' en niet wereldtoegankelijk zijn (uid=${BACKUP_DIR_UID}, mode=${BACKUP_DIR_MODE})." >&2
  exit 1
fi

acquire_backup_lock() {
  if [[ "$BACKUP_LOCK_HELD" == "1" ]]; then
    return 0
  fi
  if ! [[ "$BACKUP_LOCK_TIMEOUT" =~ ^[0-9]+$ ]] || (( BACKUP_LOCK_TIMEOUT < 1 )); then
    BACKUP_LOCK_TIMEOUT=120
  fi
  exec 8>"$BACKUP_LOCK_FILE"
  if ! flock -w "$BACKUP_LOCK_TIMEOUT" 8; then
    exec 8>&-
    return 1
  fi
  BACKUP_LOCK_HELD=1
  return 0
}

release_backup_lock() {
  if [[ "$BACKUP_LOCK_HELD" == "1" ]]; then
    exec 8>&-
    BACKUP_LOCK_HELD=0
  fi
}

release_update_lock() {
  if [[ "$UPDATE_LOCK_HELD" == "1" ]]; then
    exec 9>&-
    UPDATE_LOCK_HELD=0
  fi
}

service_is_stopped() {
  if "$SERVICE_CMD" show -p ActiveState --value "$SERVICE_NAME" >/dev/null 2>&1 8>&- 9>&-; then
    local active_state
    active_state="$("$SERVICE_CMD" show -p ActiveState --value "$SERVICE_NAME" 2>/dev/null 8>&- 9>&- || echo "unknown")"
    [[ "$active_state" == "inactive" || "$active_state" == "failed" ]]
  else
    ! "$SERVICE_CMD" is-active --quiet "$SERVICE_NAME" 2>/dev/null 8>&- 9>&-
  fi
}

ensure_service_stopped() {
  if ! "$SERVICE_CMD" stop "$SERVICE_NAME" 8>&- 9>&-; then
    return 1
  fi
  local i
  for ((i = 1; i <= 30; i++)); do
    if service_is_stopped; then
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
    runuser -u "$SERVICE_USER" -- sqlite3 "$target_db" "SELECT COALESCE(MAX(version), 0) FROM schema_migrations;" 2>/dev/null || echo "error"
  else
    runuser -u "$SERVICE_USER" -- env -i PATH="/usr/local/bin:/usr/bin:/bin" NODE_PATH="${APP_DIR}/node_modules" node --input-type=module -e "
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
  local node_modules_dir="${2:-${APP_DIR}/node_modules}"
  if [[ ! -f "$target_db" ]]; then
    echo "missing"
    return 0
  fi
  if command -v sqlite3 >/dev/null 2>&1; then
    runuser -u "$SERVICE_USER" -- sqlite3 "$target_db" ".timeout 5000" "PRAGMA integrity_check;" 2>/dev/null || echo "error"
  else
    runuser -u "$SERVICE_USER" -- env -i PATH="/usr/local/bin:/usr/bin:/bin" NODE_PATH="$node_modules_dir" node --input-type=module -e "
      import Database from 'better-sqlite3';
      try {
        const db = new Database(process.argv[1], { readonly: true, timeout: 5000 });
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

validate_json_health() {
  node -e "
    const fs = require('node:fs');
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (!data || data.ok !== true || data.status !== 'healthy' || data.database !== 'connected') {
      process.exit(1);
    }
  " 2>/dev/null
}

validate_json_array_key() {
  local key="$1"
  node -e "
    const fs = require('node:fs');
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (!data || typeof data !== 'object' || !Array.isArray(data[process.argv[1]])) {
      process.exit(1);
    }
  " "$key" 2>/dev/null
}

verify_health() {
  local attempts=20
  local i
  for ((i = 1; i <= attempts; i++)); do
    if service_is_stopped; then
      sleep 1
      continue
    fi

    local health_json tasks_json events_json html_body asset_path asset_body
    health_json="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null || true)"
    if [[ -z "$health_json" ]] || ! validate_json_health <<< "$health_json"; then
      sleep 1
      continue
    fi

    tasks_json="$(curl -fsS --max-time 3 "${BASE_URL}/api/tasks" 2>/dev/null || true)"
    if [[ -z "$tasks_json" ]] || ! validate_json_array_key "tasks" <<< "$tasks_json"; then
      sleep 1
      continue
    fi

    events_json="$(curl -fsS --max-time 3 "${BASE_URL}/api/events" 2>/dev/null || true)"
    if [[ -z "$events_json" ]] || ! validate_json_array_key "events" <<< "$events_json"; then
      sleep 1
      continue
    fi

    html_body="$(curl -fsS --max-time 3 "${BASE_URL}/" 2>/dev/null || true)"
    if [[ "$html_body" != *"<title>Servicedesk Hub Lite</title>"* ]]; then
      sleep 1
      continue
    fi

    asset_path="$(printf '%s' "$html_body" | grep -oE '/assets/[^"'\'' <>]+\.js' | head -n 1 || true)"
    if [[ -z "$asset_path" ]]; then
      sleep 1
      continue
    fi

    local asset_hdr_file
    asset_hdr_file="$(mktemp /tmp/servicedeskhub-hdr.XXXXXX)"
    asset_body="$(curl -fsS -D "$asset_hdr_file" --max-time 3 "${BASE_URL}${asset_path}" 2>/dev/null || true)"
    if [[ -z "$asset_body" ]] || ! grep -qiE '^content-type:.*(javascript|ecmascript)' "$asset_hdr_file"; then
      rm -f "$asset_hdr_file"
      sleep 1
      continue
    fi
    rm -f "$asset_hdr_file"

    return 0
  done
  return 1
}

verify_and_lock_staging() {
  if [[ ! -d "$STAGING_DIR" || -L "$STAGING_DIR" ]]; then
    echo "[FOUT] Stagingmap '${STAGING_DIR}' ontbreekt of is een symbolische link." >&2
    return 1
  fi

  # Ontneem servicedesk-build direct schrijfrechten voordat root inspecteert/kopieert
  chown -hR root:root "$STAGING_DIR"
  chmod 0755 "$STAGING_DIR"
  rm -rf "$BUILD_HOME" "$BUILD_TMP"

  local bad_special bad_suid bad_symlink
  bad_special="$(find "$STAGING_DIR" \( -type b -o -type c -o -type p -o -type s \) -print -quit)"
  if [[ -n "$bad_special" ]]; then
    echo "[FOUT] Onveilig speciaal bestandstype gevonden in staging: ${bad_special}" >&2
    return 1
  fi

  bad_suid="$(find "$STAGING_DIR" -perm /6000 -print -quit)"
  if [[ -n "$bad_suid" ]]; then
    echo "[FOUT] Bestand met setuid/setgid-bit gevonden in staging: ${bad_suid}" >&2
    return 1
  fi

  bad_symlink="$(find "$STAGING_DIR" -path "${STAGING_DIR}/node_modules" -prune -o -type l -print -quit)"
  if [[ -n "$bad_symlink" ]]; then
    echo "[FOUT] Onverwachte symbolische link buiten node_modules gevonden in staging: ${bad_symlink}" >&2
    return 1
  fi

  if [[ -d "${STAGING_DIR}/node_modules" ]]; then
    local link resolved
    while IFS= read -r -d '' link; do
      resolved="$(realpath -m -- "$link")"
      if [[ "$resolved" != "${STAGING_DIR}"/* ]]; then
        echo "[FOUT] Onveilige symbolische link gevonden in staging: ${link} -> ${resolved}" >&2
        return 1
      fi
    done < <(find "${STAGING_DIR}/node_modules" -type l -print0)
  fi

  local req_file
  for req_file in "${STAGING_DIR}/dist/index.html" "${STAGING_DIR}/server.ts" "${STAGING_DIR}/package.json" "${STAGING_DIR}/package-lock.json"; do
    if [[ ! -f "$req_file" || -L "$req_file" ]]; then
      echo "[FOUT] Vereist releasebestand ontbreekt of is een symbolische link: ${req_file}" >&2
      return 1
    fi
  done
}

restore_database_if_needed() {
  local post_db_fp post_integrity
  post_db_fp="$(get_db_fingerprint "$DB_PATH")"
  post_integrity="$(check_db_integrity "$DB_PATH")"

  if [[ "$post_db_fp" == "$PRE_DB_FP" && "$post_integrity" == "ok" ]]; then
    echo "[INFO] Database is ongewijzigd en integer gebleven; back-up terugzetten niet nodig." >&2
    return 0
  fi

  if [[ "$post_db_fp" == "$PRE_DB_FP" && "$post_integrity" == "missing" && -z "$BACKUP_FILE" ]]; then
    echo "[INFO] Nog geen databasebestand aanwezig." >&2
    return 0
  fi

  if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" || -L "$BACKUP_FILE" ]]; then
    echo "[KRITIEK] Database is gewijzigd/beschadigd (${post_integrity}), maar geen geldige pre-activatieback-up beschikbaar!" >&2
    return 1
  fi

  if [[ "$(check_db_integrity "$BACKUP_FILE")" != "ok" ]]; then
    echo "[KRITIEK] Pre-activatieback-up '${BACKUP_FILE}' faalt integriteitscontrole vóór herstel!" >&2
    return 1
  fi

  local ts failed_base tmp_restore
  ts="$(date +%Y%m%d-%H%M%S)"
  failed_base="${DB_PATH}.failed.${ts}"

  echo "[WAARSCHUWING] Database is gewijzigd, gemigreerd of beschadigd tijdens mislukte update." >&2
  echo "[INFO] Mislukte database (inclusief WAL/SHM) wordt veiliggesteld met prefix ${failed_base}..." >&2

  if [[ -f "$DB_PATH" ]] && ! cp -a "$DB_PATH" "$failed_base"; then
    echo "[KRITIEK] Kon mislukte database niet veiligstellen naar ${failed_base}!" >&2
    return 1
  fi
  if [[ -f "${DB_PATH}-wal" ]] && ! cp -a "${DB_PATH}-wal" "${failed_base}-wal"; then
    echo "[KRITIEK] Kon mislukte WAL niet veiligstellen naar ${failed_base}-wal!" >&2
    return 1
  fi
  if [[ -f "${DB_PATH}-shm" ]] && ! cp -a "${DB_PATH}-shm" "${failed_base}-shm"; then
    echo "[KRITIEK] Kon mislukte SHM niet veiligstellen naar ${failed_base}-shm!" >&2
    return 1
  fi

  if ! rm -f "${DB_PATH}-wal" "${DB_PATH}-shm" || [[ -e "${DB_PATH}-wal" || -e "${DB_PATH}-shm" ]]; then
    echo "[KRITIEK] Kon oude WAL/SHM-bestanden niet verwijderen vóór databaseherstel!" >&2
    return 1
  fi

  tmp_restore="$(mktemp "${DB_DIR}/.hub-restore.XXXXXXXXXX.tmp")"
  if ! cp -a "$BACKUP_FILE" "$tmp_restore"; then
    rm -f "$tmp_restore"
    echo "[KRITIEK] Kon back-upbestand niet kopiëren naar tijdelijk herstelpad!" >&2
    return 1
  fi
  if ! chown "${SERVICE_USER}:${SERVICE_USER}" "$tmp_restore" || ! chmod 640 "$tmp_restore"; then
    rm -f "$tmp_restore"
    echo "[KRITIEK] Kon eigendom/rechten van herstelde database niet instellen!" >&2
    return 1
  fi
  if [[ "$(check_db_integrity "$tmp_restore")" != "ok" ]]; then
    rm -f "$tmp_restore"
    echo "[KRITIEK] Integriteitscontrole van gekopieerd herstelbestand mislukt!" >&2
    return 1
  fi
  if ! mv -f "$tmp_restore" "$DB_PATH"; then
    rm -f "$tmp_restore"
    echo "[KRITIEK] Kon herstelde database niet verplaatsen naar ${DB_PATH}!" >&2
    return 1
  fi
  if [[ "$(check_db_integrity "$DB_PATH")" != "ok" ]]; then
    echo "[KRITIEK] Eindcontrole op herstelde database '${DB_PATH}' is mislukt!" >&2
    return 1
  fi

  echo "[OK] Database succesvol hersteld en geverifieerd vanaf: ${BACKUP_FILE}" >&2
  return 0
}

perform_rollback() {
  local reason="$1"
  PHASE="rolling_back"
  trap '' INT TERM HUP

  echo "[FOUT] ${reason} Strikte rollback wordt gestart..." >&2

  # 1. Stop applicatie ALTIJD aantoonbaar; nooit negeren met || true
  if ! ensure_service_stopped; then
    echo "[KRITIEK] Service '${SERVICE_NAME}' kon NIET gegarandeerd worden gestopt. Databaseherstel en herstart worden afgebroken om databasenecrotisatie/corruptie te voorkomen!" >&2
    return 1
  fi

  # 2. Verkrijg of behoud back-uplock voordat bestanden/DB worden hersteld
  if ! acquire_backup_lock; then
    echo "[KRITIEK] Back-uplock (${BACKUP_LOCK_FILE}) kon NIET worden verkregen. Databaseherstel en herstart worden afgebroken!" >&2
    return 1
  fi

  # 3. Herstel vorige werkende applicatieversie volgens SWAP_STATE
  if [[ "$SWAP_STATE" == "next_moved_to_app" ]]; then
    if [[ ! -d "$PREV_DIR" || -L "$PREV_DIR" ]]; then
      echo "[KRITIEK] Vorige release '${PREV_DIR}' ontbreekt of is ongeldig. Herstel afgebroken; service wordt NIET gestart!" >&2
      return 1
    fi
    local failed_app_dir="${APP_DIR}.failed.$(date +%Y%m%d-%H%M%S)"
    if [[ -e "$APP_DIR" ]]; then
      if ! mv "$APP_DIR" "$failed_app_dir"; then
        echo "[KRITIEK] Kon mislukte release '${APP_DIR}' niet verplaatsen naar '${failed_app_dir}'. Service wordt NIET gestart!" >&2
        return 1
      fi
    fi
    if ! mv "$PREV_DIR" "$APP_DIR"; then
      echo "[KRITIEK] Kon '${PREV_DIR}' niet terugplaatsen naar '${APP_DIR}'. Service wordt NIET gestart!" >&2
      return 1
    fi
    if ! rm -rf "$failed_app_dir"; then
      echo "[WAARSCHUWING] Kon mislukte releasemap '${failed_app_dir}' niet opschonen." >&2
    fi
    if [[ -n "$OLD_PREV_DIR" && -d "$OLD_PREV_DIR" ]]; then
      mv "$OLD_PREV_DIR" "$PREV_DIR" || echo "[WAARSCHUWING] Kon oudere '${OLD_PREV_DIR}' niet terugzetten naar '${PREV_DIR}'." >&2
    fi
  elif [[ "$SWAP_STATE" == "app_moved_to_prev" ]]; then
    if [[ ! -d "$PREV_DIR" || -L "$PREV_DIR" ]]; then
      echo "[KRITIEK] Originele release '${PREV_DIR}' ontbreekt tijdens gedeeltelijke wissel. Service wordt NIET gestart!" >&2
      return 1
    fi
    if ! mv "$PREV_DIR" "$APP_DIR"; then
      echo "[KRITIEK] Kon originele release '${PREV_DIR}' niet terugplaatsen naar '${APP_DIR}'. Service wordt NIET gestart!" >&2
      return 1
    fi
    if [[ -n "$OLD_PREV_DIR" && -d "$OLD_PREV_DIR" ]]; then
      mv "$OLD_PREV_DIR" "$PREV_DIR" || echo "[WAARSCHUWING] Kon oudere '${OLD_PREV_DIR}' niet terugzetten naar '${PREV_DIR}'." >&2
    fi
  fi

  # 4. Controleer en herstel database (alleen terwijl service gegarandeerd gestopt is en lock vaststaat)
  if ! restore_database_if_needed; then
    echo "[KRITIEK] Databaseherstel of integriteitscontrole is mislukt. Service '${SERVICE_NAME}' blijft GESTOPT!" >&2
    return 1
  fi

  # 5. Start pas wanneer applicatieherstel, lock én database-integriteit 100% geslaagd zijn
  if ! service_start; then
    echo "[KRITIEK] Herstarten van vorige release is mislukt!" >&2
    return 1
  fi

  if ! verify_health; then
    echo "[KRITIEK] Healthcheck na rollback is mislukt!" >&2
    return 1
  fi

  if [[ -f "$DB_PATH" && "$(check_db_integrity "$DB_PATH")" != "ok" ]]; then
    echo "[KRITIEK] Database-integriteitscontrole na rollback-herstart is mislukt!" >&2
    return 1
  fi

  echo "[HERSTELD] Vorige applicatieversie (${LOCAL_REV:0:7}) en database zijn volledig hersteld en gezond." >&2
  return 0
}

on_signal() {
  local sig="$1"
  echo "[WAARSCHUWING] Signaal SIG${sig} ontvangen tijdens fase '${PHASE}'." >&2
  exit 130
}

on_exit() {
  local rc=$?
  set +e
  if [[ "$PHASE" == "swapping" ]]; then
    perform_rollback "Onverwachte fout of signaal tijdens activatie (exitcode ${rc})."
  elif [[ "$PHASE" == "service_stopped" && "$rc" -ne 0 ]]; then
    echo "[WAARSCHUWING] Afgebroken nadat service was gestopt (vóór bestandswissel). Gezondheid van originele database wordt gecontroleerd..." >&2
    if [[ ! -f "$DB_PATH" || "$(check_db_integrity "$DB_PATH")" == "ok" ]]; then
      if service_start && verify_health; then
        echo "[HERSTELD] Originele service opnieuw gestart zonder wijzigingen." >&2
      else
        echo "[KRITIEK] Kon originele service niet gezond herstarten." >&2
      fi
    else
      echo "[KRITIEK] Originele database faalt integriteitscontrole; service blijft gestopt." >&2
    fi
  fi

  release_backup_lock
  if [[ -n "$STAGING_ROOT" ]]; then
    rm -rf "$STAGING_ROOT"
  fi
  if [[ -n "$NEXT_DIR" && -d "$NEXT_DIR" ]]; then
    rm -rf "$NEXT_DIR"
  fi
  release_update_lock
}

trap 'on_signal INT' INT
trap 'on_signal TERM' TERM
trap 'on_signal HUP' HUP
trap on_exit EXIT

echo "[1/7] Controleren op updates vanaf GitHub (branch: ${BRANCH})..."
git -c core.hooksPath=/dev/null -c "safe.directory=${APP_DIR}" -C "$APP_DIR" fetch origin "$BRANCH" --quiet

LOCAL_REV="$(git -c "safe.directory=${APP_DIR}" -C "$APP_DIR" rev-parse HEAD)"
REMOTE_REV="$(git -c "safe.directory=${APP_DIR}" -C "$APP_DIR" rev-parse "origin/${BRANCH}")"

if [[ "$LOCAL_REV" == "$REMOTE_REV" && "$FORCE_UPDATE" != "--force" ]]; then
  PHASE="completed"
  echo "[OK] Servicedesk Hub Lite is al up-to-date (commit ${LOCAL_REV:0:7})."
  exit 0
fi

echo "[2/7] Update gevonden: ${LOCAL_REV:0:7} -> ${REMOTE_REV:0:7}"

echo "[3/7] Broncode exporteren naar staging en bouwen als '${BUILD_USER}' met opgeschoonde omgeving..."
STAGING_ROOT="$(mktemp -d /tmp/servicedeskhub-staging.XXXXXX)"
chmod 0755 "$STAGING_ROOT"
STAGING_DIR="${STAGING_ROOT}/app"
BUILD_HOME="${STAGING_ROOT}/home"
BUILD_TMP="${STAGING_ROOT}/tmp"
mkdir -p "$STAGING_DIR" "$BUILD_HOME" "$BUILD_TMP"

git -c core.hooksPath=/dev/null -c "safe.directory=${APP_DIR}" -C "$APP_DIR" archive "$REMOTE_REV" \
  | tar --no-same-owner --no-same-permissions -x -C "$STAGING_DIR"

if [[ ! -f "${STAGING_DIR}/package-lock.json" || -L "${STAGING_DIR}/package-lock.json" ]]; then
  echo "[FOUT] package-lock.json ontbreekt in release ${REMOTE_REV:0:7}; npm ci is verplicht." >&2
  exit 1
fi

chown -hR "${BUILD_USER}:${BUILD_USER}" "$STAGING_DIR" "$BUILD_HOME" "$BUILD_TMP"
chmod 0700 "$STAGING_DIR" "$BUILD_HOME" "$BUILD_TMP"

runuser -u "$BUILD_USER" -- env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" \
  HOME="$BUILD_HOME" \
  TMPDIR="$BUILD_TMP" \
  npm_config_cache="${BUILD_HOME}/.npm" \
  NODE_ENV=development \
  npm --prefix "$STAGING_DIR" ci --include=dev --no-audit --no-fund

runuser -u "$BUILD_USER" -- env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" \
  HOME="$BUILD_HOME" \
  TMPDIR="$BUILD_TMP" \
  npm_config_cache="${BUILD_HOME}/.npm" \
  NODE_ENV=development \
  npm --prefix "$STAGING_DIR" run lint

runuser -u "$BUILD_USER" -- env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" \
  HOME="$BUILD_HOME" \
  TMPDIR="$BUILD_TMP" \
  npm_config_cache="${BUILD_HOME}/.npm" \
  NODE_ENV=production \
  npm --prefix "$STAGING_DIR" run build

verify_and_lock_staging

echo "[4/7] Nieuwe release voorbereiden met strikte bestandsrechten..."
NEXT_DIR="$(dirname "$APP_DIR")/.$(basename "$APP_DIR").next.$$"
if [[ -e "$NEXT_DIR" || -L "$NEXT_DIR" ]]; then
  echo "[FOUT] Tijdelijke releasemap '${NEXT_DIR}' bestaat al." >&2
  exit 1
fi

mkdir -m 0755 "$NEXT_DIR"
cp -aP "${STAGING_DIR}/." "$NEXT_DIR/"
cp -aP "${APP_DIR}/.git" "${NEXT_DIR}/.git"

if [[ -d "${APP_DIR}/data" && ! -L "${APP_DIR}/data" ]]; then
  cp -aP "${APP_DIR}/data" "${NEXT_DIR}/data"
fi
if [[ -f "${APP_DIR}/.env" && ! -L "${APP_DIR}/.env" ]]; then
  cp -aP "${APP_DIR}/.env" "${NEXT_DIR}/.env"
fi

chown -hR "root:${SERVICE_USER}" "$NEXT_DIR"
find "$NEXT_DIR" -type d -exec chmod u+rwx,go=rx {} +
find "$NEXT_DIR" -type f -exec chmod u+rwX,go=rX {} +
chown -hR root:root "${NEXT_DIR}/.git"
find "${NEXT_DIR}/.git" \( -type d -o -type f \) -exec chmod go-rwx {} +

if [[ -d "${NEXT_DIR}/data" && ! -L "${NEXT_DIR}/data" ]]; then
  chown -hR "${SERVICE_USER}:${SERVICE_USER}" "${NEXT_DIR}/data"
  chmod 0750 "${NEXT_DIR}/data"
fi

git -c core.hooksPath=/dev/null -c "safe.directory=${NEXT_DIR}" -C "$NEXT_DIR" reset --mixed "$REMOTE_REV" --quiet

echo "[5/7] Build geslaagd. Service '${SERVICE_NAME}' stoppen voor back-up en gecontroleerde mappenwissel..."
PHASE="service_stopped"
if ! ensure_service_stopped; then
  echo "[FOUT] Service '${SERVICE_NAME}' kon niet gegarandeerd worden gestopt. Update afgebroken vóór activatie." >&2
  PHASE="init"
  exit 1
fi

PRE_DB_FP="$(get_db_fingerprint "$DB_PATH")"

if [[ -f "$DB_PATH" ]]; then
  echo "[6/7] Consistente databaseback-up maken als '${SERVICE_USER}' en integriteit verifiëren vóór mappenwissel..."
  if ! BACKUP_OUTPUT="$(runuser -u "$SERVICE_USER" -- env -i \
    PATH="/usr/local/bin:/usr/bin:/bin" \
    ENV_FILE="$ENV_FILE" \
    APP_DIR="$APP_DIR" \
    BACKUP_DIR="$BACKUP_DIR" \
    BACKUP_LOCK_FILE="$BACKUP_LOCK_FILE" \
    SERVICE_USER="$SERVICE_USER" \
    DATABASE_PATH="$DB_PATH" \
    "$TRUSTED_BACKUP_SCRIPT")"; then
    echo "[FOUT] Pre-activatie back-up mislukt. Update afgebroken vóór mappenwissel." >&2
    exit 1
  fi
  echo "$BACKUP_OUTPUT"
  BACKUP_FILE="$(printf '%s\n' "$BACKUP_OUTPUT" | sed -n 's/^\[OK\] Back-up succesvol opgeslagen en geverifieerd: //p' | tail -n 1)"

  if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" || -L "$BACKUP_FILE" || ! -s "$BACKUP_FILE" ]]; then
    echo "[FOUT] Pre-activatieback-upbestand ontbreekt of is leeg: '${BACKUP_FILE}'. Releasewissel afgebroken!" >&2
    exit 1
  fi
  bkp_uid="$(stat -c '%u' "$BACKUP_FILE")"
  bkp_mode="$(stat -c '%a' "$BACKUP_FILE")"
  if [[ "$bkp_uid" != "$SERVICE_UID" ]] || (( (8#${bkp_mode} & 8#6077) != 0 )); then
    echo "[FOUT] Onverwacht eigendom of rechten op back-up '${BACKUP_FILE}' (uid=${bkp_uid}, mode=${bkp_mode})." >&2
    exit 1
  fi
  if [[ "$(check_db_integrity "$BACKUP_FILE")" != "ok" ]]; then
    echo "[FOUT] Pre-activatieback-up '${BACKUP_FILE}' faalt integriteitscontrole vóór releasewissel!" >&2
    exit 1
  fi
else
  echo "[6/7] Nog geen bestaand databasebestand op ${DB_PATH}; back-up overgeslagen."
fi

# Houd backup.lock vast tijdens de gehele releasewissel, herstart, verificatie en eventuele rollback
if ! acquire_backup_lock; then
  echo "[FOUT] Kan back-uplock (${BACKUP_LOCK_FILE}) niet verkrijgen vóór releasewissel." >&2
  exit 1
fi

echo "[7/7] Gecontroleerde mappenwissel uitvoeren (service gestopt), starten en volledig verifiëren..."
PHASE="swapping"

if [[ -e "$PREV_DIR" ]]; then
  OLD_PREV_DIR="${PREV_DIR}.old.$$"
  if ! mv "$PREV_DIR" "$OLD_PREV_DIR"; then
    OLD_PREV_DIR=""
    perform_rollback "Kon oudere release '${PREV_DIR}' niet verplaatsen."
    exit 1
  fi
  SWAP_STATE="old_prev_moved"
fi

if ! mv "$APP_DIR" "$PREV_DIR"; then
  if [[ "$SWAP_STATE" == "old_prev_moved" && -n "$OLD_PREV_DIR" && -d "$OLD_PREV_DIR" ]]; then
    if ! mv "$OLD_PREV_DIR" "$PREV_DIR"; then
      echo "[WAARSCHUWING] Kon oudere map '${OLD_PREV_DIR}' niet terugzetten naar '${PREV_DIR}'." >&2
    fi
  fi
  SWAP_STATE="none"
  perform_rollback "Kon huidige applicatiemap '${APP_DIR}' niet verplaatsen naar '${PREV_DIR}'."
  exit 1
fi
SWAP_STATE="app_moved_to_prev"

if ! mv "$NEXT_DIR" "$APP_DIR"; then
  perform_rollback "Kon nieuwe release '${NEXT_DIR}' niet verplaatsen naar '${APP_DIR}'."
  exit 1
fi
NEXT_DIR=""
SWAP_STATE="next_moved_to_app"

if ! service_start; then
  perform_rollback "Starten van service '${SERVICE_NAME}' met de nieuwe release is mislukt."
  exit 1
fi

if ! verify_health; then
  perform_rollback "Uitgebreide healthcheck (JSON API-validatie, JavaScript-asset of frontend) is mislukt."
  exit 1
fi

if [[ -f "$DB_PATH" && "$(check_db_integrity "$DB_PATH")" != "ok" ]]; then
  perform_rollback "Database-integriteitscontrole na activatie van de nieuwe release is mislukt."
  exit 1
fi

# Pas nadat de nieuwe release én database volledig geverifieerd zijn, oudere .prev.old opruimen
if [[ -n "$OLD_PREV_DIR" && -d "$OLD_PREV_DIR" ]]; then
  if ! rm -rf "$OLD_PREV_DIR"; then
    echo "[WAARSCHUWING] Kon tijdelijke map '${OLD_PREV_DIR}' niet verwijderen." >&2
  fi
  OLD_PREV_DIR=""
fi

PHASE="completed"
release_backup_lock
echo "[OK] Update naar ${REMOTE_REV:0:7} succesvol geactiveerd en volledig geverifieerd (${HEALTH_URL})."
