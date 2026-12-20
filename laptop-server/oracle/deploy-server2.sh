#!/bin/bash
# Run on the Oracle server: take the new commit and ask the (passive) service to rebuild and restart.
# Refuses when this server is the ACTIVE one (a restart would take the site down for ~7 minutes: 2026-12-16 incident).
set -e
cd ~/mailflow-app
ROLE=$(node -e "try{process.stdout.write(JSON.parse(require('fs').readFileSync(process.env.HOME+'/mailflow-data/role.json','utf8')).role||'unknown')}catch(e){process.stdout.write('unknown')}")
echo "== role on this server: $ROLE"
if [ "$ROLE" != "standby" ]; then
  echo "== REFUSED: this server is not a standby right now ($ROLE); a restart would stop the site. Deploy to the laptop (hot-deploy) and let the standby follow, or pass FORCE=1." 
  if [ "$FORCE" != "1" ]; then exit 3; fi
fi
echo "== before: $(git rev-parse --short HEAD)"
git fetch origin 2>&1 | tail -1
git merge --ff-only origin/master 2>&1 | tail -2
echo "== after: $(git rev-parse --short HEAD)"
echo "== app.env PAIR keys: $(grep -c '^PAIR_' ~/mailflow-data/app.env) lines, passive: $(grep -c '^MAILFLOW_PASSIVE=1' ~/mailflow-data/app.env)"
touch ~/mailflow-data/restart.request
echo "== restart requested $(date -u +%H:%M:%SZ)"
