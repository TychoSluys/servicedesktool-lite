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

## 3. Gebruiker, mappen en repository ophalen

Maak een aparte systeemgebruiker zonder rootrechten en de benodigde mappen aan:

```bash
useradd --system --no-create-home --shell /usr/sbin/nologin servicedesk
mkdir -p /opt/servicedeskhub /var/lib/servicedeskhub /var/backups/servicedeskhub /etc/servicedeskhub
```

Haal de broncode op vanaf GitHub:

```bash
git clone https://github.com/TychoSluys/servicedesktool-lite.git /opt/servicedeskhub
cd /opt/servicedeskhub
```

---

## 4. Dependencies installeren en applicatie bouwen

Installeer alle dependencies reproduceerbaar met de lockfile (of `npm install` als er nog geen `package-lock.json` aanwezig is) en bouw de frontend:

```bash
cd /opt/servicedeskhub
npm ci
npm run build
```

*(Gebruik `npm install` in plaats van `npm ci` als de repository op dat moment geen `package-lock.json` bevat.)*

Maak de scripts uitvoerbaar:

```bash
chmod +x /opt/servicedeskhub/scripts/backup.sh /opt/servicedeskhub/scripts/update.sh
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

Stel de juiste eigenaarschap en bestandsrechten in (de gebruiker `servicedesk` mag alleen schrijven naar `/var/lib/servicedeskhub` en niet naar de rest van het systeem):

```bash
chown -R servicedesk:servicedesk /opt/servicedeskhub /var/lib/servicedeskhub /var/backups/servicedeskhub
chown root:servicedesk /etc/servicedeskhub/env
chmod 640 /etc/servicedeskhub/env
chmod 750 /var/lib/servicedeskhub /var/backups/servicedeskhub
```

Bij de eerste start maakt de applicatie `/var/lib/servicedeskhub/hub.db` en de benodigde tabellen (`tasks`, `events`, `schema_migrations`) automatisch aan. Bestaande gegevens blijven bij toekomstige updates behouden.

---

## 6. Systemd-service instellen

Kopieer de meegeleverde systemd-configuratie en activeer deze:

```bash
cp /opt/servicedeskhub/deploy/servicedeskhub.service /etc/systemd/system/servicedeskhub.service
systemctl daemon-reload
systemctl enable servicedeskhub
systemctl start servicedeskhub
```

De applicatie start nu automatisch mee wanneer de LXC-container opstart en wordt automatisch herstart bij een onverwachte crash.

---

## 7. Starten, stoppen en status controleren

- **Applicatie starten:**
  ```bash
  systemctl start servicedeskhub
  ```
- **Applicatie stoppen:**
  ```bash
  systemctl stop servicedeskhub
  ```
- **Applicatie herstarten:**
  ```bash
  systemctl restart servicedeskhub
  ```
- **Status bekijken:**
  ```bash
  systemctl status servicedeskhub
  ```
- **Logs bekijken via journalctl:**
  ```bash
  journalctl -u servicedeskhub -f
  ```
- **Healthcheck testen (applicatie + SQLite-database):**
  ```bash
  curl -s http://172.30.100.10:3000/api/health
  ```
  Verwacht antwoord: `{"ok":true,"status":"healthy","database":"connected",...}`

De applicatie is daarna op alle servicedeskcomputers bereikbaar via:
`http://172.30.100.10:3000`

---

## 8. Netwerktoegang en beveiliging

Omdat Servicedesk Hub Lite bewust **geen** gebruikersaccounts of inlogscherm heeft:

- Stel de container **niet** publiek beschikbaar via internet (geen port-forwarding of externe reverse proxy zonder authenticatie).
- Beperk toegang op netwerkniveau (bijvoorbeeld via het interne servicedesk-VLAN of een lokale firewallregel in Proxmox/LXC voor uitsluitend geautoriseerde werkstations op poort `3000`).

---

## 9. Updates uitvoeren vanuit GitHub

Wanneer nieuwe wijzigingen naar GitHub (`https://github.com/TychoSluys/servicedesktool-lite`) zijn gepusht, voer je op de Debian-container als `root` uit:

```bash
/opt/servicedeskhub/scripts/update.sh
```

Wat dit script automatisch doet:
1. Voorkomt via een lockfile dat twee updates tegelijk draaien.
2. Controleert of er nieuwe commits op GitHub staan.
3. Maakt eerst een consistente back-up van de SQLite-database via `scripts/backup.sh`.
4. Haalt de nieuwste code op in een tijdelijke staging-map, installeert dependencies en bouwt de frontend (`npm run lint && npm run build`).
5. Activeert de nieuwe versie pas nadat de build geslaagd is.
6. Herstart `servicedeskhub` en controleert `/api/health`.
7. Herstelt automatisch de vorige werkende versie (en bij een mislukte databasemigratie ook de databaseback-up) als de healthcheck mislukt.

---

## 10. Back-ups maken en herstellen

### Handmatig een consistente back-up maken

```bash
/opt/servicedeskhub/scripts/backup.sh
```

Back-ups worden veilig (ook terwijl de applicatie draait via SQLite `.backup`) opgeslagen in `/var/backups/servicedeskhub/hub-JJJJMMDD-UUMMSS.db`.

### Automatische dagelijkse back-up instellen (cron)

Voeg als `root` een dagelijkse taak toe (`crontab -e`) om iedere nacht om 02:00 een back-up te maken:

```cron
0 2 * * * /opt/servicedeskhub/scripts/backup.sh >/var/log/servicedeskhub-backup.log 2>&1
```

### Een back-up herstellen

```bash
systemctl stop servicedeskhub
cp /var/lib/servicedeskhub/hub.db /var/lib/servicedeskhub/hub.db.voor-herstel
cp /var/backups/servicedeskhub/hub-JJJJMMDD-UUMMSS.db /var/lib/servicedeskhub/hub.db
rm -f /var/lib/servicedeskhub/hub.db-wal /var/lib/servicedeskhub/hub.db-shm
chown servicedesk:servicedesk /var/lib/servicedeskhub/hub.db
systemctl start servicedeskhub
```

---

## 11. Bestaande browsergegevens (LocalStorage) eenmalig importeren

Als er vóór de overstap naar SQLite al taken of agendapunten lokaal in een browser waren opgeslagen onder de sleutel `servicedesk_hub_lite_data_v1`, worden deze **niet** automatisch gewist. Je kunt ze eenmalig naar de centrale database overzetten:

1. Open de **nieuwe** Servicedesk Hub Lite in dezelfde browser (`http://172.30.100.10:3000`, of als je eerder een ander lokaal adres gebruikte: kopieer eerst `localStorage.getItem('servicedesk_hub_lite_data_v1')` op dat oude adres).
2. Open de Developer Tools (`F12` -> tabblad **Console**) en voer uit:
   ```js
   fetch('/api/import', {
     method: 'POST',
     headers: { 'Content-Type': 'application/json' },
     body: localStorage.getItem('servicedesk_hub_lite_data_v1') || '{"tasks":[],"events":[]}'
   }).then(r => r.json()).then(console.log);
   ```
3. De server slaat alleen ontbrekende ID's op (`INSERT OR IGNORE`), dus er ontstaan geen dubbele records.

---

## 12. Veelvoorkomende foutmeldingen oplossen

| Probleem | Mogelijke oorzaak | Oplossing |
| --- | --- | --- |
| `EACCES: permission denied` op `hub.db` | Verkeerde maprechten | Voer uit: `chown -R servicedesk:servicedesk /var/lib/servicedeskhub` |
| `better-sqlite3` buildfout bij `npm ci` | Ontbrekende compilertools of verkeerde Node-versie | Controleer `node -v` (>= 22) en installeer `apt install -y build-essential python3` |
| Service start niet (`systemctl status servicedeskhub`) | Fout in `/etc/servicedeskhub/env` of ontbrekende `dist/` | Bekijk logs via `journalctl -u servicedeskhub -n 50 --no-pager` en draai `npm run build` |
| `De server is momenteel niet bereikbaar` in browser | Service gestopt of firewall blokkeert poort 3000 | Controleer `systemctl status servicedeskhub` en `curl http://127.0.0.1:3000/api/health` |
| Poort 3000 al in gebruik (`EADDRINUSE`) | Ander proces luistert op poort 3000 | Controleer met `ss -tulpn | grep 3000` of pas `PORT` aan in `/etc/servicedeskhub/env` |
