#!/usr/bin/env bash
# Install an uploaded release folder and switch to it, rolling back if the health check fails.
#
#   sudo ./deploy/deploy.sh            (run from inside the uploaded release folder)
#
# Layout on the server:
#   /opt/quantumloop-crm-v2/releases/<stamp>/   each release
#   /opt/quantumloop-crm-v2/current             symlink to the live release
#   /var/lib/quantumloop-crm-v2/                DATA_DIR (photos, task files) — never touched here
#   /etc/quantumloop-crm-v2.env                 configuration
set -euo pipefail

APP=/opt/quantumloop-crm-v2
ENV_FILE=/etc/quantumloop-crm-v2.env
SERVICE=quantumloop-crm-v2
KEEP=5

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAMP="$(cat "$SRC/VERSION")"
DEST="$APP/releases/$STAMP"

[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (copy deploy/env.example and fill it in)"; exit 1; }
mkdir -p "$APP/releases"
if [ "$SRC" != "$DEST" ]; then
  rm -rf "$DEST"
  cp -a "$SRC" "$DEST"
fi
chmod 0755 "$DEST/crm"
chown -R root:crm "$DEST"

PREVIOUS="$(readlink -f "$APP/current" 2>/dev/null || true)"

echo "Applying migrations…"
set -a; . "$ENV_FILE"; set +a
(cd "$DEST" && sudo -E -u crm ./crm migrate)

echo "Switching to $STAMP…"
ln -sfn "$DEST" "$APP/current"
systemctl restart "$SERVICE"

PORT="${PORT:-3000}"
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null; then
    echo "Healthy. $STAMP is live."
    ls -1dt "$APP"/releases/* | tail -n +$((KEEP + 1)) | xargs -r rm -rf
    exit 0
  fi
  sleep 1
done

echo "Health check failed."
if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then
  echo "Rolling back to $PREVIOUS (migrations are additive and stay applied)."
  ln -sfn "$PREVIOUS" "$APP/current"
  systemctl restart "$SERVICE"
fi
journalctl -u "$SERVICE" -n 40 --no-pager || true
exit 1
