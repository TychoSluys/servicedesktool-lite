#!/usr/bin/env bash
set -euo pipefail

# Vertrouwd SQLite-back-upscript voor Servicedesk Hub Lite
# Installeren als: /usr/local/lib/servicedeskhub/backup.sh
# - Draait uitsluitend onder de servicegebruiker (servicedesk)
# - Gebruikt één vaste locklocatie (/run/servicedeskhub/backup.lock), zonder /tmp-fallback
# - Maakt veilige tijdelijke bestanden en unieke back-upnamen met eigenaar servicedesk (0600)

umask 077

SERVICE_USER="${SERVICE_USER:-servicedesk}"
APP_DIR="${APP_DIR:-/opt/servicedeskhub}"
ENV_FILE="${ENV_FILE:-/etc/servicedeskhub/env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/servicedeskhub}"
BACKUP_LOCK_FILE="${BACKUP_LOCK_FILE:-/run/servicedeskhub/backup.lock}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

if [[ -z "$SERVICE_USER" || "$SERVICE_USER" == "root" ]]; then
  echo "[FOUT] SERVICE_USER mag niet leeg of root zijn." >&2
  exit 1
fi

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  echo "[FOUT] Servicegebruiker '${SERVICE_USER}' bestaat niet." >&2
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

verify_self_path() {
  local script_path="$1"
  if [[ "$script_path" != /* || ! -f "$script_path" || -L "$script_path" ]]; then
    echo "[FOUT] Onveilig scriptpad '${script_path}'." >&2
    return 1
  fi
  verify_root_owned_ancestors "$script_path"
  local uid mode
  uid="$(stat -c '%u' "$script_path")"
  mode="$(stat -c '%a' "$script_path")"
  if [[ "$uid" != "0" ]] || (( (8#${mode} & 8#6022) != 0 )); then
    echo "[FOUT] Onveilig eigendom of schrijfrechten op '${script_path}' (uid=${uid}, mode=${mode})." >&2
    return 1
  fi
}

# Voer back-upcode nooit als root uit; schakel indien als root aangeroepen direct over naar servicedesk
if [[ "$(id -u)" -eq 0 ]]; then
  if [[ -L "$0" ]]; then
    echo "[FOUT] Script '${0}' mag geen symbolische link zijn." >&2
    exit 1
  fi
  SELF_DIR="$(cd -P "$(dirname "$0")" && pwd)"
  SELF_PATH="${SELF_DIR}/$(basename "$0")"
  verify_self_path "$SELF_PATH"
  if [[ -n "${DATABASE_PATH:-}" ]]; then
    exec runuser -u "$SERVICE_USER" -- env -i \
      PATH="/usr/local/bin:/usr/bin:/bin" \
      ENV_FILE="$ENV_FILE" \
      APP_DIR="$APP_DIR" \
      BACKUP_DIR="$BACKUP_DIR" \
      BACKUP_LOCK_FILE="$BACKUP_LOCK_FILE" \
      RETENTION_DAYS="$RETENTION_DAYS" \
      SERVICE_USER="$SERVICE_USER" \
      DATABASE_PATH="$DATABASE_PATH" \
      "$SELF_PATH" "$@"
  else
    exec runuser -u "$SERVICE_USER" -- env -i \
      PATH="/usr/local/bin:/usr/bin:/bin" \
      ENV_FILE="$ENV_FILE" \
      APP_DIR="$APP_DIR" \
      BACKUP_DIR="$BACKUP_DIR" \
      BACKUP_LOCK_FILE="$BACKUP_LOCK_FILE" \
      RETENTION_DAYS="$RETENTION_DAYS" \
      SERVICE_USER="$SERVICE_USER" \
      "$SELF_PATH" "$@"
  fi
fi

CURRENT_USER="$(id -un)"
if [[ "$CURRENT_USER" != "$SERVICE_USER" ]]; then
  echo "[FOUT] Dit back-upscript moet draaien als '${SERVICE_USER}' (huidig: '${CURRENT_USER}')." >&2
  exit 1
fi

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

if [[ -z "${DATABASE_PATH:-}" ]]; then
  if [[ ! -f "$ENV_FILE" || -L "$ENV_FILE" ]]; then
    echo "[FOUT] Omgevingsbestand '${ENV_FILE}' ontbreekt of is een symbolische link." >&2
    exit 1
  fi
  verify_root_owned_ancestors "$ENV_FILE"
  env_uid="$(stat -c '%u' "$ENV_FILE")"
  env_mode="$(stat -c '%a' "$ENV_FILE")"
  if [[ "$env_uid" != "0" ]] || (( (8#${env_mode} & 8#6027) != 0 )); then
    echo "[FOUT] Omgevingsbestand '${ENV_FILE}' heeft onveilige rechten (uid=${env_uid}, mode=${env_mode})." >&2
    exit 1
  fi
  DB_PATH="$(read_env_var "$ENV_FILE" "DATABASE_PATH")"
  DB_PATH="${DB_PATH:-/var/lib/servicedeskhub/hub.db}"
else
  DB_PATH="$DATABASE_PATH"
fi

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "[FOUT] RETENTION_DAYS moet een geheel getal zijn (ontvangen: '${RETENTION_DAYS}')." >&2
  exit 1
fi

if [[ "$BACKUP_LOCK_FILE" != /* || "$BACKUP_LOCK_FILE" == /tmp/* || "$BACKUP_LOCK_FILE" == /var/tmp/* ]]; then
  echo "[FOUT] Ongeldige locklocatie '${BACKUP_LOCK_FILE}'. Gebruik een vaste locklocatie buiten /tmp." >&2
  exit 1
fi

# Controleer lockmap en lockbestand strikt (zonder /tmp-fallback)
verify_root_owned_ancestors "$BACKUP_LOCK_FILE"
LOCK_DIR="$(dirname "$BACKUP_LOCK_FILE")"
LOCK_DIR_MODE="$(stat -c '%a' "$LOCK_DIR")"
if (( (8#${LOCK_DIR_MODE} & 8#007) != 0 )); then
  echo "[FOUT] Lockmap '${LOCK_DIR}' mag niet wereldtoegankelijk zijn (${LOCK_DIR_MODE})." >&2
  exit 1
fi

if [[ ! -f "$BACKUP_LOCK_FILE" || -L "$BACKUP_LOCK_FILE" ]]; then
  echo "[FOUT] Back-uplockbestand '${BACKUP_LOCK_FILE}' ontbreekt of is een symbolische link. Controleer systemd-tmpfiles (/etc/tmpfiles.d/servicedeskhub.conf)." >&2
  exit 1
fi

SERVICE_UID="$(id -u "$SERVICE_USER")"
LOCK_UID="$(stat -c '%u' "$BACKUP_LOCK_FILE")"
LOCK_MODE="$(stat -c '%a' "$BACKUP_LOCK_FILE")"
if [[ "$LOCK_UID" != "$SERVICE_UID" ]] || (( (8#${LOCK_MODE} & 8#6007) != 0 )); then
  echo "[FOUT] Back-uplockbestand '${BACKUP_LOCK_FILE}' heeft onveilig eigendom of rechten (uid=${LOCK_UID}, mode=${LOCK_MODE})." >&2
  exit 1
fi

exec 8>"$BACKUP_LOCK_FILE"
if ! flock -w 120 8; then
  echo "[FOUT] Kan back-uplock (${BACKUP_LOCK_FILE}) niet verkrijgen binnen 120 seconden." >&2
  exit 1
fi

# Controleer databasepad en back-upmap
verify_root_owned_ancestors "$(dirname "$DB_PATH")"
DB_DIR="$(dirname "$DB_PATH")"
if [[ ! -d "$DB_DIR" || -L "$DB_DIR" ]]; then
  echo "[FOUT] Databasemap '${DB_DIR}' ontbreekt of is een symbolische link." >&2
  exit 1
fi
if [[ ! -f "$DB_PATH" || -L "$DB_PATH" ]]; then
  echo "[FOUT] Databasebestand '${DB_PATH}' ontbreekt of is een symbolische link." >&2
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

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/hub-${TIMESTAMP}.db"
if [[ -e "$BACKUP_FILE" ]]; then
  seq=1
  while [[ -e "${BACKUP_DIR}/hub-${TIMESTAMP}-${seq}.db" ]]; do
    seq=$((seq + 1))
  done
  BACKUP_FILE="${BACKUP_DIR}/hub-${TIMESTAMP}-${seq}.db"
fi

TMP_BACKUP_FILE="$(mktemp "${BACKUP_DIR}/.hub-${TIMESTAMP}.XXXXXXXXXX.tmp")"
if [[ "$TMP_BACKUP_FILE" == *"'"* ]]; then
  echo "[FOUT] Ongeldige tekens in tijdelijk bestandsnaam: ${TMP_BACKUP_FILE}" >&2
  rm -f "$TMP_BACKUP_FILE"
  exit 1
fi

cleanup_tmp() {
  rm -f "$TMP_BACKUP_FILE" "${TMP_BACKUP_FILE}-wal" "${TMP_BACKUP_FILE}-shm"
}
trap cleanup_tmp EXIT

echo "[INFO] Consistente SQLite-back-up maken van ${DB_PATH} als gebruiker ${CURRENT_USER}..."

if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$DB_PATH" ".timeout 5000" ".backup '${TMP_BACKUP_FILE}'"
  INTEGRITY="$(sqlite3 "$TMP_BACKUP_FILE" "PRAGMA integrity_check;")"
else
  if [[ ! -d "${APP_DIR}/node_modules" ]]; then
    echo "[FOUT] Noch sqlite3 CLI, noch ${APP_DIR}/node_modules beschikbaar voor online back-up." >&2
    exit 1
  fi
  INTEGRITY="$(env -i PATH="/usr/local/bin:/usr/bin:/bin" NODE_PATH="${APP_DIR}/node_modules" node --input-type=module -e "
    import Database from 'better-sqlite3';
    const src = new Database(process.argv[1], { readonly: true, timeout: 5000 });
    await src.backup(process.argv[2]);
    src.close();
    const dst = new Database(process.argv[2], { readonly: true });
    const row = dst.pragma('integrity_check', { simple: true });
    dst.close();
    console.log(String(row));
  " "$DB_PATH" "$TMP_BACKUP_FILE")"
fi

if [[ "$INTEGRITY" != "ok" ]]; then
  echo "[FOUT] Integriteitscontrole van back-up mislukt: ${INTEGRITY}" >&2
  exit 1
fi

if [[ ! -s "$TMP_BACKUP_FILE" || -L "$TMP_BACKUP_FILE" ]]; then
  echo "[FOUT] Tijdelijk back-upbestand is leeg of ongeldig." >&2
  exit 1
fi

if ! mv -n "$TMP_BACKUP_FILE" "$BACKUP_FILE" || [[ ! -f "$BACKUP_FILE" || -e "$TMP_BACKUP_FILE" ]]; then
  echo "[FOUT] Kon tijdelijke back-up niet veilig verplaatsen naar ${BACKUP_FILE}." >&2
  exit 1
fi

rm -f "${TMP_BACKUP_FILE}-wal" "${TMP_BACKUP_FILE}-shm"
chmod 600 "$BACKUP_FILE"

# Verwijder oude back-ups pas nadat de nieuwe back-up volledig geverifieerd is
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'hub-*.db' -mtime +"$RETENTION_DAYS" -delete

echo "[OK] Back-up succesvol opgeslagen en geverifieerd: ${BACKUP_FILE}"
