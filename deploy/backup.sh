#!/usr/bin/env bash
# Nightly backup: one dump per company, the control database (the list of companies and super
# admins) and the data folder, kept 14 days (PLAN 9).
# Cron (as root):  15 2 * * *  /opt/quantumloop-crm-v2/current/deploy/backup.sh
# Copy /var/backups/quantumloop-crm-v2 off the server as well (rsync/rclone to another machine).
set -euo pipefail

ENV_FILE=/etc/quantumloop-crm-v2.env
OUT=/var/backups/quantumloop-crm-v2
KEEP_DAYS=14

set -a; . "$ENV_FILE"; set +a
mkdir -p "$OUT"
chmod 0700 "$OUT"
STAMP="$(date +%Y%m%d-%H%M%S)"

# The same server and login as DATABASE_URL, another database.
BASE="${DATABASE_URL%%\?*}"
MAIN_DB="${BASE##*/}"
url_for() { echo "${BASE%/*}/$1"; }
CONTROL="${CONTROL_DB_NAME:-${MAIN_DB}_control}"

# One company's failed dump must not stop the others, but the job still ends with an error.
FAILED=0
dump() {
  pg_dump --format=custom --no-owner --dbname="$(url_for "$1")" --file="$OUT/db-$1-$STAMP.dump" \
    || { echo "BACKUP FAILED: $1" >&2; rm -f "$OUT/db-$1-$STAMP.dump"; FAILED=1; }
}
DATABASES="$(psql -XAt --dbname="$(url_for "$CONTROL")" \
  -c "SELECT db_name FROM tenants WHERE status IN ('active', 'suspended') ORDER BY id")"
[ -n "$DATABASES" ] || { echo "No companies found in $CONTROL; nothing was backed up." >&2; exit 1; }
dump "$CONTROL"
for name in $DATABASES; do dump "$name"; done
tar -czf "$OUT/data-$STAMP.tar.gz" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"

find "$OUT" -type f -mtime +"$KEEP_DAYS" -delete
echo "Backup written to $OUT, stamp $STAMP"
exit $FAILED
# Restore one company without touching the others:
#          pg_restore --clean --no-owner --dbname=postgres://.../<database> db-<database>-<stamp>.dump
#          tar -xzf data-<stamp>.tar.gz -C /var/lib
