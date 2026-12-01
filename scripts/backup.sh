#!/usr/bin/env bash
set -euo pipefail

# Consistent online SQLite backup script voor Servicedesk Hub Lite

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

DB_PATH="${DATABASE_PATH:-/var/lib/servicedeskhub/hub.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/servicedeskhub}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/hub-${TIMESTAMP}.db"

if [[ ! -f "$DB_PATH" ]]; then
  echo "[FOUT] Databasebestand niet gevonden op: ${DB_PATH}" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

echo "[INFO] Consistente SQLite-back-up maken van ${DB_PATH}..."

if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB_PATH" ".timeout 5000" ".backup '${BACKUP_FILE}'"
  INTEGRITY="$(sqlite3 "$BACKUP_FILE" "PRAGMA integrity_check;")"
  if [[ "$INTEGRITY" != "ok" ]]; then
    echo "[FOUT] Integriteitscontrole van back-up mislukt: ${INTEGRITY}" >&2
    rm -f "$BACKUP_FILE"
    exit 1
  fi
else
  # Fallback via Node + better-sqlite3 online backup API
  APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
  NODE_PATH="${APP_DIR}/node_modules" node -e "
    import('better-sqlite3').then(async ({ default: Database }) => {
      const db = new Database(process.argv[1], { readonly: true });
      await db.backup(process.argv[2]);
      db.close();
    }).catch((err) => {
      console.error(err);
      process.exit(1);
    });
  " "$DB_PATH" "$BACKUP_FILE"
fi

chmod 640 "$BACKUP_FILE"
if id servicedesk >/dev/null 2>&1; then
  chown servicedesk:servicedesk "$BACKUP_FILE" || true
fi

# Verwijder oude back-ups pas nadat de nieuwe back-up geslaagd is
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'hub-*.db' -mtime +"$RETENTION_DAYS" -delete

echo "[OK] Back-up succesvol opgeslagen en geverifieerd: ${BACKUP_FILE}"
