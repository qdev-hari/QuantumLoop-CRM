#!/usr/bin/env bash
# Nightly backup: database dump + data folder archive, kept 14 days (PLAN 9).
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

pg_dump --format=custom --no-owner --dbname="$DATABASE_URL" --file="$OUT/db-$STAMP.dump"
tar -czf "$OUT/data-$STAMP.tar.gz" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"

find "$OUT" -type f -mtime +"$KEEP_DAYS" -delete
echo "Backup written: $OUT/db-$STAMP.dump, $OUT/data-$STAMP.tar.gz"
# Restore: pg_restore --clean --no-owner --dbname="$DATABASE_URL" db-<stamp>.dump
#          tar -xzf data-<stamp>.tar.gz -C /var/lib
