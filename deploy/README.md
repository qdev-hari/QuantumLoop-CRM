# Deploying QuantumLoop CRM v2

The server needs only Postgres, Nginx, Python 3 with `reportlab` and `Pillow` (already used by the
Flask app), and the release folder. No Node, no Bun, no Docker on the VPS.

## Automatic deploys (GitHub Actions) — the normal way

Every push to `main` runs `.github/workflows/ci-cd.yml`: lint, typecheck and tests, then a release build
on GitHub, which is streamed over SSH to the server as `deploy@185.199.53.46`. That SSH key is locked
to a single forced command, `sudo /usr/local/bin/crm-deploy`, which:

1. unpacks the release into `/opt/quantumloop-crm-v2/releases/<stamp>-<commit>`;
2. runs `./crm migrate` as the `crm` user (if it fails, nothing live changes);
3. switches the `current` link and restarts `quantumloop-crm-v2`;
4. checks `/api/health` for 30 s and switches back to the previous release if the check fails;
5. keeps the last 5 releases. Its log is `/var/log/crm-deploy.log`.

Only the pinned `/usr/local/bin/crm-deploy` runs as root. The uploaded code runs as `crm`.

### One-time setup

**Server** (as root, from a copy of this repo):

```bash
sudo bash deploy/server/setup-ci-deploy.sh
```

It prints `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS` and `DEPLOY_SSH_KEY`. If you change
`deploy/server/crm-deploy`, run the script again to install the new copy (it also rotates the key).

**GitHub** (repository **Settings**):

1. **Environments → New environment → `production`.**
   - Deployment branches: *Selected branches* → `main`.
   - Variable `DEPLOY_HOST`; secrets `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`, as printed.
   - Optional: *Required reviewers* if every deploy should wait for a manual approval.
2. **Rules → Rulesets → New branch ruleset** for `main` (target: default branch):
   - Restrict deletions; block force pushes.
   - Require a pull request before merging, with 1 approval and *Dismiss stale approvals*.
   - Require status checks to pass: `Lint, typecheck, test`.
3. **Actions → General:** *Require approval for all outside collaborators* (it is a public repo, so
   pull requests from forks must not run without a maintainer looking first). Forks never receive
   the `production` secrets.
4. **General → Pull Requests:** allow squash merging; turn on *Automatically delete head branches*.

## Security settings

The app limits requests, refuses oversized ones and sends its own security headers. Every setting has a
default that is right for production, so none needs setting on an existing server.

| Setting | Default | What it does |
| --- | --- | --- |
| `LISTEN_HOST` | empty: `127.0.0.1` in production | Address the server listens on. Nginx must proxy to `127.0.0.1`. |
| `CSP_MODE` | `enforce` | The content security policy: `enforce`, `report` (only logged in the browser console) or `off`. |
| `RATE_LIMIT_ADDRESS` | `3000` | Requests a minute from one visitor address. `0` turns it off. |
| `RATE_LIMIT_USER` | `600` | Requests a minute from one signed-in person (and one super admin). `0` turns it off. |
| `RATE_LIMIT_HEAVY` | `20` | Downloads and imports a minute for one person. `0` turns it off. |
| `REALTIME_MAX_SOCKETS_PER_USER` | `10` | Live sockets (open tabs) one person may hold. |

Behind Nginx, `TRUST_PROXY_HEADERS=true` is required. Without it the app sees every visitor as Nginx's
own address, so the per-address limits and sign-in lockouts cannot tell visitors apart.

The service worker keeps `index.html` together with its headers. For someone who already has the app
cached, a change to `CSP_MODE` takes effect when they next receive a new release, not at once.

**Bringing a live Nginx up to the template.** First keep a copy of the current site file:

```bash
sudo cp /etc/nginx/sites-available/quantumloop-crm-v2 /etc/nginx/sites-available/quantumloop-crm-v2.bak
```

Then open it, and copy in the `limit_req_zone`, `limit_conn_zone`, `limit_*` and timeout lines from
`/opt/quantumloop-crm-v2/current/deploy/nginx-site.conf`. Keep your own `server_name` and certificate
paths. The three security `add_header` lines can go, since the app now sends those headers itself.

```bash
sudo nano /etc/nginx/sites-available/quantumloop-crm-v2
```

Check the file and reload. If the check fails, nothing changes; copy the `.bak` file back to undo.

```bash
sudo nginx -t && sudo systemctl reload nginx
```

## Manual deploy (fallback)

Only if GitHub Actions is unavailable. Build on any machine with Bun, then:

```bash
bun scripts/release.ts
tar -czf crm-release.tar.gz -C release/<stamp> .
ssh root@185.199.53.46 'crm-deploy' < crm-release.tar.gz
```

## Companies (multi-tenant)

One server runs many companies. Each has its own database, its own folder under `DATA_DIR/tenants/<id>`
and its own address. The company the server already ran for is the first one: it keeps `DATABASE_URL`,
`DATA_DIR` and `APP_URL` exactly as they were. A small control database (`<database>_control`) holds the
list of companies and the super admins.

**Before the first multi-tenant release reaches a server** (once):

1. Back up, and rehearse on a copy of the live database first.
2. Let the app create databases: `sudo -u postgres psql -c 'ALTER ROLE crm CREATEDB;'`
3. Install the new `deploy/postgresql-small-vps.conf` (100 connections) and restart Postgres.
4. DNS: a wildcard record `*.<PLATFORM_DOMAIN>` to the server. Certificate: one that covers it.
5. Nginx: the new `deploy/nginx-site.conf`.
6. `/etc/quantumloop-crm-v2.env`: add `PLATFORM_DOMAIN`, and raise `REALTIME_MAX_SOCKETS`.
7. Deploy. `crm migrate` creates the control database, lists the existing company as the first, and
   updates every company's database. If one company's update fails the release is not switched on.
8. Create the first super admin. It prints a one-time link; open it to choose a password and add an
   authenticator app:

   ```bash
   cd /opt/quantumloop-crm-v2/current
   set -a; . /etc/quantumloop-crm-v2.env; set +a
   sudo -E -u crm ./crm create-admin you@example.com "Your Name"
   ```

   Run it again with the same email if that person loses their phone or password.

Google sign-in needs no change: every company shares the first company's two redirect addresses, and the
app passes each visit on to the right company. `GOOGLE_ALLOWED_DOMAIN`, `GOOGLE_BOOTSTRAP_EMAILS` and the
recovery login apply to the first company only.

## Build a release (on the development machine)

```bash
cd v2
bun run release        # lint, typecheck, tests, then scripts/release.ts
# or, to skip the checks:  bun scripts/release.ts
```

This writes `v2/release/<stamp>/`. Copy it to the server:

```bash
scp -r release/<stamp> user@vps:/tmp/crm-<stamp>
```

## One-time server setup

```bash
# 1. Service user and folders
sudo useradd --system --home /var/lib/quantumloop-crm-v2 --shell /usr/sbin/nologin crm
sudo mkdir -p /opt/quantumloop-crm-v2/releases /var/lib/quantumloop-crm-v2
sudo chown crm:crm /var/lib/quantumloop-crm-v2

# 2. Database
sudo -u postgres psql -c "CREATE ROLE crm LOGIN PASSWORD 'CHANGE_ME';"
sudo -u postgres psql -c "CREATE DATABASE crm OWNER crm;"
sudo cp /tmp/crm-<stamp>/deploy/postgresql-small-vps.conf /etc/postgresql/*/main/conf.d/
sudo systemctl restart postgresql

# 3. Configuration
sudo cp /tmp/crm-<stamp>/deploy/env.example /etc/quantumloop-crm-v2.env
sudo chmod 600 /etc/quantumloop-crm-v2.env
sudo nano /etc/quantumloop-crm-v2.env      # DATABASE_URL, SESSION_SECRET, APP_URL, Google keys

# 4. Python helpers' dependencies (already present if the Flask app runs here)
python3 -c "import reportlab, PIL; print('ok')"

# 5. Service and Nginx
sudo cp /tmp/crm-<stamp>/deploy/quantumloop-crm-v2.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable quantumloop-crm-v2
sudo cp /tmp/crm-<stamp>/deploy/nginx-site.conf /etc/nginx/sites-available/quantumloop-crm-v2
#   edit server_name and certificate paths, then:
#   Nginx must proxy to 127.0.0.1: in production the app listens only there. A server whose proxy runs
#   on another machine sets LISTEN_HOST=0.0.0.0 and closes the port in its firewall.
sudo ln -s /etc/nginx/sites-available/quantumloop-crm-v2 /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# 6. Google sign-in: add https://<your-domain>/api/auth/google/callback as an authorised
#    redirect URI on the existing OAuth client in Google Cloud Console.

# 7. Nightly backups
echo '15 2 * * * root /opt/quantumloop-crm-v2/current/deploy/backup.sh' | sudo tee /etc/cron.d/quantumloop-crm-v2
```

## Deploy (every release)

```bash
sudo /tmp/crm-<stamp>/deploy/deploy.sh
```

It copies the release into `/opt/quantumloop-crm-v2/releases/`, applies migrations, switches the
`current` link, restarts the service, checks `/api/health`, and rolls back to the previous release if the
check fails. The last five releases are kept.

## Cutover from the Flask app (PLAN 10)

1. Staging has passed the parity checklist (SPEC 17) for all three roles.
2. Announce a short maintenance window. Stop the Flask service.
3. Import the live data (the import refuses a non-empty database unless `--reset` is given):

   ```bash
   cd /opt/quantumloop-crm-v2/current
   set -a; . /etc/quantumloop-crm-v2.env; set +a
   sudo -E -u crm ./crm import /path/to/crm-ql/leads.db /path/to/crm-ql/instance
   sudo -E -u crm ./crm verify-import /path/to/crm-ql/leads.db /path/to/crm-ql/instance
   ```

   The import copies `field_visit_photos` and `task_files` into `DATA_DIR` and checks every photo's
   checksum. Read its report: references to deleted users are cleared (names are kept on log rows).
4. Point Nginx at v2 (this site file) and sign in as each role; run the smoke list.
5. Keep the Flask service, `leads.db` and `instance/` untouched for 30 days. Rollback = point Nginx back
   to Flask. Anything entered in v2 meanwhile would need re-keying, so decide within the first day.
6. Everyone signs in with Google once (old Flask sessions cannot carry over).

## Recovery login

```bash
cd /opt/quantumloop-crm-v2/current && ./crm hash-password
```

Put the printed hash in `MANUAL_ADMIN_PASSWORD_HASH`, set `MANUAL_ADMIN_LOGIN_ENABLED=true`,
restart, sign in at `/admin-login`, then turn it off again.

## Footprint

Measured on 2026-11-26 in a Debian container from the release build: 49 MB idle, 75 MB after an import and serving PDFs, photos and files. Measure again on the VPS after cutover and record here: `systemctl status quantumloop-crm-v2` (memory),
`ps -o rss,cmd -C crm`, and Postgres via `ps -o rss,cmd -u postgres`.
