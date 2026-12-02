# Servicedesk Hub Lite

Eenvoudig, gezamenlijk Kanban-takenbord en maandagenda voor een kleine ICT-servicedesk, gehost op een lokale Debian 13 LXC-container binnen Proxmox VE met centrale SQLite-opslag.

---

## Overzicht van de architectuur

- **Frontend**: React + TypeScript + Vite + Tailwind CSS (gebundeld in `dist/`, inclusief lokale lettertypen zonder externe internetverzoeken).
- **Backend**: Node.js + Express (`server.ts`), biedt zowel de REST API (`/api/*`) als de statische frontend aan op `127.0.0.1:3000` (achter Nginx reverse proxy op poort `80`).
- **Database**: Centrale SQLite-database (`better-sqlite3` in WAL-modus) op `/var/lib/servicedeskhub/hub.db`, buiten de Git-repository.
- **Synchronisatie**: Alle geopende computers verversen automatisch iedere 5 seconden vanaf de server (gepauzeerd tijdens het slepen van taken of wanneer een formulier geopend is).

---

## 1. Productieomgeving en scheiding van rechten

- **Container**: Proxmox VE LXC (CT 100), Debian 13, statisch IP `10.110.0.70/19`.
- **Reverse proxy**: Nginx op poort `80` -> `127.0.0.1:3000`.
- **Applicatiemap**: `/opt/servicedeskhub` (eigendom `root:servicedesk`, geen schrijfrechten voor `servicedesk`).
- **Database**: `/var/lib/servicedeskhub/hub.db` (eigendom `servicedesk:servicedesk`).
- **Back-ups**: `/var/backups/servicedeskhub` (eigendom `servicedesk:servicedesk`, rechten `0700`; bestanden `0600`).
- **Omgevingsbestand**: `/etc/servicedeskhub/env` (eigendom `root:servicedesk`, rechten `0640`).
- **Vertrouwde beheerscripts (buiten de Git-repository)**:
  - `/usr/local/lib/servicedeskhub/update.sh` (`0700 root:root`)
  - `/usr/local/lib/servicedeskhub/backup.sh` (`0755 root:root`, draait altijd als `servicedesk`)
  - `/usr/local/sbin/servicedesk-update` (`0755 root:root`)
- **Locklocatie (`systemd-tmpfiles`)**:
  - `/etc/tmpfiles.d/servicedeskhub.conf` maakt na iedere herstart automatisch aan:
    - `/run/servicedeskhub` (`0750 root:servicedesk`)
    - `/run/servicedeskhub/backup.lock` (`0660 servicedesk:servicedesk`)
    - `/run/servicedeskhub/update.lock` (`0600 root:root`)
- **Gebruikersscheiding**:
  - `servicedesk`: draait de applicatie en de dagelijkse/pre-activatieback-ups.
  - `servicedesk-build`: draait uitsluitend `npm ci`, `npm run lint` en `npm run build` in een geïsoleerde staging-map met een opgeschoonde omgeving (`env -i`), zonder toegang tot productiegeheimen of de database.

---

## 2. Eenmalige migratieprocedure (op bestaande productieomgeving CT 100)

Voer onderstaande stappen eenmalig als `root` uit op de bestaande productiecontainer (`10.110.0.70`).  
Deze procedure wijzigt **niets** aan de netwerkconfiguratie, firewall, Nginx, applicatiefunctionaliteit, database-indeling of `/etc/servicedeskhub/env`, en stopt direct bij iedere kritieke fout (`set -euo pipefail`) met behoud van gegevens en een duidelijke rollback.

```bash
#!/usr/bin/env bash
set -euo pipefail

# === Stap 0: Voorwaarden controleren ===
id servicedesk >/dev/null 2>&1 || { echo "[FOUT] Gebruiker 'servicedesk' ontbreekt."; exit 1; }
[[ -d /opt/servicedeskhub/.git ]] || { echo "[FOUT] /opt/servicedeskhub/.git ontbreekt."; exit 1; }
[[ -f /etc/servicedeskhub/env ]] || { echo "[FOUT] /etc/servicedeskhub/env ontbreekt."; exit 1; }

# === Stap 1: Maak veilige bouwgebruiker aan ===
if ! id servicedesk-build >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin servicedesk-build
fi

# === Stap 2: Haal nieuwste code op en controleer package-lock.json ===
git -c core.hooksPath=/dev/null -C /opt/servicedeskhub fetch origin main
REMOTE_REV="$(git -C /opt/servicedeskhub rev-parse origin/main)"

STAGING_ROOT="$(mktemp -d /tmp/servicedesk-migrate.XXXXXX)"
cleanup_staging() {
  rm -rf "$STAGING_ROOT"
}
trap cleanup_staging EXIT
chmod 0755 "$STAGING_ROOT"

STAGING_DIR="${STAGING_ROOT}/app"
BUILD_HOME="${STAGING_ROOT}/home"
BUILD_TMP="${STAGING_ROOT}/tmp"
mkdir -p "$STAGING_DIR" "$BUILD_HOME" "$BUILD_TMP"

git -c core.hooksPath=/dev/null -C /opt/servicedeskhub archive "$REMOTE_REV" \
  | tar --no-same-owner --no-same-permissions -x -C "$STAGING_DIR"

[[ -f "${STAGING_DIR}/package-lock.json" && ! -L "${STAGING_DIR}/package-lock.json" ]] || {
  echo "[FOUT] package-lock.json ontbreekt; migratie afgebroken."
  exit 1
}

# === Stap 3: Bouw in staging als servicedesk-build met opgeschoonde omgeving (live app blijft online) ===
chown -hR servicedesk-build:servicedesk-build "$STAGING_DIR" "$BUILD_HOME" "$BUILD_TMP"
chmod 0700 "$STAGING_DIR" "$BUILD_HOME" "$BUILD_TMP"

runuser -u servicedesk-build -- env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" HOME="$BUILD_HOME" TMPDIR="$BUILD_TMP" \
  npm_config_cache="${BUILD_HOME}/.npm" NODE_ENV=development \
  npm --prefix "$STAGING_DIR" ci --include=dev --no-audit --no-fund

runuser -u servicedesk-build -- env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" HOME="$BUILD_HOME" TMPDIR="$BUILD_TMP" \
  npm_config_cache="${BUILD_HOME}/.npm" NODE_ENV=development \
  npm --prefix "$STAGING_DIR" run lint

runuser -u servicedesk-build -- env -i \
  PATH="/usr/local/bin:/usr/bin:/bin" HOME="$BUILD_HOME" TMPDIR="$BUILD_TMP" \
  npm_config_cache="${BUILD_HOME}/.npm" NODE_ENV=production \
  npm --prefix "$STAGING_DIR" run build

chown -hR root:root "$STAGING_DIR"
chmod 0755 "$STAGING_DIR"
[[ -f "${STAGING_DIR}/dist/index.html" && -f "${STAGING_DIR}/server.ts" ]]

# === Stap 4: Installeer systemd-tmpfiles, back-uprechten en vertrouwde scripts buiten de Git-repo ===
install -d -m 0755 -o root -g root /usr/local/lib/servicedeskhub
install -m 0644 -o root -g root "${STAGING_DIR}/deploy/servicedeskhub-tmpfiles.conf" /etc/tmpfiles.d/servicedeskhub.conf
systemd-tmpfiles --create /etc/tmpfiles.d/servicedeskhub.conf

chown -R servicedesk:servicedesk /var/backups/servicedeskhub /var/lib/servicedeskhub
chmod 0700 /var/backups/servicedeskhub
chmod 0750 /var/lib/servicedeskhub
chown root:servicedesk /etc/servicedeskhub/env
chmod 0640 /etc/servicedeskhub/env
find /var/backups/servicedeskhub -maxdepth 1 -type f -name 'hub-*.db' -exec chmod 0600 {} +

install -m 0755 -o root -g root "${STAGING_DIR}/scripts/backup.sh" /usr/local/lib/servicedeskhub/backup.sh
install -m 0700 -o root -g root "${STAGING_DIR}/scripts/update.sh" /usr/local/lib/servicedeskhub/update.sh
install -m 0755 -o root -g root "${STAGING_DIR}/scripts/servicedesk-update" /usr/local/sbin/servicedesk-update

# Werk de back-upservice bij zodat deze het vertrouwde script buiten de Git-repo uitvoert als servicedesk
install -m 0644 -o root -g root "${STAGING_DIR}/deploy/servicedeskhub-backup.service" /etc/systemd/system/servicedeskhub-backup.service
install -m 0644 -o root -g root "${STAGING_DIR}/deploy/servicedeskhub-backup.timer" /etc/systemd/system/servicedeskhub-backup.timer
systemctl daemon-reload
systemctl enable --now servicedeskhub-backup.timer

# === Stap 5: Zet nieuwe release klaar op /opt ===
NEXT_DIR="/opt/.servicedeskhub.next.migrate"
rm -rf "$NEXT_DIR"
mkdir -m 0755 "$NEXT_DIR"
cp -aP "${STAGING_DIR}/." "$NEXT_DIR/"
cp -aP /opt/servicedeskhub/.git "${NEXT_DIR}/.git"

chown -hR root:servicedesk "$NEXT_DIR"
find "$NEXT_DIR" -type d -exec chmod u+rwx,go=rx {} +
find "$NEXT_DIR" -type f -exec chmod u+rwX,go=rX {} +
chown -hR root:root "${NEXT_DIR}/.git"
find "${NEXT_DIR}/.git" \( -type d -o -type f \) -exec chmod go-rwx {} +
git -c core.hooksPath=/dev/null -c "safe.directory=${NEXT_DIR}" -C "$NEXT_DIR" reset --mixed "$REMOTE_REV" --quiet

# === Stap 6: Stop service, maak en verifieer pre-activatieback-up als servicedesk ===
systemctl stop servicedeskhub
for i in $(seq 1 30); do
  state="$(systemctl show -p ActiveState --value servicedeskhub)"
  [[ "$state" == "inactive" || "$state" == "failed" ]] && break
  sleep 0.5
done
[[ "$state" == "inactive" || "$state" == "failed" ]] || { echo "[FOUT] Service niet gestopt."; exit 1; }

BACKUP_OUT="$(runuser -u servicedesk -- /usr/local/lib/servicedeskhub/backup.sh)"
echo "$BACKUP_OUT"
PRE_BACKUP="$(printf '%s\n' "$BACKUP_OUT" | sed -n 's/^\[OK\] Back-up succesvol opgeslagen en geverifieerd: //p' | tail -n 1)"
[[ -s "$PRE_BACKUP" ]]
[[ "$(runuser -u servicedesk -- sqlite3 "$PRE_BACKUP" 'PRAGMA integrity_check;')" == "ok" ]]

# === Stap 7: Gecontroleerde mappenwissel, start en verificatie ===
rm -rf /opt/servicedeskhub.prev
mv /opt/servicedeskhub /opt/servicedeskhub.prev
mv "$NEXT_DIR" /opt/servicedeskhub

MIGRATION_OK=0
if systemctl start servicedeskhub; then
  for i in $(seq 1 20); do
    health_json="$(curl -fsS --max-time 3 http://127.0.0.1:3000/api/health 2>/dev/null || true)"
    if [[ -n "$health_json" ]] && printf '%s' "$health_json" | node -e "
      const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
      process.exit(d && d.ok === true && d.status === 'healthy' && d.database === 'connected' ? 0 : 1);
    " 2>/dev/null; then
      MIGRATION_OK=1
      break
    fi
    sleep 1
  done
fi

if [[ "$MIGRATION_OK" != "1" ]] || [[ "$(runuser -u servicedesk -- sqlite3 /var/lib/servicedeskhub/hub.db 'PRAGMA integrity_check;')" != "ok" ]]; then
  echo "[FOUT] Start, healthcheck of DB-integriteitscontrole mislukt; migratie-rollback wordt uitgevoerd..." >&2
  systemctl stop servicedeskhub
  for i in $(seq 1 30); do
    state="$(systemctl show -p ActiveState --value servicedeskhub)"
    [[ "$state" == "inactive" || "$state" == "failed" ]] && break
    sleep 0.5
  done
  [[ "$state" == "inactive" || "$state" == "failed" ]] || { echo "[KRITIEK] Service niet gestopt; herstart afgebroken."; exit 1; }
  mv /opt/servicedeskhub "/opt/servicedeskhub.failed.$(date +%Y%m%d-%H%M%S)"
  mv /opt/servicedeskhub.prev /opt/servicedeskhub
  systemctl start servicedeskhub
  exit 1
fi

echo "[OK] Migratie afgerond en geverifieerd."
```

---

## 3. Toekomstige applicatie-updates uitvoeren

Wanneer wijzigingen op GitHub (`TychoSluys/servicedesktool-lite`, branch `main`) staan, voer je als `root` op de container uit:

```bash
servicedesk-update
```

*(Optioneel: `servicedesk-update --force` voor een herbuild van dezelfde commit.)*

### Wat `servicedesk-update` uitvoert
1. `/usr/local/sbin/servicedesk-update` controleert eigendom, schrijfrechten en afwezigheid van symbolische links op alle mappen en bestanden tot aan `/usr/local/lib/servicedeskhub/update.sh`, en start dat vertrouwde script met een opgeschoonde omgeving (`env -i`).
2. `update.sh` vergrendelt `/run/servicedeskhub/update.lock` en controleert veilig (`core.hooksPath=/dev/null`) of er nieuwe commits op `origin/main` staan.
3. De nieuwe code wordt via `git archive` geëxporteerd naar `/tmp/servicedeskhub-staging.*`. `package-lock.json` is verplicht. Uitsluitend `servicedesk-build` voert met `env -i` (zonder productiegeheimen) `npm ci`, `npm run lint` en `npm run build` uit terwijl de live-applicatie online blijft.
4. Direct na de build neemt `root` het eigendom van staging over en controleert alle bestanden, permissies en symbolische links voordat iets naar `/opt` wordt gekopieerd.
5. `servicedeskhub.service` wordt gestopt en aantoonbaar gecontroleerd op stilstand.
6. Het vertrouwde `/usr/local/lib/servicedeskhub/backup.sh` draait onder gebruiker `servicedesk`, maakt een consistente back-up in `/var/backups/servicedeskhub` (`0600 servicedesk:servicedesk`) en `update.sh` verifieert de aanwezigheid en `PRAGMA integrity_check` vóór de releasewissel.
7. `update.sh` houdt `/run/servicedeskhub/backup.lock` vast tijdens de gehele gecontroleerde mappenwissel (meerdere `mv`-stappen terwijl de service gestopt is), het starten en de verificatie.
8. Na het starten worden JSON-responses van `/api/health`, `/api/tasks` en `/api/events`, de frontend-HTML, minimaal één bereikbaar JavaScript-asset (`/assets/*.js` met JavaScript `Content-Type`) en de database-integriteit na activatie gecontroleerd.
9. **Bij fouten of signalen**: de service wordt zonder foutnegering aantoonbaar gestopt, `/run/servicedeskhub/backup.lock` blijft vergrendeld, de vorige release in `/opt/servicedeskhub.prev` wordt teruggezet, een eventueel gewijzigde of beschadigde database (inclusief `-wal` en `-shm`) wordt veiliggesteld als `.failed.*`, oude `-wal`/`-shm` worden verwijderd en de pre-activatieback-up wordt teruggezet en geverifieerd. Als het stoppen, locken of herstellen faalt, blijft de service gestopt.

---

## 4. Wijzigingen aan vertrouwde deployment-scripts controleren en installeren

GitHub-updates passen **nooit** automatisch scripts aan die als `root` draaien (`/usr/local/lib/servicedeskhub/*`, `/usr/local/sbin/servicedesk-update`, `/etc/tmpfiles.d/*`, `/etc/systemd/system/*`).

Wanneer er in een update wijzigingen zitten in `scripts/` of `deploy/`, controleer en installeer deze handmatig als `root`:

```bash
# 1. Vergelijk wijzigingen vóór installatie
diff -u /usr/local/lib/servicedeskhub/update.sh /opt/servicedeskhub/scripts/update.sh || true
diff -u /usr/local/lib/servicedeskhub/backup.sh /opt/servicedeskhub/scripts/backup.sh || true
diff -u /usr/local/sbin/servicedesk-update /opt/servicedeskhub/scripts/servicedesk-update || true
diff -u /etc/tmpfiles.d/servicedeskhub.conf /opt/servicedeskhub/deploy/servicedeskhub-tmpfiles.conf || true

# 2. Installeer alleen na expliciete controle met strikte rechten
install -m 0700 -o root -g root /opt/servicedeskhub/scripts/update.sh /usr/local/lib/servicedeskhub/update.sh
install -m 0755 -o root -g root /opt/servicedeskhub/scripts/backup.sh /usr/local/lib/servicedeskhub/backup.sh
install -m 0755 -o root -g root /opt/servicedeskhub/scripts/servicedesk-update /usr/local/sbin/servicedesk-update

# 3. Alleen indien tmpfiles of systemd-units zijn aangepast:
install -m 0644 -o root -g root /opt/servicedeskhub/deploy/servicedeskhub-tmpfiles.conf /etc/tmpfiles.d/servicedeskhub.conf
systemd-tmpfiles --create /etc/tmpfiles.d/servicedeskhub.conf
```

---

## 5. Handmatige back-ups, databaseherstel en rollback

### Handmatige back-up maken
```bash
runuser -u servicedesk -- /usr/local/lib/servicedeskhub/backup.sh
```
*(Ook als je het als `root` aanroept, schakelt `backup.sh` automatisch over naar gebruiker `servicedesk`.)*

### Database herstellen vanuit een back-up
```bash
# 1. Stop de applicatie altijd eerst en verifieer dat deze gestopt is
systemctl stop servicedeskhub
systemctl show -p ActiveState --value servicedeskhub

# 2. Stel huidige database inclusief WAL/SHM veilig
TS=$(date +%Y%m%d-%H%M%S)
cp -a /var/lib/servicedeskhub/hub.db "/var/lib/servicedeskhub/hub.db.voor-herstel.${TS}"
[ -f /var/lib/servicedeskhub/hub.db-wal ] && cp -a /var/lib/servicedeskhub/hub.db-wal "/var/lib/servicedeskhub/hub.db-wal.voor-herstel.${TS}"
[ -f /var/lib/servicedeskhub/hub.db-shm ] && cp -a /var/lib/servicedeskhub/hub.db-shm "/var/lib/servicedeskhub/hub.db-shm.voor-herstel.${TS}"

# 3. Verwijder oude WAL/SHM-bestanden
rm -f /var/lib/servicedeskhub/hub.db-wal /var/lib/servicedeskhub/hub.db-shm

# 4. Zet back-up terug met juiste rechten en controleer integriteit
cp /var/backups/servicedeskhub/hub-JJJJMMDD-UUMMSS.db /var/lib/servicedeskhub/hub.db
chown servicedesk:servicedesk /var/lib/servicedeskhub/hub.db
chmod 640 /var/lib/servicedeskhub/hub.db
runuser -u servicedesk -- sqlite3 /var/lib/servicedeskhub/hub.db "PRAGMA integrity_check;"

# 5. Start de applicatie en controleer gezondheid
systemctl start servicedeskhub
curl -fsS http://127.0.0.1:3000/api/health
```

### Handmatige rollback naar `/opt/servicedeskhub.prev`
```bash
systemctl stop servicedeskhub
systemctl show -p ActiveState --value servicedeskhub
mv /opt/servicedeskhub /opt/servicedeskhub.mislukt
mv /opt/servicedeskhub.prev /opt/servicedeskhub
# Herstel indien nodig de database via bovenstaande stappen vóór het starten
systemctl start servicedeskhub
curl -fsS http://127.0.0.1:3000/api/health
```
