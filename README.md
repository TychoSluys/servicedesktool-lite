# Servicedesk Hub Lite

Eenvoudig, gezamenlijk Kanban-takenbord en maandagenda voor een kleine ICT-servicedesk, gehost op een lokale Debian 13 LXC-container binnen Proxmox VE met centrale SQLite-opslag.

---

## Overzicht van de architectuur

- **Frontend**: React + TypeScript + Vite + Tailwind CSS (gebundeld in `dist/`, inclusief lokale lettertypen zonder externe internetverzoeken).
- **Backend**: Node.js + Express (`server.ts`), biedt zowel de REST API (`/api/*`) als de statische frontend aan op één adres (standaard poort `3000`).
- **Database**: Centrale SQLite-database (`better-sqlite3` in WAL-modus) op een configureerbaar pad buiten de Git-map (standaard `/var/lib/servicedeskhub/hub.db`).
- **Synchronisatie**: Alle geopende computers verversen automatisch iedere 5 seconden vanaf de server (gepauzeerd tijdens het slepen van taken of wanneer een formulier geopend is).

---

## 1. Benodigde Node.js-versie

- **Node.js 22 LTS** (minimaal **`v22.18.0`** of hoger aanbevolen).
  Vanaf Node.js 22.18 ondersteunt `node server.ts` TypeScript-bestanden direct en betrouwbaar, en is `better-sqlite3` snel te installeren.

---

## 2. Benodigde software installeren op Debian 13 (LXC)

Voer onderstaande commando's uit als `root` in de Debian 13 LXC-container (`172.30.100.10`):

```bash
apt update && apt upgrade -y
apt install -y curl git sqlite3 ca-certificates gnupg build-essential python3
```

Installeer **Node.js 22 LTS** (via de officiële NodeSource-repository):

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs
```

Controleer de versies:

```bash
node -v
npm -v
git --version
sqlite3 --version
```

---

## 3. Gebruikers, mappen en repository ophalen (nieuwe installatie)

Maak twee gescheiden systeemgebruikers aan zonder rootrechten:
- `servicedesk`: draait uitsluitend de applicatie en heeft alleen schrijfrechten op `/var/lib/servicedeskhub`.
- `servicedesk-build`: voert `npm ci`, typechecks en builds uit tijdens updates zonder toegang tot de database of productiebestanden.

```bash
useradd --system --no-create-home --shell /usr/sbin/nologin servicedesk
useradd --system --no-create-home --shell /usr/sbin/nologin servicedesk-build
mkdir -p /opt/servicedeskhub /var/lib/servicedeskhub /var/backups/servicedeskhub /etc/servicedeskhub
```

Haal de broncode op vanaf GitHub:

```bash
git clone https://github.com/TychoSluys/servicedesktool-lite.git /opt/servicedeskhub
cd /opt/servicedeskhub
```

---

## 4. Dependencies installeren, bouwen en updatecommando installeren

Bouw de applicatie als `servicedesk-build` in `/opt/servicedeskhub` (tijdens eerste installatie):

```bash
chown -R servicedesk-build:servicedesk-build /opt/servicedeskhub
runuser -u servicedesk-build -- env HOME=/tmp npm_config_cache=/tmp/.npm-build npm --prefix /opt/servicedeskhub ci
runuser -u servicedesk-build -- env HOME=/tmp npm --prefix /opt/servicedeskhub run lint
runuser -u servicedesk-build -- env HOME=/tmp npm --prefix /opt/servicedeskhub run build
```

*(Gebruik `npm install` in plaats van `npm ci` als er nog geen `package-lock.json` aanwezig is.)*

Stel daarna strikte rechten in zodat de servicegebruiker `servicedesk` de applicatiebroncode en updatescripts **niet** kan wijzigen, en installeer het `servicedesk-update`-commando:

```bash
chown -R root:servicedesk /opt/servicedeskhub
chmod -R u+rwX,go=rX /opt/servicedeskhub
chmod 755 /opt/servicedeskhub/scripts/backup.sh /opt/servicedeskhub/scripts/update.sh /opt/servicedeskhub/scripts/servicedesk-update
chown -R root:root /opt/servicedeskhub/.git
chmod -R go-rwx /opt/servicedeskhub/.git

install -m 0755 -o root -g root /opt/servicedeskhub/scripts/servicedesk-update /usr/local/sbin/servicedesk-update
```

---

## 5. Database en omgevingsvariabelen configureren

Kopieer het voorbeeldbestand naar `/etc/servicedeskhub/env`:

```bash
cp /opt/servicedeskhub/.env.example /etc/servicedeskhub/env
```

Controleer of de inhoud van `/etc/servicedeskhub/env` klopt:

```ini
PORT=3000
HOST=0.0.0.0
DATABASE_PATH=/var/lib/servicedeskhub/hub.db
NODE_ENV=production
```

Stel de rechten voor configuratie, database en back-ups in:

```bash
chown -R servicedesk:servicedesk /var/lib/servicedeskhub
chown -R root:root /var/backups/servicedeskhub
chown root:servicedesk /etc/servicedeskhub/env
chmod 640 /etc/servicedeskhub/env
chmod 750 /var/lib/servicedeskhub
chmod 700 /var/backups/servicedeskhub
```

Bij de eerste start maakt de applicatie `/var/lib/servicedeskhub/hub.db` en de benodigde tabellen (`tasks`, `events`, `schema_migrations`) automatisch aan. Bestaande gegevens blijven bij toekomstige updates behouden.

---

## 6. Systemd-service instellen

Kopieer de meegeleverde systemd-configuratie en activeer deze:

```bash
cp /opt/servicedeskhub/deploy/servicedeskhub.service /etc/systemd/system/servicedeskhub.service
systemctl daemon-reload
systemctl enable --now servicedeskhub
```

---

## 7. Eenmalige installatie van de verbeterde update- en back-upscripts (op bestaande productieomgeving)

Als Servicedesk Hub Lite al draait in productie, gebruik dan **niet** het oude `update.sh`, maar installeer de verbeterde scripts eenmalig met onderstaande veilige stappen (bestaande database, configuratie `/etc/servicedeskhub/env`, dagelijkse 03:00-cronjob en `systemd`-configuratie blijven volledig intact):

```bash
# 1. Maak eerst handmatig een veilige back-up van de huidige database
/opt/servicedeskhub/scripts/backup.sh

# 2. Maak de geïsoleerde bouwgebruiker aan (indien nog niet aanwezig)
id servicedesk-build >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin servicedesk-build

# 3. Haal de nieuwste code op en bouw in een aparte tijdelijke map (live app blijft online)
STAGING=$(mktemp -d /tmp/servicedesk-init.XXXXXX)
git -c core.hooksPath=/dev/null -C /opt/servicedeskhub fetch origin main
REMOTE_REV=$(git -C /opt/servicedeskhub rev-parse origin/main)
git -c core.hooksPath=/dev/null -C /opt/servicedeskhub archive "$REMOTE_REV" | tar --no-same-owner -x -C "$STAGING"
chown -R servicedesk-build:servicedesk-build "$STAGING"
chmod 700 "$STAGING"

runuser -u servicedesk-build -- env HOME="$STAGING" npm_config_cache="$STAGING/.npm" npm --prefix "$STAGING" ci --include=dev --no-audit --no-fund
runuser -u servicedesk-build -- env HOME="$STAGING" npm --prefix "$STAGING" run lint
runuser -u servicedesk-build -- env HOME="$STAGING" npm --prefix "$STAGING" run build

# 4. Verplaats naar /opt/.servicedeskhub.next en wissel atomair na stoppen van de service
NEXT=/opt/.servicedeskhub.next.init
rm -rf "$NEXT"
cp -a "$STAGING" "$NEXT"
cp -a /opt/servicedeskhub/.git "$NEXT/.git"

chown -R root:servicedesk "$NEXT"
chmod -R u+rwX,go=rX "$NEXT"
chmod 755 "$NEXT/scripts/backup.sh" "$NEXT/scripts/update.sh" "$NEXT/scripts/servicedesk-update"
chown -R root:root "$NEXT/.git"
chmod -R go-rwx "$NEXT/.git"
git -c core.hooksPath=/dev/null -c "safe.directory=$NEXT" -C "$NEXT" reset --mixed "$REMOTE_REV" --quiet

systemctl stop servicedeskhub
rm -rf /opt/servicedeskhub.prev
mv /opt/servicedeskhub /opt/servicedeskhub.prev
mv "$NEXT" /opt/servicedeskhub
rm -rf "$STAGING"

# 5. Installeer het commando 'servicedesk-update' en start de service opnieuw
install -m 0755 -o root -g root /opt/servicedeskhub/scripts/servicedesk-update /usr/local/sbin/servicedesk-update
systemctl start servicedeskhub
curl -fsS http://127.0.0.1:3000/api/health
```

---

## 8. Starten, stoppen en status controleren

- **Applicatie starten:** `systemctl start servicedeskhub`
- **Applicatie stoppen:** `systemctl stop servicedeskhub`
- **Applicatie herstarten:** `systemctl restart servicedeskhub`
- **Status bekijken:** `systemctl status servicedeskhub`
- **Logs bekijken via journalctl:** `journalctl -u servicedeskhub -f`
- **Healthcheck testen:**
  ```bash
  curl -s http://172.30.100.10:3000/api/health
  ```
  Verwacht antwoord: `{"ok":true,"status":"healthy","database":"connected",...}`

---

## 9. Toekomstige updates uitvoeren

Wanneer wijzigingen naar branch `main` op GitHub (`https://github.com/TychoSluys/servicedesktool-lite`) zijn gepusht, voer je als `root` op de container eenvoudig uit:

```bash
servicedesk-update
```

*(Optioneel: gebruik `servicedesk-update --force` om een herinstallatie/rebuild te forceren als dezelfde commit actief is.)*

### Wat `servicedesk-update` exact doet
1. Voorkomt gelijktijdige updates via `/var/lock/servicedeskhub-update.lock`.
2. Controleert veilig (met uitgeschakelde Git-hooks) of er nieuwe commits op `origin/main` staan.
3. Exporteert de nieuwe code naar een geïsoleerde tijdelijke staging-map en voert `npm ci`, `npm run lint` en `npm run build` uit als de niet-rootgebruiker `servicedesk-build`. **De live-applicatie blijft tijdens het bouwen gewoon online.**
4. Stopt `servicedeskhub` pas nadat de build volledig geslaagd is.
5. Maakt direct vóór activatie een consistente, integriteitsgecontroleerde back-up via `scripts/backup.sh` (gesynchroniseerd met de nachtelijke back-up via `/var/lock/servicedeskhub-backup.lock`).
6. Zet de nieuwe versie atomair klaar met strikte `root:servicedesk`-rechten (geen schrijfrechten voor de servicegebruiker) en activeert deze.
7. Start `servicedeskhub` opnieuw en voert een uitgebreide healthcheck uit op:
   - `systemctl is-active servicedeskhub`
   - `GET /api/health` (`"ok":true` en `"database":"connected"`)
   - `GET /api/tasks` en `GET /api/events`
   - `GET /` (HTML-titel en gebundelde `/assets/*.js`)
8. **Bij fouten**: stopt de service direct, herstelt `/opt/servicedeskhub.prev`, controleert of de database of WAL-bestanden tijdens de update gewijzigd/beschadigd zijn, stelt de mislukte database (inclusief `-wal` en `-shm`) veilig, verwijdert oude `-wal`/`-shm`-bestanden, herstelt de pre-activatieback-up en controleert de gezondheid opnieuw.

---

## 10. Back-ups maken en database herstellen

### Handmatige back-up maken

```bash
/opt/servicedeskhub/scripts/backup.sh
```

Back-ups worden via `sqlite3 .backup` en `PRAGMA integrity_check` veilig opgeslagen in `/var/backups/servicedeskhub/hub-JJJJMMDD-UUMMSS.db`. Door het gedeelde lockbestand (`/var/lock/servicedeskhub-backup.lock`) verstoren de dagelijkse back-up om `03:00` en `servicedesk-update` elkaar nooit.

### Dagelijkse automatische back-up (03:00 uur)

Voorbeeld van de cronregel (`crontab -e`):

```cron
0 3 * * * /opt/servicedeskhub/scripts/backup.sh >/var/log/servicedeskhub-backup.log 2>&1
```

### Database herstellen vanuit een back-up

Let op: bij SQLite in WAL-modus mogen oude `-wal`- en `-shm`-bestanden **nooit** blijven staan wanneer een back-up wordt teruggezet.

```bash
# 1. Stop de applicatie altijd eerst
systemctl stop servicedeskhub

# 2. Stel de huidige database en eventuele WAL/SHM-bestanden veilig
TS=$(date +%Y%m%d-%H%M%S)
cp -a /var/lib/servicedeskhub/hub.db "/var/lib/servicedeskhub/hub.db.voor-herstel.${TS}"
[ -f /var/lib/servicedeskhub/hub.db-wal ] && cp -a /var/lib/servicedeskhub/hub.db-wal "/var/lib/servicedeskhub/hub.db-wal.voor-herstel.${TS}"
[ -f /var/lib/servicedeskhub/hub.db-shm ] && cp -a /var/lib/servicedeskhub/hub.db-shm "/var/lib/servicedeskhub/hub.db-shm.voor-herstel.${TS}"

# 3. Verwijder oude WAL/SHM-bestanden
rm -f /var/lib/servicedeskhub/hub.db-wal /var/lib/servicedeskhub/hub.db-shm

# 4. Zet de gekozen back-up terug en herstel eigendom
cp /var/backups/servicedeskhub/hub-JJJJMMDD-UUMMSS.db /var/lib/servicedeskhub/hub.db
chown servicedesk:servicedesk /var/lib/servicedeskhub/hub.db
chmod 640 /var/lib/servicedeskhub/hub.db

# 5. Controleer de database-integriteit en start de applicatie weer
sqlite3 /var/lib/servicedeskhub/hub.db "PRAGMA integrity_check;"
systemctl start servicedeskhub
curl -fsS http://127.0.0.1:3000/api/health
```

---

## 11. Handmatige rollback uitvoeren

Mocht je een nieuwere versie handmatig willen terugdraaien naar `/opt/servicedeskhub.prev`:

```bash
# 1. Stop de service eerst
systemctl stop servicedeskhub

# 2. Zet de vorige werkende applicatieversie terug
mv /opt/servicedeskhub /opt/servicedeskhub.mislukt
mv /opt/servicedeskhub.prev /opt/servicedeskhub

# 3. (Alleen indien de update ook de database had gewijzigd)
# Volg de stappen uit sectie 10 "Database herstellen vanuit een back-up"

# 4. Start de service en controleer de gezondheid
systemctl start servicedeskhub
curl -fsS http://127.0.0.1:3000/api/health
```

---

## 12. Netwerktoegang en beveiliging

Omdat Servicedesk Hub Lite bewust **geen** gebruikersaccounts of inlogscherm heeft:

- Stel de container **niet** publiek beschikbaar via internet.
- Beperk toegang op netwerkniveau (bijvoorbeeld via het interne servicedesk-VLAN of Proxmox/LXC-netwerkbeleid) tot uitsluitend geautoriseerde werkstations op poort `3000`.

---

## 13. Bestaande browsergegevens (LocalStorage) eenmalig importeren

Als er vóór de overstap naar SQLite al taken of agendapunten lokaal in een browser waren opgeslagen onder `servicedesk_hub_lite_data_v1`:

1. Open Servicedesk Hub Lite in dezelfde browser (`http://172.30.100.10:3000`).
2. Open Developer Tools (`F12` -> **Console**) en voer uit:
   ```js
   fetch('/api/import', {
     method: 'POST',
     headers: { 'Content-Type': 'application/json' },
     body: localStorage.getItem('servicedesk_hub_lite_data_v1') || '{"tasks":[],"events":[]}'
   }).then(r => r.json()).then(console.log);
   ```

---

## 14. Troubleshooting bij mislukte updates

| Probleem | Mogelijke oorzaak | Oplossing |
| --- | --- | --- |
| `[FOUT] Er draait al een updateproces` | Andere `servicedesk-update` is nog bezig | Wacht tot de lopende update klaar is; controleer met `ps aux \| grep update.sh` |
| Staging-build mislukt (`npm ci` of `npm run build`) | Fout in nieuwste GitHub-commit of netwerkprobleem | De live app is gewoon online gebleven. Herstel de commit op GitHub en probeer opnieuw |
| Healthcheck mislukt -> automatische rollback uitgevoerd | Nieuwe release start niet of crasht bij opstarten | Bekijk logs via `journalctl -u servicedeskhub -n 80 --no-pager` en inspecteer eventueel `/var/lib/servicedeskhub/hub.db.failed.*` |
| `Beveiligingscontrole mislukt` bij `servicedesk-update` | Rechten op `/opt/servicedeskhub/scripts/update.sh` zijn gewijzigd | Herstel rechten: `chown root:servicedesk /opt/servicedeskhub/scripts/update.sh && chmod 755 /opt/servicedeskhub/scripts/update.sh` |
| `EACCES: permission denied` op `hub.db` | Verkeerde eigenaar op databasemap | Voer uit: `chown -R servicedesk:servicedesk /var/lib/servicedeskhub` |
| Poort 3000 al in gebruik (`EADDRINUSE`) | Ander proces luistert op poort 3000 | Controleer met `ss -tulpn \| grep 3000` of pas `PORT` aan in `/etc/servicedeskhub/env` |
