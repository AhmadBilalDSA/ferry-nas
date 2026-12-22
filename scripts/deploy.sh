#!/bin/bash
# Deploy the committed tree (HEAD) to an LXC container on a Proxmox host. This is one
# way to run Ferry, not the only one.
#
#   scripts/deploy.sh            # deploy HEAD
#   scripts/deploy.sh --no-build # copy files only (config/doc changes)
#
# How it works: `git archive` packs exactly what is committed (no .env, no
# data/, no node_modules), the tarball goes host -> container with `pct push`,
# it is extracted over /opt/ferry (data/ is left alone), `next build` runs in
# the container, and the systemd unit restarts only if the build succeeded.
# Run `npm ci` in the container by hand if package-lock.json changed.
#
# Settings come from the environment or from .env.deploy next to package.json:
#   FERRY_PVE_HOST=root@192.168.1.2   the Proxmox host (required)
#   FERRY_CTID=100                    the container (required)
#   FERRY_PVE_KEY=~/.ssh/id_ed25519   SSH key (optional)
set -euo pipefail

APP_DIR=/opt/ferry
BUILD=1
[ "${1:-}" = "--no-build" ] && BUILD=0

cd "$(dirname "$0")/.."
if [ -f .env.deploy ]; then . ./.env.deploy; fi
PVE_HOST="${FERRY_PVE_HOST:?set FERRY_PVE_HOST, or put it in .env.deploy}"
CTID="${FERRY_CTID:?set FERRY_CTID, or put it in .env.deploy}"
SSH_OPTS=(-o BatchMode=yes)
if [ -n "${FERRY_PVE_KEY:-}" ]; then SSH_OPTS+=(-i "$FERRY_PVE_KEY"); fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "uncommitted changes in tracked files — commit first, this deploys HEAD" >&2
  exit 1
fi
REV=$(git rev-parse --short HEAD)
TGZ="ferry-$REV.tgz"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git archive --format=tar.gz -o "$TMP/$TGZ" HEAD

echo "-> $TGZ to $PVE_HOST, container $CTID"
scp -q "${SSH_OPTS[@]}" "$TMP/$TGZ" "$PVE_HOST:/tmp/$TGZ"
ssh "${SSH_OPTS[@]}" "$PVE_HOST" "set -e
pct push $CTID /tmp/$TGZ /tmp/$TGZ
rm -f /tmp/$TGZ
pct exec $CTID -- bash -c '
set -euo pipefail
cd $APP_DIR
tar xzf /tmp/$TGZ --exclude=\"data/*\"
rm -f /tmp/$TGZ
find . -maxdepth 2 -name \"._*\" -not -path \"./node_modules/*\" -delete
if [ $BUILD = 1 ]; then npm run build 2>&1 | tail -5; fi
systemctl restart ferry
sleep 4
systemctl is-active ferry
curl -s -o /dev/null -w \"login %{http_code}\n\" http://127.0.0.1:3000/login
'"
echo "deployed $REV"
