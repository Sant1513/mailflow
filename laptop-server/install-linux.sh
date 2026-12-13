#!/usr/bin/env bash
# Installs the MailFlow server on a Linux machine (Ubuntu 22.04 / 24.04, x64 or arm64: an Oracle
# Cloud Ampere A1 server, for example). Run it as your normal user, NOT root, from the app folder:
#
#   git clone https://github.com/Sant1513/mailflow.git ~/mailflow-app && cd ~/mailflow-app
#   bash laptop-server/install-linux.sh
#
# It is safe to run again. It installs Node 24, Tailscale, a browser for signing PDFs and the
# packages, creates ~/mailflow-data and a systemd service named "mailflow", and prints what is
# left for you to do. It does NOT start the service until ~/mailflow-data/app.env exists, and it
# never opens a port: people reach the server through Tailscale Funnel (outbound only).
# README.md, "Moving to a Linux server", has the whole procedure.
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as your normal user (the database refuses to run as root), not with sudo." >&2
  exit 1
fi
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${MAILFLOW_DATA:-$HOME/mailflow-data}"
SERVICE_USER="$(id -un)"
say() { printf '\n== %s\n' "$*"; }

say "Packages"
sudo apt-get update -y
sudo apt-get install -y ca-certificates curl git build-essential python3 unzip iproute2 procps fonts-liberation fonts-noto-core

say "Node.js 24"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "24" ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node --version

say "Tailscale"
if ! command -v tailscale >/dev/null; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi
# Lets the MailFlow service repair its own Funnel setting without sudo.
sudo tailscale set --operator="$SERVICE_USER" >/dev/null 2>&1 || true

say "Browser for signing PDFs (Chromium)"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
if ! ls "$PLAYWRIGHT_BROWSERS_PATH"/chromium-*/chrome-linux*/chrome >/dev/null 2>&1; then
  sudo env "PATH=$PATH" npx --yes playwright@1.49 install-deps chromium
  npx --yes playwright@1.49 install chromium
fi
CHROME_BIN="$(ls "$PLAYWRIGHT_BROWSERS_PATH"/chromium-*/chrome-linux*/chrome 2>/dev/null | head -n 1 || true)"
echo "Chromium: ${CHROME_BIN:-not found (signing PDFs will not print until CHROME_PATH is set in app.env)}"

say "App packages"
cd "$APP_DIR"
npm ci --include=dev --no-audit --no-fund
(cd laptop-server && npm ci --no-audit --no-fund)

say "Data folder $DATA_DIR"
mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR"
# start.mjs installs packages when package-lock.json changed; they were just installed.
sha256sum package-lock.json | cut -d' ' -f1 | tr -d '\n' > "$DATA_DIR/deps-hash.txt"
if [ -f "$DATA_DIR/app.env" ] && [ -n "$CHROME_BIN" ] && ! grep -q '^CHROME_PATH=' "$DATA_DIR/app.env"; then
  printf '\nCHROME_PATH=%s\n' "$CHROME_BIN" >> "$DATA_DIR/app.env"
fi

say "Shared memory for Postgres"
# systemd-logind deletes a user's POSIX shared memory when their last login session ends
# (RemoveIPC=yes is the default). Postgres keeps its dynamic shared memory there, so logging out of
# the last SSH session could make a running database fail with "could not open shared memory segment"
# (seen on the first Oracle server: a migration step failed the moment an SSH session closed).
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nRemoveIPC=no\n' | sudo tee /etc/systemd/logind.conf.d/50-mailflow-no-removeipc.conf >/dev/null
sudo systemctl restart systemd-logind

say "SSH keepalive for the laptop's sync tunnel"
# The laptop reaches this server through one SSH tunnel (docs/failover-sync-spec.md). When that connection
# drops without a goodbye (Wi-Fi), sshd keeps the dead session, and its port 55433, for hours unless it
# probes: the laptop then cannot reconnect ("remote port forwarding failed"). Drop a silent session after 45 s.
printf 'ClientAliveInterval 15\nClientAliveCountMax 3\n' | sudo tee /etc/ssh/sshd_config.d/50-mailflow-keepalive.conf >/dev/null
sudo sshd -t && sudo systemctl reload ssh

say "systemd service"
UNIT=/etc/systemd/system/mailflow.service
sudo tee "$UNIT" >/dev/null <<EOF
[Unit]
Description=MailFlow server (app, database and background jobs)
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
WorkingDirectory=$APP_DIR/laptop-server
Environment=MAILFLOW_DATA=$DATA_DIR
Environment=TZ=Asia/Kolkata
Environment=PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH
ExecStart=$(command -v node) start.mjs
# restart.request makes start.mjs stop cleanly; systemd starts it again (as the Windows Startup loop does).
Restart=always
RestartSec=10
KillMode=control-group
TimeoutStopSec=180
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable mailflow >/dev/null

if [ -f "$DATA_DIR/app.env" ]; then
  sudo systemctl restart mailflow
  echo "Service started. Follow it with:  journalctl -u mailflow -f   and   tail -f $DATA_DIR/logs/server.log"
else
  echo "Not started yet: $DATA_DIR/app.env does not exist (copy it from the old server, see README.md)."
fi

cat <<EOF

Next:
  1. Join this machine to your tailnet if you have not:   sudo tailscale up --hostname=mailflow-server
  2. Put the old server's app.env in $DATA_DIR (then set LAPTOP_PUBLIC_URL to this machine's
     Funnel address, PG_TIMEZONE=UTC and MAILFLOW_PASSIVE=1 for the first start).
  3. sudo systemctl restart mailflow
  4. Publish it:   tailscale funnel --bg --https=443 http://127.0.0.1:3100
EOF
