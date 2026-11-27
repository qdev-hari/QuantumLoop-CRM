# Working on the CRM as a team

Every change reaches production the same way: **branch → pull request → checks pass → review → merge to
`main` → automatic deploy**. Nobody pushes to `main` directly and nobody deploys by hand.

```
your branch ──push──▶ CI: lint, typecheck, tests
     │
     └─ pull request into main ──▶ CI again + one approving review
                                          │
                                   merge to main
                                          │
                     CI ──▶ build release ──▶ ship to server ──▶ migrate ──▶ switch ──▶ health check
                                                                                   │
                                                          fails? previous release comes back on its own
```

## First-time setup

1. Clone the repo and follow **Run it locally** in `README.md` (Bun, Docker for Postgres, `bun install`,
   `apps/api/.env`, `bun run db:migrate`, `bun run dev:api` + `bun run dev:web`).
2. Never commit `apps/api/.env`, anything in a `data/` folder, database files or exports of real
   customer data. The repository is **public**: anything pushed, even to a branch, is visible to everyone
   and stays in the history.

## Day-to-day

```bash
git switch main && git pull                 # start from the latest main
git switch -c feature/lead-filters          # one branch per change: feature/…, fix/…, chore/…
# … work …
bun run check                               # lint + typecheck + tests, the same as CI
git add -A && git commit -m "Leads: filter by source"
git push -u origin feature/lead-filters
```

Then open a pull request into `main` on GitHub. CI runs on it. When it is green and a teammate has
approved it, **Squash and merge**. The deploy starts by itself; follow it under **Actions**. It takes
about 3–5 minutes, and the site stays up while it runs.

Keep a branch up to date with `git pull --rebase origin main` before you push again, and resolve any
conflicts locally.

### Before you push

- `bun run check` passes. `bun run format` fixes most lint findings.
- Tests need the local database running (`bun run db:up`).
- New behaviour has a test next to the code (`*.test.ts`).

### Database changes

1. Change `apps/api/src/db/schema.ts`.
2. `bun run db:generate` writes a new SQL file in `apps/api/src/db/migrations/`. **Commit it** with
   your change, and never edit a migration that has already been merged.
3. Migrations must be **additive**: add tables, columns and indexes, and keep the old columns. If a
   deploy has to roll back, the previous release keeps working on the newer schema. Remove old columns
   in a later, separate pull request once nothing uses them.

The deploy applies new migrations on the server before switching to the new release.

## When something goes wrong

- **CI failed on your pull request:** open the failed job under **Actions**, fix the code, push again.
- **The deploy failed its health check:** the server switches back to the previous release by itself,
  and the Actions log shows the last 40 log lines from the service. Fix forward with a new pull request.
- **A bad change is live and needs undoing:** on GitHub, **Revert** the merged pull request and merge
  the revert. That deploys the previous code. Database changes stay (they are additive).
- **Emergency rollback without GitHub** (server admin only):

  ```bash
  ls -1t /opt/quantumloop-crm-v2/releases
  sudo ln -sfn /opt/quantumloop-crm-v2/releases/<previous> /opt/quantumloop-crm-v2/current
  sudo systemctl restart quantumloop-crm-v2
  ```

  Then revert on GitHub too, or the next merge brings the bad code back.

## Who can do what

- Everyone in the team: push branches, open and review pull requests.
- `main` is protected: changes arrive only through pull requests with green CI and one approval. Force
  pushes and deleting `main` are blocked.
- Only repository admins can change the `production` environment secrets or run the deploy by hand
  (**Actions → CI/CD → Run workflow** on `main`).
- Server access (SSH as root) is for admins only. The deploy key used by GitHub can do nothing on the
  server except hand over a release.
