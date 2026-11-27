#!/usr/bin/env bash
# One-time server setup for GitHub Actions deploys. Run as root from a checkout or copy of the repo:
#
#   sudo bash deploy/server/setup-ci-deploy.sh
#
# It installs /usr/local/bin/crm-deploy, lets the "deploy" user run only that command as root,
# gives the deploy user a fresh SSH key that can do nothing except deploy, and prints the values
# to paste into GitHub (Settings -> Environments -> production).
# Re-running it replaces the key (the old one stops working).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_IP="${HOST_IP:-$(hostname -I | awk '{print $1}')}"

# 1. The deploy command (root-owned, not writable by anyone else)
install -o root -g root -m 0755 "$HERE/crm-deploy" /usr/local/bin/crm-deploy
touch /var/log/crm-deploy.log && chmod 0640 /var/log/crm-deploy.log

# 2. Deploy user: key login only, no password
id deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deploy
usermod -p '*' deploy

# 3. Sudo: exactly one command, no password
cat > /etc/sudoers.d/crm-deploy <<'EOF'
Defaults:deploy !requiretty
deploy ALL=(root) NOPASSWD: /usr/local/bin/crm-deploy
EOF
chmod 0440 /etc/sudoers.d/crm-deploy
visudo -cf /etc/sudoers.d/crm-deploy >/dev/null

# 4. A fresh key that can only run the deploy command
SSHDIR=/home/deploy/.ssh
install -d -o deploy -g deploy -m 0700 "$SSHDIR"
[ -f "$SSHDIR/authorized_keys" ] && cp -a "$SSHDIR/authorized_keys" "$SSHDIR/authorized_keys.bak-$(date +%Y%m%d-%H%M%S)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
ssh-keygen -q -t ed25519 -N '' -C "github-actions-crm-deploy" -f "$TMP/key"
echo "restrict,command=\"sudo /usr/local/bin/crm-deploy\" $(cat "$TMP/key.pub")" > "$SSHDIR/authorized_keys"
chown deploy:deploy "$SSHDIR/authorized_keys"; chmod 0600 "$SSHDIR/authorized_keys"

# 5. What to paste into GitHub
echo
echo "================ GitHub: Settings -> Environments -> production ================"
echo
echo "Variable  DEPLOY_HOST  =  $HOST_IP"
echo
echo "Secret  DEPLOY_KNOWN_HOSTS  =  (copy all lines between the markers)"
echo "-----8<-----"
for f in /etc/ssh/ssh_host_*_key.pub; do echo "$HOST_IP $(cut -d' ' -f1,2 "$f")"; done
echo "----->8-----"
echo
echo "Secret  DEPLOY_SSH_KEY  =  (copy all lines between the markers, including BEGIN/END)"
echo "-----8<-----"
cat "$TMP/key"
echo "----->8-----"
echo
echo "This private key is not stored on the server. If you lose it, run this script again."
echo "Old deploy keys were moved to $SSHDIR/authorized_keys.bak-* (the old Flask auto-deploy stops working)."
