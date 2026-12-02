#!/usr/bin/env bash
set -euo pipefail

# Consistent online SQLite backup script voor Servicedesk Hub Lite
# Gebruikt flock om botsingen met updates of handmatige back-ups te voorkomen.

ENV_FILE="${ENV_FILE:-/etc/servicedeskhub/env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
elif [[ -f "$(dirname "$0")/../.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$(dirname "$0")/../.env"
  set +a
fi

APP_DIR="${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
DB_PATH="${DATABASE_PATH:-/var/lib/servicedeskhub/hub.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/servicedeskhub}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
SERVICE_USER="${SERVICE_USER:-servicedesk}"
BACKUP_LOCK_FILE="${BACKUP_LOCK_FILE:-/var/lock/servicedeskhub-backup.lock}"

# Gebruik schrijfbare lock-locatie indien /var/lock niet toegankelijk is (bijv. in tests)
if ! touch "$BACKUP_LOCK_FILE" >/dev/null 2>&1; then
  BACKUP_LOCK_FILE="/tmp/servicedeskhub-backup.lock"
fi

exec 8>"$BACKUP_LOCK_FILE"
if ! flock -w 60 8; then
  echo "[FOUT] Kan back-uplock (${BACKUP_LOCK_FILE}) niet verkrijgen binnen 60 seconden." >&2
  exit 1
fi

if [[ ! -f "$DB_PATH" ]]; then
  echo "[FOUT] Databasebestand niet gevonden op: ${DB_PATH}" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/hub-${TIMESTAMP}.db"
TMP_BACKUP_FILE="${BACKUP_FILE}.tmp.$$"

cleanup_tmp() {
  rm -f "$TMP_BACKUP_FILE" "${TMP_BACKUP_FILE}-wal" "${TMP_BACKUP_FILE}-shm"
}
trap cleanup_tmp EXIT

echo "[INFO] Consistente SQLite-back-up maken van ${DB_PATH}..."

if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB_PATH" ".timeout 5000" ".backup '${TMP_BACKUP_FILE}'"
  INTEGRITY="$(sqlite3 "$TMP_BACKUP_FILE" "PRAGMA integrity_check;")"
  if [[ "$INTEGRITY" != "ok" ]]; then
    echo "[FOUT] Integriteitscontrole van back-up mislukt: ${INTEGRITY}" >&2
    exit 1
  fi
else
  # Fallback via Node + better-sqlite3 online backup API
  NODE_RUNNER=()
  if [[ "$(id -u)" -eq 0 ]] && id "$SERVICE_USER" >/dev/null 2>&1; then
    NODE_RUNNER=(runuser -u "$SERVICE_USER" --)
  fi
  INTEGRITY="$("${NODE_RUNNER[@]}" env NODE_PATH="${APP_DIR}/node_modules" node --input-type=module -e "
    import Database from 'better-sqlite3';
    const src = new Database(process.argv[1], { readonly: true, timeout: 5000 });
    await src.backup(process.argv[2]);
    src.close();
    const dst = new Database(process.argv[2], { readonly: true });
    const row = dst.pragma('integrity_check', { simple: true });
    dst.close();
    console.log(String(row));
  " "$DB_PATH" "$TMP_BACKUP_FILE")"
  if [[ "$INTEGRITY" != "ok" ]]; then
    echo "[FOUT] Integriteitscontrole van back-up mislukt: ${INTEGRITY}" >&2
    exit 1
  fi
fi

mv -f "$TMP_BACKUP_FILE" "$BACKUP_FILE"
rm -f "${TMP_BACKUP_FILE}-wal" "${TMP_BACKUP_FILE}-shm"
chmod 600 "$BACKUP_FILE"

# Verwijder oude back-ups pas nadat de nieuwe back-up volledig geverifieerd is
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'hub-*.db' -mtime +"$RETENTION_DAYS" -delete

echo "[OK] Back-up succesvol opgeslagen en geverifieerd: ${BACKUP_FILE}"
