# QuantumLoop CRM v2

Live at https://erp.quantumloop.cloud — Hono on Bun, Drizzle + Postgres, React 19 single-page app.
How the team works on it (branches, pull requests, automatic deploys): `CONTRIBUTING.md`.
Conventions for writing code: `docs/BUILDING.md`. Server and deployment: `deploy/README.md`.

```
apps/api        Hono API, WebSocket, Drizzle schema + migrations, import script, tests
apps/web        React app (TanStack Router/Query, Tailwind 4, Motion)
packages/shared option lists, IST time helpers, realtime message types
python/         ReportLab PDF builders (unchanged from Flask) and the Pillow photo re-encoder
deploy/         systemd unit, Nginx site, deploy/backup scripts, env template
scripts/        release build
```

## Run it locally

Works on Windows, macOS and Linux. Run every command from this folder (the one with this README).

### 1. Install the tools (once)

- **Bun** 1.4.5 or newer: https://bun.sh (check with `bun --version`)
- **Docker Desktop** (or Docker Engine), for the local Postgres database
- **Python 3** with the PDF and photo libraries, used only while a PDF or a visit photo is being
  made: `pip install reportlab Pillow`

### 2. Install the packages

```bash
bun install
```

This creates `node_modules` from `bun.lock`, so everyone gets the same versions.

### 3. Start the database

```bash
bun run db:up
```

Starts Postgres 17 in Docker on `localhost:5433` (user, password and database are all `crm`). The
data is kept in a Docker volume, so it survives restarts. Stop it with `docker compose stop db`.

### 4. Create the settings file

Copy the template:

```bash
cp .env.example apps/api/.env               # Windows PowerShell: Copy-Item .env.example apps/api/.env
```

Then edit `apps/api/.env`:

- `SESSION_SECRET`: any random string of 32+ characters. Generate one with
  `bun -e "console.log(crypto.randomUUID()+crypto.randomUUID())"`
- `DEV_LOGIN=true`: lets you sign in without Google (development only; the server refuses to
  start with it in production)
- On macOS/Linux, if `python` is not Python 3, set `PYTHON_BIN=python3`

### 5. Create the tables

```bash
bun run db:migrate
```

### 6. Start the app

In two terminals:

```bash
bun run dev:api                             # API on http://localhost:3100
```

```bash
bun run dev:web                             # web app on http://localhost:5173
```

Open **http://localhost:5173**.

### 7. Sign in the first time

The database starts empty, so the app opens the **setup** page. Enter a name and any email address
to create the first manager (user id 1). On the sign-in page, use the **Development sign-in** box
at the bottom: type `1` and press *Sign in as user*. Add more users from *Administration > Users*
and sign in as them by their id the same way.

### Optional

- **Load data from the Flask app.** Given a copy of its `leads.db` and `instance/` folder:

  ```bash
  bun run --cwd apps/api import <path/to/leads.db> <path/to/instance>
  ```

  Add `--reset` to empty the database first and import again. Relative paths are read from
  `apps/api`. This is real customer data: keep it on your own machine.
- **Real Google sign-in locally.** Put the OAuth client in `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET`, and add `http://localhost:5173/api/auth/google/callback` as an authorized
  redirect URI in Google Cloud.
- **Gradient watermark.** The moving sidebar and sign-in backgrounds show a small "NEAT" mark unless
  `VITE_NEAT_LICENSE_KEY` is set when the web app is built (see `HANDOVER.md`). Without a key it
  shows everywhere, localhost included; that is expected.

### If something doesn't start

- *Port 5433 is already in use*: another Postgres is running. Stop it, or change the port in
  `docker-compose.yml` and in `DATABASE_URL`.
- *The API exits saying a setting is missing*: check `apps/api/.env` against `.env.example`.
- *PDF download fails*: check `pip install reportlab Pillow` and `PYTHON_BIN`.
- *Port 3000 / 3100 errors on Windows*: Windows reserves some port ranges. The API uses 3100;
  if that is taken too, change `PORT` in `apps/api/.env` and start the web app with the same
  number in `API_PORT` (for example `API_PORT=3200 bun run dev:web`; in PowerShell set
  `$env:API_PORT=3200` first).

## Checks

```bash
bun run lint          # Biome
bun run typecheck     # shared, api, web
bun run test          # API tests (throwaway Postgres database) and web tests
bun run release       # all checks, then a release folder in release/<stamp>
```
