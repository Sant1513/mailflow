#!/bin/bash
# Installs Ubuntu's own caddy package and puts the MailFlow config in place WITHOUT starting it (the port is not open yet).
set -e
if ! dpkg -s caddy >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y caddy 2>&1 | tail -3
fi
sudo systemctl stop caddy 2>/dev/null || true
sudo systemctl disable caddy 2>/dev/null || true
caddy version
echo "--- listening on 80 after stop:"; ss -ltn | awk '/:80 /' | head -2; echo "(none above = good)"
