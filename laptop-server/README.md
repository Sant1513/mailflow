# MailFlow laptop server

MailFlow runs on **one server at a time**: the cloud (Vercel + Supabase) or this Windows laptop. The switch is the `SystemState` row in the cloud database. You change it in **Settings → Server** (`lib/system/serverState.ts`). Vercel always stays the public front door, so these never change:

- the address the team uses (https://mailflowbymasai.vercel.app);
- Google sign-in;
- the unsubscribe and tracking links in sent emails.

```mermaid
flowchart LR
  team["Team / Gmail / email links"] --> vercel["Vercel middleware.ts"]
  vercel -->|"switch = cloud"| supa[("Supabase Postgres")]
  vercel -->|"switch = laptop"| funnel["Tailscale Funnel<br/>443 → 3100"]
  funnel --> app["start.mjs → app<br/>127.0.0.1:3100"]
  app --> pg[("Postgres<br/>127.0.0.1:5433<br/>never exposed")]
  pg -->|"active: push every 30 min"| supa
  supa -->|"standby: nightly pull 03:00 IST"| pg
  storage[("Supabase Storage")] -->|"final files"| files["mailflow-data/files"]
```

## Roles

`start.mjs` reads the switch every 15 seconds and reports a heartbeat. Its role follows the switch:

- **Standby (MailFlow on the cloud, the normal case).** Only the database runs here, and nothing is written to the cloud. The laptop does four things:
  - pulls a full copy of the cloud database every night at 03:00 IST, and on start-up if the last copy is over a day old;
  - archives finished files (below);
  - answers file requests with a small standby file server;
  - watches cloud Recruiter Bulk Sends (below);
  - sends the Recruiter Bulk Sends marked "Send from the laptop" (below), straight on the cloud database.
- **Active (MailFlow on the laptop).**
  - Runs the app on `127.0.0.1:3100` and every scheduled job.
  - Pushes a full copy to the cloud every 30 minutes, so the cloud is never more than 30 minutes behind.
  - Every minute it loads `/api/ping` through the public address (Vercel → Funnel → here). If that fails, it switches the Funnel entry for 443 → 3100 off and on again, at most every 10 minutes.
  - If the public address stays unreachable for **10 minutes**, it hands MailFlow back to the cloud by itself.
- **Handover.**
  1. When someone switches in Settings → Server, everyone sees "MailFlow is switching servers".
  2. After a 30-second grace, the active database is copied to the other one (`copy-db.mjs`: one transaction, row counts checked, never copies `SystemState` or the migration history).
  3. Then the switch flips.
- **Cloud safety moves.** A switch to the laptop that hasn't finished in 15 minutes is cancelled. A switch to the cloud is completed without the laptop after 20 minutes. (A real handover of the 450,000-row database takes about 5 minutes: 30 s grace, backup, a 2½-minute copy, the app starting; the old 5-minute limit cancelled one 7 seconds before it finished.)

Without `mailflow-data\supabase.env` there is no switch, and the laptop is always the active server.

## Where things live

| What | Where |
| --- | --- |
| The app being served | `C:\Users\abhis\mailflow-live`, a git worktree of this repo. Development in `code\mailflow` never disturbs it. |
| Database, settings, logs, backups, files | `C:\Users\abhis\mailflow-data`, overridden with `MAILFLOW_DATA`. |
| App secrets | `mailflow-data\app.env` (includes `CRON_SECRET` and `LAPTOP_PUBLIC_URL`). Private: never commit or share it. |
| Cloud connection for the switch, copies and file archive | `mailflow-data\supabase.env` (its `SUPABASE_DATABASE_URL` becomes the app's `CONTROL_DATABASE_URL`). Private. |
| Database password | `mailflow-data\db.json` |
| Logs | `mailflow-data\logs\server.log` (supervisor, jobs, watchdog) and `app.log` (the app) |
| Nightly backups | `mailflow-data\backups\YYYY-MM-DD\*.csv.gz`. Every table, taken at 03:00 IST (or as soon as the laptop is on if the last one is over a day old). The last 7 are kept. |
| Pre-pull backups | `mailflow-data\backups\pre-pull-*`. The laptop's own data is backed up before anything is copied into it. The last 5 are kept. |
| Archived files | `mailflow-data\files` |
| Build markers | `mailflow-data\built-commit.txt`, `deps-hash.txt` |
| Connection readings | `mailflow-data\netstats.json`: Wi-Fi signal and link speed (numbers only), CPU and free memory, rewritten about every 45 s by `netstats.mjs`; read by `/api/server-info` for the connection pill. Safe to delete; the app works without it. |

## What `start.mjs` does

1. Starts Postgres from `./node_modules` (embedded, no installer), listening on 127.0.0.1 only.
2. Applies new migrations (`prisma migrate deploy`).
3. Runs `npm install` when `package-lock.json` changed since the last start, so a version that adds a library also builds here.
4. Rebuilds the app when the git commit differs from the last build, so the laptop never runs an older MailFlow than the cloud.
5. Follows the switch (above). While active, it runs the app, restarts it if it stops unexpectedly, and runs these jobs (the list and the rules for when a job is due are in `schedule.mjs`):

| Job | When (laptop, UTC) |
| --- | --- |
| `send-queue` (campaigns, Quick Send) | every minute |
| `recruiter-send` (Recruiter Bulk Send) | every minute |
| `gmail-sync`, `follow-ups`, `sheets-sync`, `bounce-scan` | every 15 minutes |
| `placement-reports` | every 30 minutes |
| `reply-scan` | every 10 minutes |
| `scheduled-send`, `scheduled-replies` | 00:00 |
| `weekly-report` | Mondays 03:30 (09:00 IST) |
| `sla-check` | 08:00 |
| `deliverability-digest` (bounces and unsubscribes per mailbox; sent when a mailbox is over the bounce line, and as a summary on Mondays) | every 30 minutes from 03:00 to 08:35 (08:30-14:05 IST). The route does its work once per IST day and tries again on the next call when nothing could be sent. |
| `exceptions-report` (what is stuck, stale, unread or not arriving; only when there is something to say) | every 30 minutes from 03:15 to 08:50 (08:45-14:20 IST), same rule |
| `signing-reminders` | 09:00 |
| `housekeeping` | 20:30 (2 AM IST) |
| `daily-digest`, the 8 PM IST daily report | 14:35 (20:05 IST). The route skips weekends and a day already sent. |

Vercel's own crons are not forwarded to the laptop (`middleware.ts` skips `/api/cron/*`). When the cloud is active, GitHub Actions and the Vercel daily crons run these instead (see `ARCHITECTURE.md` §11).

**After the laptop has been off**, overdue work runs as soon as it is back:
- queued emails carry on sending;
- half-sent campaign emails are checked against Gmail's Sent folder, so nothing goes out twice;
- daily jobs missed by less than 12 hours still run.

## Watchdog for cloud sends (standby)

Every 2 minutes on standby, the laptop looks in the **cloud database** for a Recruiter Bulk Send that is `SENDING` but hasn't sent or claimed anything for its pause + 75 seconds. That is usually a dropped hand-over between sender runs. Only when it finds one does it call the cloud's `/api/cron/recruiter-watchdog` to restart it. Checking the database first means no Vercel call at all while nothing is stuck, which matters under Vercel Hobby's CPU limits.

## Send from the laptop (Recruiter Bulk Send, standby)

To save Vercel's monthly "Fluid Active CPU" (Hobby: 4 hours), a Recruiter Bulk Send can be started with **Send from: This laptop** (step 7 of the send page). This is **not** a server switch: MailFlow stays on the cloud, nothing is copied and nobody sees "switching servers". Only that send's emails go out from here.

- While the laptop is on **standby**, `start.mjs` runs `recruiter-runner.ts` as a child process (`node --import tsx laptop-server/recruiter-runner.ts`, log: `logs\recruiter-runner.log`). It connects to the **cloud** database (the direct link, `SUPABASE_DIRECT_URL` from `supabase.env` with 5 connections, never the laptop's own Postgres; the transaction pooler on port 6543 with one connection made every query ~175 ms and planning one round take 10 s, so a send crawled at ~11 emails a minute) and runs the app's own sender (`lib/recruiterSend/worker.ts`, the same claims, pauses, limits and Gmail code) for sends marked `runOn = 'laptop'` only. Runs last up to 5 minutes and go round after round (no Vercel 60 s limit), one email per mailbox per round and every mailbox in each round; each mailbox still waits its own pause between emails. One log line per round shows how long planning and sending took. Secrets (`ENCRYPTION_KEY`, Google client, `SUPABASE_*` for a video) come from `app.env`.
- Vercel's sender (cron, dispatch, watchdog, hand-overs) skips those sends. If the laptop's heartbeat is **silent for 10 minutes**, the cloud takes the send over by itself (`runOn` → `cloud`, `runOnChangedAt` set, audit entry `RECRUITER_SEND_MOVED_TO_CLOUD`); the page shows "Moved to the cloud — the laptop went offline". Messages are claimed before they go out, so none is sent twice; one the laptop left half-sent is marked "check the Sent folder" instead of being re-sent.
- The choice is offered only while the laptop is online. When MailFlow is already **active** on the laptop, the page says "Already running on the laptop" and the app here sends everything itself (`MAILFLOW_SERVER=laptop`); the runner is stopped while active and before the copy of a switch to the laptop.
- When a laptop send finishes it is simply COMPLETED; there is nothing to switch back.

Needs nothing extra on the laptop beyond what it already has: `tsx` comes with the app's packages (`npm install --include=dev`, done by `start.mjs` when `package-lock.json` changes), and the new code is picked up the usual way (`git checkout --detach master` in `mailflow-live`, then `restart.request`). Deploy the cloud first so the database has the `runOn` column.

## Mailbox readers (standby)

Replies and bounces are read from every connected Gmail mailbox on a schedule (the inbox sync, the reply scan for backup mailboxes, the bounce scan). While the laptop is on **standby**, `start.mjs` runs `scan-runner.ts` as a child process (`node --import tsx laptop-server/scan-runner.ts`, log: `logs\scan-runner.log`) that does all three every 10 minutes, straight on the **cloud** database with the app's own code (the same direct link as the recruiter sender). Not a server switch: nothing is copied.

- The cloud's timer (Supabase pg_cron: `mailflow-reply-scan` every 10 minutes, `mailflow-bounce-scan` every 15, `mailflow-gmail-sync` every 30; the 15-minute `dispatch` heartbeat as a fallback) first asks one tiny question: is some mailbox stale, i.e. neither read nor touched for 25 minutes (40 for the inbox sync)? While the runner is alive every mailbox is current, so those calls answer "skipped" and cost one query. When the laptop is off, mailboxes go stale and the cloud reads them itself. Nothing to switch; a crashed runner leaves a mailbox unread for at most that long. `?force=1` on an endpoint runs it anyway.
- While **active**, the app here runs those jobs itself (table above) and the runner is stopped.
- Needs nothing extra beyond `tsx` (same as the recruiter sender). New code is picked up the usual way (`git checkout --detach master` in `mailflow-live`, then `restart.request`).

## File archive

Signing attachments and signed PDFs live in Supabase Storage (bucket `mailflow-files`) while a document is in progress. About every 6 hours (first run a minute after start), the laptop handles each final file:

1. downloads it;
2. checks it;
3. keeps it under `mailflow-data\files`;
4. deletes the cloud copy;
5. switches its reference to `archive:`.

This keeps Supabase within its free plan. The cloud fetches archived files from the laptop through signed links that last 5 minutes. On standby the app isn't running, so a small file server answers on the app's port instead.

## Standalone mode (Supabase paused)

Used while the free Supabase project is over its limits: the laptop is the **only** server, there is no cloud copy to follow, and nothing talks to Supabase.

**How it is on:**

- `MAILFLOW_DATA\supabase.env` is renamed to `supabase.env.paused`. With no `supabase.env`, `start.mjs` runs the laptop as always active, sets `MAILFLOW_STANDALONE=1` for the app, and writes the switch row (`SystemState`) in the laptop's own database every 30 s. Nothing is pushed to or pulled from the cloud, and the laptop never hands back by itself.
- Vercel has `MAILFLOW_LAPTOP_URL` set to the laptop's public address (`LAPTOP_PUBLIC_URL`). The front door (`middleware.ts`) then forwards everything there without reading the cloud database, and never runs the cloud timers.
- Nothing connects to Supabase at all (2026-12-04): its 7 pg_cron timers are switched off (their original definitions are saved in `MAILFLOW_DATA\supabase-cron-jobs.backup.json`), the Vercel build skips `prisma migrate deploy` when `MAILFLOW_LAPTOP_URL` is set, and Vercel's production `DATABASE_URL` / `DIRECT_URL` point at an unreachable placeholder. The real Supabase URLs are still in `supabase.env.paused`.
- `BACKUP_COPY_DIR` in `app.env` is left unset on purpose: backups stay on the laptop only (`backups\`, 7 kept).

**If the laptop is off:** the site shows "MailFlow is paused for now" (503). Nothing is lost, and nothing runs anywhere else. Links in emails already sent still work: click links redirect to their destination (the click isn't counted) and open pixels answer with an empty image; unsubscribe and RSVP links need the laptop and work again when it is back. When it returns, overdue jobs run, half-sent emails are checked against the Gmail Sent folder, and sign-ins carry on (sessions are in the laptop database).

**Going back to Supabase** (when the project is restored or upgraded):

0. Put Supabase's connection back first: in Vercel production set `DATABASE_URL` to `SUPABASE_DATABASE_URL` and `DIRECT_URL` to `SUPABASE_DIRECT_URL` from `supabase.env.paused`, and switch the timers on again with `select cron.alter_job(<id>, active := true)` for jobs 1-7 (`select jobid, jobname from cron.job`; the saved JSON lists each one). Don't redeploy until step 2, so the pinned front door keeps working.
1. Rename `supabase.env.paused` back to `supabase.env`, then create `restart.request`. The laptop follows the cloud's switch row again, which says "laptop", so it stays active and the next push (within 30 minutes, once something has changed) rewrites the cloud copy from the laptop.
2. In Vercel, remove `MAILFLOW_LAPTOP_URL` and redeploy. The front door follows the switch row again.
3. When the cloud copy is current (Settings → Server → "Last copy between servers"), switch to the cloud there if you want it back as the main server. That is the normal handover, with a full copy.

Do step 1 only when the Supabase project is healthy: a copy to the cloud rewrites its whole database in one transaction, which briefly needs about twice the space.

## Moving to a Linux server (Oracle Cloud Always Free)

So MailFlow keeps running when the laptop is off. The server is a copy of this one on Linux: the same `start.mjs`, the same Postgres, the same app, reached the same way (Vercel forwards to it through Tailscale Funnel). Only one server is ever live; the laptop stays as the way back.

**What carries over, and how it is proven** (the point of this procedure: nothing lost, nobody signed out, no connection to redo):

| What | How it moves | Proof |
| --- | --- | --- |
| Every table (sessions, users, mailboxes and their tokens, sends, replies, suppressions, templates, settings) | `move-data.mjs`: one snapshot, one transaction | Every table's content is hashed on the source snapshot and on the copy before it commits; any difference rolls the whole copy back |
| Sign-ins | Sessions are database rows, so they move with the data. `NEXTAUTH_SECRET` and the public address (`NEXTAUTH_URL`, the Vercel address) do not change | e2e test: the same session cookie signs the same user in on the new server |
| Gmail / Google / Slack / Sheets connections | Tokens are encrypted with `ENCRYPTION_KEY`; `app.env` is copied unchanged (only the three lines below differ) | e2e test: tokens encrypted on the old server decrypt on the new one |
| Files folder (signed documents) | `files/` copied, then hashed on both sides | `hash-files.mjs` output identical |
| Gmail push, Google sign-in redirects, links in sent emails | They point at the Vercel address, which does not change | none needed |
| Backups | Nightly on the server, and `pull-backup.mjs` fetches the newest to your own computer | `restore-backup.mjs` checks every row count; e2e test restores a backup and compares |

`laptop-server/e2e-server.mjs` runs all of that on two throwaway servers (GitHub Actions: `.github/workflows/linux-server.yml`, on x64 and on arm64, the architecture of Oracle's Ampere servers).

**Your part: the Oracle account** (nobody else can do this for you). Sign up at oracle.com/cloud/free, choosing the home region with care (it cannot be changed, and the free Arm servers are sometimes "out of capacity" in busy regions: pick one with capacity, e.g. Mumbai or Hyderabad, and retry later if needed). Upgrade the account to Pay As You Go: Oracle says Always Free resources stay free after the upgrade, and it protects the server from the idle clean-up (Oracle may reclaim a free instance whose CPU, network and memory all stay under 20% for 7 days). Then create one instance: image Canonical Ubuntu 24.04 (aarch64), shape VM.Standard.A1.Flex with 2 OCPUs and 12 GB (the Always Free amount since June 2026), a 100 GB boot volume, and your SSH public key. Leave every inbound rule closed except SSH (22): people never connect to this server directly.

**1. Install** (on the server, over SSH):

```bash
git clone https://github.com/Sant1513/mailflow.git ~/mailflow-app && cd ~/mailflow-app
bash laptop-server/install-linux.sh
sudo tailscale up --hostname=mailflow-server        # open the printed link and approve the machine
```

**2. Settings.** Copy the laptop's `app.env` over the tailnet (never through git or a chat) and change only these lines:

```powershell
scp C:\Users\abhis\mailflow-data\app.env ubuntu@mailflow-server:mailflow-data/app.env
```

- `LAPTOP_PUBLIC_URL=https://mailflow-server.<your-tailnet>.ts.net` (this server's Funnel address)
- `PG_TIMEZONE=UTC` (the cloud database always ran in UTC; the laptop's runs in IST, which only matters to hand-written SQL)
- `MAILFLOW_PASSIVE=1` (first start: database, tables and build only; no app, no jobs, nothing can send)

Everything else (`NEXTAUTH_URL`, the secrets, the keys) stays exactly as on the laptop. Then `sudo systemctl restart mailflow`, wait for the line "MAILFLOW_PASSIVE=1: database, migrations and build only" in `~/mailflow-data/logs/server.log` (the first build takes a few minutes), and publish it: `tailscale funnel --bg --https=443 http://127.0.0.1:3100`.

**3. Rehearsal** (the laptop stays live; nothing on it is written). From the laptop, open a tunnel to the server's database in one window and run the move in another; it ends with a line saying every table was checked:

```powershell
ssh -N -L 55433:127.0.0.1:5433 ubuntu@mailflow-server
```

```powershell
$l = Get-Content $env:USERPROFILE\mailflow-data\db.json | ConvertFrom-Json
$r = ssh ubuntu@mailflow-server "cat mailflow-data/db.json" | ConvertFrom-Json
$env:MOVE_FROM_URL = "postgresql://$($l.user):$($l.password)@127.0.0.1:5433/$($l.database)"
$env:MOVE_TO_URL = "postgresql://$($r.user):$($r.password)@127.0.0.1:55433/$($r.database)"
node laptop-server\move-data.mjs
```

The copy takes about a minute for today's data (about 450,000 rows, 250 MB). Run it as often as you like; each run replaces the server's data.

**4. Cutover** (about 10 minutes; while it runs people see "MailFlow is paused for now", emails already waiting go out afterwards, and links in sent emails keep working):

1. On the laptop, make the data stand still: add `MAILFLOW_PASSIVE=1` to `app.env`, create `restart.request`. Wait for "MAILFLOW_PASSIVE=1" in `logs\server.log` (the database stays up, the app and every job are off).
2. Run the move (step 3). Copy the files too: `scp -r C:\Users\abhis\mailflow-data\files ubuntu@mailflow-server:mailflow-data/`, then compare `node laptop-server\hash-files.mjs <folder>` on both sides.
3. On the server remove `MAILFLOW_PASSIVE=1` from `app.env`, `touch ~/mailflow-data/restart.request`; wait for "Ready." and "Role: ACTIVE".
4. In Vercel (production) set `MAILFLOW_LAPTOP_URL` to the server's Funnel address and redeploy. Check https://mailflowbymasai.vercel.app/api/ping and sign in.
5. On the laptop stop MailFlow for good (two live servers would send everything twice): delete or rename `MailFlow server.vbs` in the Startup folder, and keep the laptop's `app.env` set to `MAILFLOW_PASSIVE=1`.
6. Schedule `pull-backup.mjs` (see its header) so your own computer keeps the newest backup.

**Way back** (the laptop's own data is never changed by any of this, so it is always a complete copy as of the cutover): put the server in passive mode (`MAILFLOW_PASSIVE=1`, restart), start the laptop in passive mode too, run the move the other way (swap `MOVE_FROM_URL` and `MOVE_TO_URL`; the tunnel still goes to the server), then on the laptop remove `MAILFLOW_PASSIVE=1`, put the Startup script back and create `restart.request`, set `MAILFLOW_LAPTOP_URL` back to the laptop's Funnel address in Vercel and redeploy. Work done on the server in the meantime comes back with the data.

**If the server is ever lost:** `node laptop-server\restore-backup.mjs <backup folder>` loads the newest pulled backup into any MailFlow database (checks every table's row count before it commits).

## Two servers: change-only sync and automatic take-over

Design, proofs and known limits: `docs/failover-sync-spec.md` (sections 6b to 6d).

**Phase 1, the copy (live since 13 Dec).** `PAIR_ROLE=publisher` on the laptop, `PAIR_ROLE=subscriber` on the Oracle server. The laptop opens one outbound SSH tunnel and the server follows every change by PostgreSQL logical replication (only changes travel, never whole tables).

**Phase 2, the take-over (built 14 Dec, switched off until `PAIR_FAILOVER=1`).** When it is on, both servers run the same code and decide by themselves who serves, so MailFlow keeps working when the laptop is off, asleep or offline:

- `app.env` on BOTH servers: `PAIR_FAILOVER=1` and `PAIR_PEER_URL=<the other server's public address>` (laptop: the Oracle Funnel address; server: the laptop's). Keep `PAIR_ROLE` as it is. Secrets must be identical on both (NEXTAUTH_SECRET, ENCRYPTION_KEY, CRON_SECRET, Google and SMTP credentials) or sign-ins and Gmail break after a take-over.
- Vercel production: `MAILFLOW_UPSTREAMS=laptop=<laptop public address>,server=<server public address>` (replaces `MAILFLOW_LAPTOP_URL` while set), then redeploy.
- Roll out: ship the code to the Oracle server first (the `ServerEpoch` migration is applied when it starts), then the laptop, then Vercel, then switch `PAIR_FAILOVER=1` on, server first.
- Normal day: the laptop serves, the server follows. Laptop off for 5 minutes: the server serves (`Settings → Server` and the top-bar pill show it). Laptop back: it checks its own tail, follows the server, and after the server has served at least 10 minutes and the laptop has been caught up for a minute MailFlow is handed back (people see "switching servers" for a few seconds).
- Deploying while both are on: ship to the server first, restart the laptop last; the server will serve for the minutes the laptop restarts (about 5 to 10) and hands back.
- Slack tells you about every take-over, hand-back, and any full copy that was needed (the old copy is kept in `backups\pre-reseed-*`).
- `MAILFLOW_PASSIVE=1` stays in the Oracle `app.env`: it is ignored while `PAIR_FAILOVER=1`, and it keeps the server passive (never serving) if the take-over is switched off.
- To turn it off again: remove `PAIR_FAILOVER=1` from both `app.env` files, restart the server first then the laptop, and put `MAILFLOW_LAPTOP_URL` back in Vercel (remove `MAILFLOW_UPSTREAMS`). If the server is serving at that moment, wait for the hand-back first.
- Drill timings can be shortened with `PAIR_*_S` keys (see `failover-logic.mjs`): never do that on the live pair.

## Connection pill (why a page is slow)

The top bar shows a small pill next to the server badge: signal bars and the typical response time (the median time to first byte of the page's last ~30 requests), green under 0.8 s, amber under 2 s, red above. Pressing it lists where the time goes and says in one line which of three places is slow:

| Reading | How it is measured | Where it comes from |
| --- | --- | --- |
| Round trip | median time from sending a request to its first byte | the browser's Performance API (no extra request) |
| Your connection | round trip minus the cloud's wait for the server | `Server-Timing: laptop;dur=…, tries;desc="…"` added by `middleware.ts` (`forwardRead`) to every read it forwards, over all tries |
| Cloud to laptop | the `/api/server-info` request's wait for the server minus the route's own handling time (`health.handledMs`) | the pill pairs the two from the poll the server badge already makes every minute |
| Laptop work | what is left of the cloud's wait after the link time | derived |
| Laptop database | a timed `select 1` (1.5 s limit, cached 5 s) | `/api/server-info` |
| App lag | event-loop delay of the app process (p99 over the last minute, idle baseline subtracted) | `perf_hooks.monitorEventLoopDelay` |
| Wi-Fi signal, link speed | `netsh wlan show interfaces`, numbers only (never the network name or addresses) | `netstats.mjs` in this supervisor, Windows only; left out on a cable, on Linux, or when Windows refuses (Windows 11 24H2+ may ask for Location permission before it answers) |
| CPU, free memory | `os.cpus()` average since the previous reading, `os.freemem()` | `netstats.mjs` |

Wi-Fi, CPU, database and app lag show for the laptop only; on the Oracle server only the latency parts show. The pill sends no request of its own, and the cloud (Vercel) itself reports nothing but the name. Thresholds are the `LIMITS` and severity constants at the top of `lib/system/connectionVerdict.ts`.

## What keeps it running

- **`install.mjs`** adds `MailFlow server.vbs` to the Windows Startup folder. The server starts with no window whenever you sign in, and starts again a minute after it ever stops. Only one copy ever runs (`server.lock`).
- **Tailscale** runs as a Windows service, and its Funnel setting survives restarts.
- **Keep Windows awake:** set Settings → System → Power → "When plugged in, sleep after: **Never**".

## Everyday commands

Run these from `C:\Users\abhis\mailflow-live\laptop-server`:

```bash
node start.mjs                 # start by hand (exits at once if already running)
node install.mjs               # start automatically at sign-in
node install.mjs --remove      # stop starting automatically
node copy-db.mjs <fromUrl> <toUrl>   # copy every table from one database to another (all or nothing)
```

**To ship a code change to the laptop:** push it on `master`, then run this in `C:\Users\abhis\mailflow-live`:

```bash
git checkout --detach master
```

Then create the file `mailflow-data\restart.request`. The server stops cleanly, app and database included. The Startup script starts it again within a minute, and on start it installs changed packages and rebuilds for the new commit by itself.

**To ship an app-only change without stopping the server (hot deploy):** a restart rebuilds the app with the site down (5 to 6.5 minutes). `hot-deploy.mjs` builds the new version next to the running one, at low priority, while the site keeps serving, then swaps only the app process: the supervisor, the database, the failover lease and the other server are not touched, and the site is unreachable only for the seconds the app needs to start (the Vercel door retries meanwhile).

```bash
cd C:\Users\abhis\mailflow-live
node laptop-server/hot-deploy.mjs plan  <commit>   # what would be refused; changes nothing
node laptop-server/hot-deploy.mjs build <commit>   # builds in ..\mailflow-hot-build (site not affected)
node laptop-server/hot-deploy.mjs swap  <commit>   # checks out the commit, swaps the build, restarts the app (seconds)
node laptop-server/hot-deploy.mjs all   <commit>   # build, then swap
node laptop-server/hot-deploy.mjs cleanup          # remove the old build (..\mailflow-next-prev) and the build folder
```

- It refuses (use `restart.request`) when the commit touches `prisma/`, `package.json`, `package-lock.json`, `scripts/patch-next-og.mjs` or any supervisor file in `laptop-server/` (except this script and this README), because a restart of the supervisor is what applies those; `--force` overrides. It also refuses unless this server is the active one.
- It builds with the supervisor's own environment (`app.env`, the database URL), so the build is the one a restart would make; the new `.next` replaces the old one by rename, and `built-commit.txt` is set to the commit, so the next supervisor start does not rebuild again.
- If the new app does not answer within 90 seconds the old build is put back and the old commit checked out again (the log says so: `logs\hot-deploy.log`, build output in `logs\hot-build.log`).
- The Oracle server is a standby, so it is updated the usual way (`deploy-server2.sh` / `restart.request`); nothing about the site depends on it during a hot deploy.
- The script works on the live checkout it sits in; `MAILFLOW_APP_DIR=<live checkout>` points it at that checkout when it is run from somewhere else (the very first run).
- Anything that changes the schema, the packages or the supervisor still goes by `restart.request`, last on the laptop (see "Two servers").

`neon-export.mjs` and `neon-import.mjs` are one-time tools from the move off the old Neon database. They are kept for reference and are not used day to day.

## If something goes wrong

- **Postgres exits with code `3221225781`:** the Microsoft Visual C++ runtime is missing. `start.mjs` copies it from `mailflow-data\runtime`. Installing "Microsoft Visual C++ Redistributable (x64)" from Microsoft also fixes it for good.
- **The site shows "MailFlow is offline for a moment"** (laptop active):
  1. Check the laptop is on and online.
  2. Run `tailscale funnel status`.
  3. Read `logs\server.log`.

  If it stays offline, MailFlow moves to the cloud by itself after 10 minutes.
- **"LAPTOP_PUBLIC_URL not set in app.env!"** in the log: the cloud can't forward to this laptop until it is set.
