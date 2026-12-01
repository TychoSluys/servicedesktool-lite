#!/usr/bin/env bash
set -euo pipefail

# Veilig update-script voor Servicedesk Hub Lite op Debian 13
# - Voorkomt gelijktijdige updates via flock
# - Bouwt eerst in een tijdelijke staging-map
# - Maakt een consistente databaseback-up vóór activatie
# - Voert een healthcheck uit en rolt automatisch terug bij fouten

APP_DIR="${APP_DIR:-/opt/servicedeskhub}"
PREV_DIR="${PREV_DIR:-/opt/servicedeskhub.prev}"
ENV_FILE="${ENV_FILE:-/etc/servicedeskhub/env}"
SERVICE_NAME="${SERVICE_NAME:-servicedeskhub}"
SERVICE_USER="${SERVICE_USER:-servicedesk}"
BRANCH="${BRANCH:-main}"
LOCK_FILE="/var/lock/servicedeskhub-update.lock"
FORCE_UPDATE="${1:-}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

PORT="${PORT:-3000}"
DB_PATH="${DATABASE_PATH:-/var/lib/servicedeskhub/hub.db}"
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"

# 1. Voorkom gelijktijdige updates
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[FOUT] Er draait al een updateproces. Probeer het later opnieuw." >&2
  exit 1
fi

if [[ ! -d "${APP_DIR}/.git" ]]; then
  echo "[FOUT] Geen Git-repository gevonden in ${APP_DIR}." >&2
  exit 1
fi

STAGING_DIR="$(mktemp -d /tmp/servicedeskhub-staging.XXXXXX)"
cleanup() {
  rm -rf "$STAGING_DIR"
}
trap cleanup EXIT

get_schema_version() {
  if [[ -f "$DB_PATH" ]] && command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$DB_PATH" "SELECT COALESCE(MAX(version), 0) FROM schema_migrations;" 2>/dev/null || echo "0"
  else
    echo "0"
  fi
}

wait_for_health() {
  local attempts=15
  for ((i = 1; i <= attempts; i++)); do
    if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

echo "[1/7] Controleren op updates vanaf GitHub (branch: ${BRANCH})..."
git -C "$APP_DIR" fetch origin "$BRANCH" --quiet

LOCAL_REV="$(git -C "$APP_DIR" rev-parse HEAD)"
REMOTE_REV="$(git -C "$APP_DIR" rev-parse "origin/${BRANCH}")"

if [[ "$LOCAL_REV" == "$REMOTE_REV" && "$FORCE_UPDATE" != "--force" ]]; then
  echo "[OK] Servicedesk Hub Lite is al up-to-date (commit ${LOCAL_REV:0:7})."
  exit 0
fi

echo "[2/7] Update gevonden: ${LOCAL_REV:0:7} -> ${REMOTE_REV:0:7}"

# 2. Consistente databaseback-up maken vóór wijzigingen
BACKUP_FILE=""
PRE_SCHEMA_VERSION="$(get_schema_version)"
if [[ -f "$DB_PATH" ]]; then
  echo "[3/7] Consistente databaseback-up maken..."
  BACKUP_OUTPUT="$("${APP_DIR}/scripts/backup.sh")"
  echo "$BACKUP_OUTPUT"
  BACKUP_FILE="$(echo "$BACKUP_OUTPUT" | sed -n 's/^\[OK\] Back-up succesvol opgeslagen en geverifieerd: //p' | tail -n 1)"
else
  echo "[3/7] Nog geen bestaand databasebestand op ${DB_PATH}; back-up overgeslagen."
fi

# 3. Staging-kopie voorbereiden, dependencies installeren en bouwen
echo "[4/7] Broncode voorbereiden en dependencies installeren in staging..."
git -C "$APP_DIR" archive "$REMOTE_REV" | tar -x -C "$STAGING_DIR"
cp -a "${APP_DIR}/.git" "${STAGING_DIR}/.git"
git -C "$STAGING_DIR" reset --hard "$REMOTE_REV" --quiet

if [[ -f "${STAGING_DIR}/package-lock.json" ]]; then
  npm --prefix "$STAGING_DIR" ci --no-audit --no-fund
else
  echo "[WAARSCHUWING] Geen package-lock.json gevonden; npm install wordt uitgevoerd."
  npm --prefix "$STAGING_DIR" install --no-audit --no-fund
fi

echo "[5/7] Applicatie bouwen en typecheck uitvoeren in staging..."
npm --prefix "$STAGING_DIR" run lint
npm --prefix "$STAGING_DIR" run build

if [[ ! -f "${STAGING_DIR}/dist/index.html" ]]; then
  echo "[FOUT] Build geslaagd maar dist/index.html ontbreekt. Live-omgeving blijft ongewijzigd." >&2
  exit 1
fi

# 4. Huidige versie bewaren voor directe rollback
echo "[6/7] Vorige werkende versie bewaren en nieuwe versie activeren..."
rm -rf "$PREV_DIR"
cp -a "$APP_DIR" "$PREV_DIR"

# Vervang live-bestanden pas nadat de staging-build geslaagd is
find "$APP_DIR" -mindepth 1 -maxdepth 1 ! -name 'data' ! -name '.env' -exec rm -rf {} +
cp -a "${STAGING_DIR}/." "$APP_DIR/"

if id "$SERVICE_USER" >/dev/null 2>&1; then
  chown -R "${SERVICE_USER}:${SERVICE_USER}" "$APP_DIR"
fi
chmod +x "${APP_DIR}/scripts/backup.sh" "${APP_DIR}/scripts/update.sh"

# 5. Service herstarten en healthcheck uitvoeren
echo "[7/7] Service '${SERVICE_NAME}' herstarten en healthcheck uitvoeren..."
if systemctl restart "$SERVICE_NAME" && wait_for_health; then
  echo "[OK] Update naar ${REMOTE_REV:0:7} succesvol afgerond en geverifieerd via ${HEALTH_URL}."
  exit 0
fi

# 6. Automatische rollback bij problemen
echo "[FOUT] Healthcheck of herstart na update mislukt! Vorige versie wordt hersteld..." >&2

rm -rf "$APP_DIR"
cp -a "$PREV_DIR" "$APP_DIR"

POST_SCHEMA_VERSION="$(get_schema_version)"
if [[ -n "$BACKUP_FILE" && -f "$BACKUP_FILE" && "$POST_SCHEMA_VERSION" != "$PRE_SCHEMA_VERSION" ]]; then
  FAILED_DB_COPY="${DB_PATH}.failed.$(date +%Y%m%d-%H%M%S)"
  echo "[WAARSCHUWING] Databasemigratie gedetecteerd (${PRE_SCHEMA_VERSION} -> ${POST_SCHEMA_VERSION})." >&2
  echo "[INFO] Huidige database wordt veiliggesteld naar ${FAILED_DB_COPY} en pre-update back-up wordt teruggezet." >&2
  cp -a "$DB_PATH" "$FAILED_DB_COPY"
  cp -a "$BACKUP_FILE" "$DB_PATH"
  if id "$SERVICE_USER" >/dev/null 2>&1; then
    chown "${SERVICE_USER}:${SERVICE_USER}" "$DB_PATH"
  fi
fi

if systemctl restart "$SERVICE_NAME" && wait_for_health; then
  echo "[HERSTELD] Vorige applicatieversie (${LOCAL_REV:0:7}) draait weer gezond. Controleer de logs met: journalctl -u ${SERVICE_NAME} -n 50" >&2
else
  echo "[KRITIEK] Ook de rollback-herstart is mislukt. Controleer direct: journalctl -u ${SERVICE_NAME} -n 100" >&2
fi
exit 1
