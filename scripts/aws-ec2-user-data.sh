#!/usr/bin/env bash
# CloudScale - EC2 user-data bootstrap script.
#
# Paste into EC2 Launch > Advanced details > User data, after setting
# REPO_URL below to your GitHub repository. Runs once as root on first boot:
# installs Docker + Git, clones the app, builds the image and starts the
# container on host port 80.
#
# NO SECRETS ARE HARDCODED HERE. For production data, create
# /opt/cloudscale-app/.env on the instance (DATABASE_URL to Amazon RDS,
# SESSION_SECRET) with chmod 600, then restart the container. Without that
# file the app starts in local JSON demo mode only.
set -euo pipefail
exec > >(tee -a /var/log/cloudscale-user-data.log) 2>&1

REPO_URL="https://github.com/REPLACE-WITH-YOUR-USERNAME/cloudscale-app.git"
APP_DIR="/opt/cloudscale-app"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y docker.io git curl
systemctl enable --now docker

if [ ! -d "$APP_DIR/.git" ]; then
  git clone "$REPO_URL" "$APP_DIR"
else
  git -C "$APP_DIR" pull --ff-only || true
fi

cd "$APP_DIR"
docker build -t cloudscale-app .

# Use the env file only if the operator created one (RDS DATABASE_URL etc.).
ENV_ARGS=()
if [ -f "$APP_DIR/.env" ]; then
  chmod 600 "$APP_DIR/.env"
  ENV_ARGS=(--env-file "$APP_DIR/.env")
else
  echo "WARNING: $APP_DIR/.env not found - starting in JSON demo mode."
  echo "Create it with DATABASE_URL (Amazon RDS) and SESSION_SECRET, then restart the container."
fi

docker rm -f cloudscale 2>/dev/null || true
docker run -d --name cloudscale --restart unless-stopped \
  "${ENV_ARGS[@]}" -e NODE_ENV=production -e PORT=3000 \
  -p 80:3000 cloudscale-app

# Basic health check so bootstrap failures are visible in the log.
for i in $(seq 1 15); do
  if curl -fs http://127.0.0.1/health; then
    echo "CloudScale is healthy on port 80."
    exit 0
  fi
  sleep 2
done
echo "WARNING: health check did not pass yet; inspect: docker logs cloudscale"
docker logs --tail 50 cloudscale || true
