/**
 * MailFlow laptop server: the laptop side of the server switch (lib/system/serverState.ts).
 *
 *   node start.mjs            start (Windows runs this at sign-in, see install.mjs)
 *
 * MailFlow runs on one server at a time: the cloud (Vercel + Supabase, normally) or this
 * laptop. The switch lives in the cloud database (SystemState); this script reads it every
 * 15 seconds and reports a heartbeat. Its role follows the switch:
 *
 *   Standby (MailFlow on the cloud) — only the database runs here. It pulls a full copy of the
 *     cloud database every night (03:00 IST) and on start-up if the last copy is over a day
 *     old, so the laptop always holds a recent backup. No app, no jobs. The one exception is
 *     "Send from the laptop" on a Recruiter Bulk Send: recruiter-runner.ts sends those sends'
 *     emails straight on the cloud database (saves Vercel CPU; no switch, no copy).
 *   Active (MailFlow on the laptop) — runs the app on 127.0.0.1:3100 (published through
 *     Tailscale Funnel; Vercel forwards the public address to it, middleware.ts) and every
 *     scheduled job. Pushes a full copy to the cloud every 30 minutes, so the cloud is at most
 *     30 minutes behind if the laptop disappears. If the public address stays unreachable for
 *     10 minutes, it hands MailFlow back to the cloud by itself.
 *   Handover — when someone switches on Settings → Server, everyone sees "switching servers";
 *     after a 30-second grace (so requests already on their way finish), this script copies
 *     the active database to the other one (laptop-server/copy-db.mjs: one transaction, row
 *     counts checked), then flips the switch. Before any copy *into* the laptop, the laptop's
 *     own data is backed up first (backups\pre-pull-*), so nothing here is ever lost.
 *
 * Without MAILFLOW_DATA\supabase.env there is no switch and the laptop is simply always active
 * ("standalone": README.md, "Standalone mode").
 * Postgres runs from ./node_modules (no installer), listens on 127.0.0.1 only, and is backed up
 * every night (7 days kept). If the app stops unexpectedly while active, it is restarted.
 *
 * The same script runs on Linux (an Oracle Cloud server, see install-linux.sh and README.md,
 * "Moving to a Linux server"): platform differences live in platform.mjs, and systemd starts it
 * again after restart.request. MAILFLOW_PASSIVE=1 (app.env) brings up only the database and the
 * build, for filling a new server before it goes live; PG_TIMEZONE pins the database time zone.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import exitHook from 'async-exit-hook';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { writeBackup } from './backup.mjs';
import { copyDatabase } from './copy-db.mjs';
import { NOW, stateUpdate } from './switch-sql.mjs';
import { createPair, pairConfig, pairPostgresFlags } from './pair.mjs';
import { createFailover } from './failover.mjs';
import { failoverConfig } from './failover-logic.mjs';
import { killTree, listenerPids, npmCliPath, pgBinDir, pgCtlName, tailscalePath } from './platform.mjs';
import { startNetstats } from './netstats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const DATA = process.env.MAILFLOW_DATA || path.join(os.homedir(), 'mailflow-data');
const PG_DIR = path.join(DATA, 'pg');
const LOG_DIR = path.join(DATA, 'logs');
const BACKUP_DIR = path.join(DATA, 'backups');
const STATE_FILE = path.join(DATA, 'state.json');
const LOCK_FILE = path.join(DATA, 'server.lock');
// Fixed in normal use; MAILFLOW_PG_PORT / MAILFLOW_APP_PORT let a test run a second copy beside the first.
const PG_PORT = Number(process.env.MAILFLOW_PG_PORT) || 5433;
const APP_PORT = Number(process.env.MAILFLOW_APP_PORT) || 3100;
const APP_LOCAL = `http://127.0.0.1:${APP_PORT}`;

for (const dir of [DATA, LOG_DIR, BACKUP_DIR]) fs.mkdirSync(dir, { recursive: true });

// ---------- logging ----------
const LOG_FILE = path.join(LOG_DIR, 'server.log');
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.stack || p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  console.log(line);
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 10 * 1024 * 1024) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
}

// ---------- single instance ----------
function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
if (fs.existsSync(LOCK_FILE)) {
  const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8'));
  if (pid && pid !== process.pid && isAlive(pid)) {
    log(`Already running (pid ${pid}); exiting.`);
    process.exit(0);
  }
}
fs.writeFileSync(LOCK_FILE, String(process.pid));

// ---------- settings ----------
function readEnvFile(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = raw.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    env[m[1]] = v;
  }
  return env;
}

const DB_FILE = path.join(DATA, 'db.json');
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify({ user: 'mailflow', password: randomBytes(24).toString('hex'), database: 'mailflow' }, null, 2));
const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const DATABASE_URL = `postgresql://${db.user}:${db.password}@127.0.0.1:${PG_PORT}/${db.database}?connection_limit=10`;

const appEnvFile = path.join(DATA, 'app.env');
if (!fs.existsSync(appEnvFile)) {
  log(`Missing ${appEnvFile}. Copy the app settings there first (see README.md).`);
  process.exit(1);
}
const APP_ENV = {
  ...process.env,
  ...readEnvFile(appEnvFile),
  DATABASE_URL,
  DIRECT_URL: DATABASE_URL,
  INTERNAL_APP_URL: APP_LOCAL,
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  // The app knows it is the laptop's copy: as the active server it sends every Recruiter Bulk
  // Send, including those marked "Send from the laptop" (lib/recruiterSend/worker.ts).
  MAILFLOW_SERVER: 'laptop',
};
delete APP_ENV.REDIS_URL; // no Redis here: the database-backed send worker is used
delete APP_ENV.LAPTOP_UPSTREAM; // this IS the upstream

// The cloud database (Supabase): where the switch lives, and the other end of every copy.
// SUPABASE_DIRECT_URL (session pooler) is used here; the app reads the switch through the
// transaction pooler (CONTROL_DATABASE_URL, see lib/system/serverState.ts).
const SUPABASE = readEnvFile(path.join(DATA, 'supabase.env'));
const CLOUD_URL = SUPABASE.SUPABASE_DIRECT_URL || '';
const LOCAL_URL = DATABASE_URL.replace(/\?.*$/, '');
const LAPTOP_PUBLIC_URL = (APP_ENV.LAPTOP_PUBLIC_URL || '').replace(/\/+$/, '');
if (SUPABASE.SUPABASE_DATABASE_URL) APP_ENV.CONTROL_DATABASE_URL = SUPABASE.SUPABASE_DATABASE_URL;
// No cloud database file: the laptop is the only server ("standalone"; lib/system/serverState.ts).
// To pause Supabase, rename supabase.env to supabase.env.paused; to bring it back, rename it back
// (README.md, "Standalone mode").
if (!CLOUD_URL) APP_ENV.MAILFLOW_STANDALONE = '1';
// Archived files (signed PDFs, signing attachments) live here once the cloud copy is removed.
const FILES_DIR = path.join(DATA, 'files');
fs.mkdirSync(FILES_DIR, { recursive: true });
APP_ENV.ARCHIVE_DIR = FILES_DIR;

// What this machine is doing (Wi-Fi signal and speed, CPU, free memory), sampled every ~45 s into one small file that
// /api/server-info reads for the connection pill in the top bar (netstats.mjs). The app works without it.
const NETSTATS_FILE = path.join(DATA, 'netstats.json');
APP_ENV.MAILFLOW_NETSTATS_FILE = NETSTATS_FILE;
startNetstats({ file: NETSTATS_FILE, log });

// Pairing with the other server (docs/failover-sync-spec.md): change-only sync through one outbound
// SSH tunnel. Off unless PAIR_ROLE is set in app.env; the databases still listen on 127.0.0.1 only.
const PAIR_CFG = pairConfig(APP_ENV);
const PAIR = PAIR_CFG && !PAIR_CFG.error
  ? createPair({ cfg: PAIR_CFG, log, localUrl: LOCAL_URL, dbName: db.database, pgPort: PG_PORT, slackDm })
  : null;
if (PAIR_CFG?.error) log(`Pairing not started: ${PAIR_CFG.error}.`);
// Automatic take-over between the two servers (failover.mjs; PAIR_FAILOVER=1 in app.env on both). Created at start-up below.
const FAILOVER_ON = Boolean(PAIR && PAIR_CFG.failover);
let FAILOVER = null;

// ---------- helpers ----------
const node = process.execPath;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runStep(label, args) {
  log(`${label}…`);
  const r = spawnSync(node, args, { cwd: APP_DIR, env: APP_ENV, stdio: 'pipe', encoding: 'utf8', windowsHide: true });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (r.status !== 0) {
    log(`${label} failed (exit ${r.status}):\n${out.slice(-4000)}`);
    return false;
  }
  log(`${label} done.`);
  return true;
}

// ---------- database ----------
// Postgres for Windows needs the Microsoft Visual C++ runtime. If Windows doesn't have it
// installed, copies kept in MAILFLOW_DATA\runtime are placed next to the Postgres programs
// (Microsoft's "app-local" deployment); reinstalling packages removes them, so check every start.
const PG_BIN = pgBinDir(HERE); // windows-x64 on the laptop, linux-arm64 / linux-x64 on a Linux server
const VC_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'];
function ensureVcRuntime() {
  if (process.platform !== 'win32') return; // Windows only
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  for (const dll of VC_DLLS) {
    if (fs.existsSync(path.join(system32, dll)) || fs.existsSync(path.join(PG_BIN, dll))) continue;
    const local = path.join(DATA, 'runtime', dll);
    if (fs.existsSync(local)) fs.copyFileSync(local, path.join(PG_BIN, dll));
  }
}

const PG_TIMEZONE = /^[A-Za-z0-9_\/+-]+$/.test(APP_ENV.PG_TIMEZONE || '') ? APP_ENV.PG_TIMEZONE : '';
let pgServer;
async function startDatabase() {
  ensureVcRuntime();
  pgServer = new EmbeddedPostgres({
    databaseDir: PG_DIR,
    port: PG_PORT,
    user: db.user,
    password: db.password,
    authMethod: 'scram-sha-256',
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--no-locale'],
    // PG_TIMEZONE (app.env) pins the database's time zone. The Linux server sets UTC, which is what
    // Prisma stores and what the cloud database always used; unset, Postgres follows the machine.
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1', ...(PG_TIMEZONE ? ['-c', `timezone=${PG_TIMEZONE}`, '-c', `log_timezone=${PG_TIMEZONE}`] : []), ...(PAIR_CFG ? pairPostgresFlags() : [])],
    onLog: () => {},
    onError: (e) => log('[postgres]', String(e).trim()),
  });
  if (!fs.existsSync(path.join(PG_DIR, 'PG_VERSION'))) {
    log('Creating the database for the first time…');
    await pgServer.initialise();
  }
  try {
    await pgServer.start();
  } catch (err) {
    // A database left running by an earlier copy of this script (e.g. after a crash): stop it and retry.
    log('Database did not start, stopping any leftover copy and retrying:', String(err?.message ?? err));
    const pgCtl = path.join(PG_BIN, pgCtlName());
    spawnSync(pgCtl, ['stop', '-D', PG_DIR, '-m', 'fast'], { stdio: 'ignore', windowsHide: true });
    await sleep(2000);
    await pgServer.start();
  }
  const client = pgServer.getPgClient('postgres', '127.0.0.1');
  await client.connect();
  const exists = await client.query('select 1 from pg_database where datname = $1', [db.database]);
  await client.end();
  if (!exists.rowCount) await pgServer.createDatabase(db.database);
  log(`Database running on 127.0.0.1:${PG_PORT}.`);
}

// ---------- app ----------
const NEXT_BIN = path.join(APP_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
const PRISMA_BIN = path.join(APP_DIR, 'node_modules', 'prisma', 'build', 'index.js');
let app;
let stopping = false;

// An app left running by an earlier copy of this script (killed without a clean stop) still
// holds the port, so the new one could never start. Stop whatever is listening there first.
function freeAppPort() {
  for (const pid of listenerPids(APP_PORT)) {
    if (pid === process.pid) continue;
    log(`Stopping a leftover app (pid ${pid}) on port ${APP_PORT}.`);
    killTree(pid);
  }
}

let wantApp = false;
function startApp() {
  wantApp = true;
  if (app) return;
  freeAppPort();
  log(`Starting the app on ${APP_LOCAL}…`);
  const out = fs.openSync(path.join(LOG_DIR, 'app.log'), 'a');
  // A heap cap (default 3 GB; the app idles near 400 MB): a runaway request makes the app restart (the loop below does it
  // within 5 s) instead of eating the machine's memory. MAILFLOW_HEAP_MB in app.env changes it.
  const heapMb = Math.max(1024, Number(APP_ENV.MAILFLOW_HEAP_MB) || 3072);
  const child = spawn(node, [`--max-old-space-size=${heapMb}`, NEXT_BIN, 'start', '-p', String(APP_PORT), '-H', '127.0.0.1'], { cwd: APP_DIR, env: APP_ENV, stdio: ['ignore', out, out], windowsHide: true });
  app = child;
  child.on('exit', (code) => {
    if (app === child) app = null;
    if (stopping || !wantApp) return;
    log(`App stopped (exit ${code}); restarting in 5 s.`);
    setTimeout(() => wantApp && startApp(), 5000);
  });
}

async function stopApp() {
  wantApp = false;
  const child = app;
  if (!child) return;
  log('Stopping the app.');
  child.kill();
  for (let i = 0; i < 20 && app === child; i++) await sleep(250);
  freeAppPort();
}

// ---------- laptop recruiter sender (standby) ----------
// "Send from the laptop" on a Recruiter Bulk Send (RecruiterBlast.runOn = 'laptop'): while this
// laptop is on STANDBY, recruiter-runner.ts sends those sends' emails straight on the CLOUD
// database with the app's own sender, so they cost no Vercel CPU. Not a server switch: nothing
// is copied and nobody sees "switching servers". While active, the app sends everything itself.
// Its own log: logs\recruiter-runner.log.
const TSX_LOADER = path.join(APP_DIR, 'node_modules', 'tsx');
// Prisma (the app's code) talks to the cloud through the transaction pooler, like CONTROL_DATABASE_URL.
const CLOUD_PRISMA_URL = SUPABASE.SUPABASE_DATABASE_URL || CLOUD_URL;
let runner = null;
let wantRunner = false;
let runnerMissingLogged = false;

/**
 * The sender's database link. The transaction pooler (port 6543) with ONE connection made every
 * query cost ~175 ms and queued them all (planning one round took 10 s; a 2,900-recruiter send
 * ran ~11 emails a minute however short the pause). The direct link takes ~35 ms a query, and 5
 * connections let a round's claims and checks run side by side.
 */
function runnerDbUrl() {
  if (!CLOUD_URL) return CLOUD_PRISMA_URL;
  try {
    const u = new URL(CLOUD_URL);
    u.searchParams.delete('pgbouncer');
    u.searchParams.set('connection_limit', '5');
    return u.toString();
  } catch {
    return CLOUD_PRISMA_URL;
  }
}

function runnerEnv() {
  const env = { ...APP_ENV, DATABASE_URL: runnerDbUrl(), DIRECT_URL: CLOUD_URL || CLOUD_PRISMA_URL };
  // Never the laptop's own database, never a hand-over to the local app, and not the active
  // server's "send everything" mode: the runner sends laptop sends only.
  delete env.CONTROL_DATABASE_URL;
  delete env.INTERNAL_APP_URL;
  delete env.MAILFLOW_SERVER;
  // A video attached to a send is read from Supabase Storage.
  for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY']) if (!env[k] && SUPABASE[k]) env[k] = SUPABASE[k];
  return env;
}

function startRecruiterRunner() {
  if (!CLOUD_PRISMA_URL || stopping) return;
  wantRunner = true;
  if (runner) return;
  if (!fs.existsSync(TSX_LOADER)) {
    if (!runnerMissingLogged) log(`Laptop recruiter sender not started: ${TSX_LOADER} is missing (run "npm install --include=dev" in ${APP_DIR}).`);
    runnerMissingLogged = true;
    return;
  }
  log('Starting the laptop recruiter sender (Recruiter Bulk Sends marked "Send from the laptop").');
  const out = fs.openSync(path.join(LOG_DIR, 'recruiter-runner.log'), 'a');
  const child = spawn(node, ['--import', 'tsx', path.join('laptop-server', 'recruiter-runner.ts')], { cwd: APP_DIR, env: runnerEnv(), stdio: ['pipe', out, out], windowsHide: true });
  runner = child;
  child.stdin.on('error', () => {});
  child.on('exit', (code) => {
    if (runner === child) runner = null;
    if (stopping || !wantRunner) return;
    log(`Laptop recruiter sender stopped (exit ${code}); restarting in 30 s.`);
    setTimeout(() => { if (wantRunner && role === 'standby' && !handingOver) startRecruiterRunner(); }, 30_000);
  });
}

/** Asks the runner to finish the message it is on and exit; forced after maxMs. */
async function stopRecruiterRunner(maxMs = 90_000) {
  wantRunner = false;
  const child = runner;
  if (!child) return;
  log('Stopping the laptop recruiter sender…');
  try { child.stdin.write('stop\n'); } catch {}
  for (let t = 0; t < maxMs && runner === child; t += 500) await sleep(500);
  if (runner === child) {
    log('The laptop recruiter sender did not stop in time; ending it.');
    killTree(child.pid);
    runner = null;
  }
}

// ---------- laptop mailbox readers (standby) ----------
// While this laptop is on STANDBY, scan-runner.ts reads every connected mailbox on the CLOUD database every 10 minutes (inbox sync,
// replies to MailFlow sends, bounce notices) with the app's own code, so the cloud's timer finds every mailbox current and does almost
// nothing (no Vercel CPU, one tiny query). When the laptop is off the mailboxes go stale and the cloud reads them itself. While
// active, the app runs these jobs (JOBS below). Its own log: logs\scan-runner.log.
let scanRunner = null;
let wantScanRunner = false;

function startScanRunner() {
  if (!CLOUD_PRISMA_URL || stopping) return;
  wantScanRunner = true;
  if (scanRunner) return;
  if (!fs.existsSync(TSX_LOADER)) return; // already reported for the recruiter sender
  log('Starting the laptop mailbox readers (inbox sync, reply scan, bounce scan).');
  const out = fs.openSync(path.join(LOG_DIR, 'scan-runner.log'), 'a');
  const child = spawn(node, ['--import', 'tsx', path.join('laptop-server', 'scan-runner.ts')], { cwd: APP_DIR, env: runnerEnv(), stdio: ['pipe', out, out], windowsHide: true });
  scanRunner = child;
  child.stdin.on('error', () => {});
  child.on('exit', (code) => {
    if (scanRunner === child) scanRunner = null;
    if (stopping || !wantScanRunner) return;
    log(`Laptop mailbox readers stopped (exit ${code}); restarting in 30 s.`);
    setTimeout(() => { if (wantScanRunner && role === 'standby' && !handingOver) startScanRunner(); }, 30_000);
  });
}

/** Asks the readers to finish the step they are on and exit; forced after maxMs. */
async function stopScanRunner(maxMs = 90_000) {
  wantScanRunner = false;
  const child = scanRunner;
  if (!child) return;
  log('Stopping the laptop mailbox readers…');
  try { child.stdin.write('stop\n'); } catch {}
  for (let t = 0; t < maxMs && scanRunner === child; t += 500) await sleep(500);
  if (scanRunner === child) {
    log('The laptop mailbox readers did not stop in time; ending them.');
    killTree(child.pid);
    scanRunner = null;
  }
}

async function waitForApp() {
  for (let i = 0; i < 120; i++) {
    const ok = await fetch(`${APP_LOCAL}/api/ping`).then((r) => r.ok).catch(() => false);
    if (ok) return true;
    await sleep(1000);
  }
  return false;
}

// ---------- background jobs ----------
// Same jobs as vercel.json + .github/workflows; times are UTC.
const JOBS = [
  { name: 'send-queue', path: '/api/cron/send-queue?reason=laptop', everyMin: 1 },
  { name: 'recruiter-send', path: '/api/cron/recruiter-send?reason=laptop', everyMin: 1 },
  { name: 'gmail-sync', path: '/api/cron/gmail-sync', everyMin: 15 },
  { name: 'bounce-scan', path: '/api/cron/bounce-scan', everyMin: 15 },
  { name: 'reply-scan', path: '/api/cron/reply-scan', everyMin: 10 },
  { name: 'follow-ups', path: '/api/cron/follow-ups', everyMin: 15 },
  { name: 'sheets-sync', path: '/api/cron/sheets-sync', everyMin: 15 },
  { name: 'scheduled-send', path: '/api/cron/scheduled-send', dailyAt: [0, 0] },
  { name: 'scheduled-replies', path: '/api/cron/scheduled-replies', dailyAt: [0, 0] },
  // The 8 PM IST daily report (Mon–Fri; the route skips weekends and anything already sent).
  { name: 'daily-digest', path: '/api/cron/daily-digest', dailyAt: [14, 35] },
  { name: 'sla-check', path: '/api/cron/sla-check', dailyAt: [8, 0] },
  { name: 'signing-reminders', path: '/api/cron/signing-reminders', dailyAt: [9, 0] },
  { name: 'weekly-report', path: '/api/cron/weekly-report', dailyAt: [3, 30], weekday: 1 },
  // Old notifications / audit entries / sessions out, free-plan size warning (2 AM IST).
  { name: 'housekeeping', path: '/api/cron/housekeeping', dailyAt: [20, 30] },
];
// A daily job missed while the laptop was off still runs when it is back, unless it is
// more than this late (a digest arriving in the evening helps nobody).
const DAILY_CATCH_UP_MS = 12 * 3600_000;

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { lastRun: {} }; }
}
function writeState(state) {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); } catch {}
}

/** The most recent time this daily/weekly job was due, at or before `now`. */
function lastDue(job, now) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), job.dailyAt[0], job.dailyAt[1]));
  while (d > now || (job.weekday !== undefined && d.getUTCDay() !== job.weekday)) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

function isDue(job, last, now) {
  if (job.everyMin) return !last || now - last >= job.everyMin * 60_000 - 5_000;
  const due = lastDue(job, new Date(now));
  if (last && last >= due.getTime()) return false;
  return now - due.getTime() <= DAILY_CATCH_UP_MS;
}

const running = new Set();
async function runJob(job) {
  running.add(job.name);
  const started = Date.now();
  try {
    const res = await fetch(`${APP_LOCAL}${job.path}`, {
      headers: { Authorization: `Bearer ${APP_ENV.CRON_SECRET}` },
      signal: AbortSignal.timeout(15 * 60_000),
    });
    const body = (await res.text()).slice(0, 300).replace(/\s+/g, ' ');
    if (!res.ok || !['send-queue', 'recruiter-send'].includes(job.name) || /"sent":[1-9]/.test(body)) log(`[job] ${job.name} ${res.status} in ${Date.now() - started} ms ${body}`);
  } catch (err) {
    log(`[job] ${job.name} failed:`, String(err?.message ?? err));
  } finally {
    running.delete(job.name);
  }
}

// Backstop for the cloud while this laptop is on standby: every 2 minutes, look in the cloud
// database for a Recruiter Bulk Send that stopped moving (a dropped hand-over between sender
// runs) and only then ask the cloud to restart it. Checking the database directly means no
// Vercel call at all while nothing is stuck (Vercel Hobby CPU limits).
const CLOUD_APP = (APP_ENV.CLOUD_APP_URL || 'https://mailflowbymasai.vercel.app').replace(/\/+$/, '');
let lastCloudWatch = 0;
async function stuckCloudSends() {
  if (!control) return 1; // can't look: ask the cloud, as before
  // Times are stored in UTC without a time zone, so compare in SQL. Stuck = nothing sent or
  // claimed for longer than the send's pause plus 75 s (the cloud's own rule).
  const res = await control.query(`
    SELECT count(*)::int AS n FROM (
      SELECT b.id
      FROM "RecruiterBlast" b LEFT JOIN "RecruiterBlastGroup" g ON g."blastId" = b.id AND g."sentAt" IS NOT NULL
      WHERE b.status = 'SENDING' AND b."runOn" <> 'laptop'
      GROUP BY b.id, b."gapSeconds", b."startedAt"
      HAVING EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - COALESCE(MAX(g."sentAt"), b."startedAt", 'epoch'::timestamp))) > b."gapSeconds" + 75
    ) s`);
  return res.rows[0]?.n ?? 0;
}
async function tickCloudWatchdog() {
  if (FAILOVER_ON || role !== 'standby' || !APP_ENV.CRON_SECRET || Date.now() - lastCloudWatch < 115_000) return; // (no cloud in the two-server mode)
  lastCloudWatch = Date.now();
  try {
    if ((await stuckCloudSends()) === 0) return;
    const res = await fetch(`${CLOUD_APP}/api/cron/recruiter-watchdog`, { headers: { Authorization: `Bearer ${APP_ENV.CRON_SECRET}` }, signal: AbortSignal.timeout(20_000) });
    const body = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
    if (!res.ok || /"restarted":[1-9]/.test(body)) log(`[watchdog] cloud recruiter sends: ${res.status} ${body}`);
  } catch (err) {
    log('[watchdog] cloud check failed:', String(err?.message ?? err));
  }
}

function tickJobs() {
  tickCloudWatchdog();
  if (role !== 'active' || handingOver) return; // only the active server runs jobs
  if (FAILOVER && !FAILOVER.leaseValid()) return; // ... and with automatic take-over only while it holds the lease
  const state = readState();
  const now = Date.now();
  for (const job of JOBS) {
    if (running.has(job.name)) continue;
    if (!isDue(job, state.lastRun[job.name], now)) continue;
    state.lastRun[job.name] = now;
    runJob(job);
  }
  writeState(state);
}

// ---------- nightly backup ----------
// Every table as gzipped CSV (restore.mjs reads these back). Runs at 21:30 UTC (03:00 IST),
// or as soon as the laptop is on if the last one is more than a day old.
async function backup() {
  const name = new Date().toISOString().slice(0, 10);
  await backupTo(name);
  const all = fs.readdirSync(BACKUP_DIR).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
  for (const old of all.slice(0, -7)) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
  copyOffLaptop(name);
  const state = readState();
  state.lastBackup = Date.now();
  writeState(state);
}

/**
 * A second copy of each nightly backup, and of the files folder, somewhere that is not only this
 * disk: BACKUP_COPY_DIR in app.env (a OneDrive folder, for example). Written under a temporary
 * name and renamed, so a sync never picks up half a backup. The last 3 nights are kept there.
 * A failure is logged and never stops the backup itself.
 */
function copyOffLaptop(name) {
  const root = (APP_ENV.BACKUP_COPY_DIR || '').trim();
  if (!root) return;
  try {
    fs.mkdirSync(root, { recursive: true });
    const dest = path.join(root, name);
    fs.rmSync(`${dest}.partial`, { recursive: true, force: true });
    fs.cpSync(path.join(BACKUP_DIR, name), `${dest}.partial`, { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(`${dest}.partial`, dest);
    // Files (signing attachments the laptop holds): copied when new, never overwritten or removed.
    fs.cpSync(FILES_DIR, path.join(root, 'files'), { recursive: true, force: false, errorOnExist: false });
    const dated = fs.readdirSync(root).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
    for (const old of dated.slice(0, -3)) fs.rmSync(path.join(root, old), { recursive: true, force: true });
    log(`Backup copied to ${root}.`);
  } catch (err) {
    log('Copying the backup off this laptop failed:', String(err?.message ?? err));
  }
}

/** Before anything is copied into the laptop database, keep what is there (last 5 kept). */
async function backupBeforePull() {
  await backupTo(`pre-pull-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const all = fs.readdirSync(BACKUP_DIR).filter((n) => n.startsWith('pre-pull-')).sort();
  for (const old of all.slice(0, -5)) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
}

async function backupTo(name) {
  const dir = path.join(BACKUP_DIR, name);
  // One snapshot of the whole database, with row counts (backup.mjs); restore-backup.mjs loads it back.
  const r = await writeBackup(DATABASE_URL.replace(/\?.*$/, ''), dir);
  log(`Backup written to ${dir} (${r.tables} tables, ${r.rows} rows).`);
}

let backingUp = false;
function tickBackup() {
  if (backingUp) return;
  const state = readState();
  const now = new Date();
  const dueToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 21, 30));
  const lastDueAt = dueToday <= now ? dueToday : new Date(dueToday.getTime() - 86_400_000);
  if (state.lastBackup && state.lastBackup >= lastDueAt.getTime()) return;
  backingUp = true;
  backup().catch((e) => log('Backup failed:', e)).finally(() => { backingUp = false; });
}

// ---------- public address watchdog ----------
// Every minute, load /api/ping through the public address (Vercel → Tailscale Funnel → here),
// the same way the team reaches the app. Testing the Funnel address directly from this laptop
// proves nothing: Tailscale short-cuts it locally. When the route has been down for 3 minutes,
// the Funnel setting for the app is switched off and on again (at most every 10 minutes).
// Only the app's own port (443 → 3100) is touched; other Funnel entries are left alone.
const PUBLIC_URL = (APP_ENV.NEXTAUTH_URL || '').replace(/\/+$/, '');
const TAILSCALE = tailscalePath();
let publicUp = null;
let publicFails = 0;
let publicDownSince = 0;
let lastRepair = 0;
const HAND_BACK_AFTER_MS = 10 * 60_000;

// While the address answers it is only checked every 5 minutes (each check is a Vercel request
// and a function call: a check a minute was ~43,000 a month). After a failure it goes back to
// every minute, so the 3-failure repair and the 10-minute hand-back still work as described above.
const PUBLIC_CHECK_WHEN_UP_MS = 5 * 60_000;
let lastPublicCheck = 0;

async function checkPublicRoute() {
  if (!PUBLIC_URL.startsWith('https://')) return;
  if (role !== 'active' || handingOver) {
    publicUp = null;
    publicFails = 0;
    publicDownSince = 0;
    return; // on standby the public address is served by the cloud: nothing to watch
  }
  if (publicUp === true && Date.now() - lastPublicCheck < PUBLIC_CHECK_WHEN_UP_MS - 5_000) return;
  lastPublicCheck = Date.now();
  let ok = false;
  let detail = '';
  try {
    const res = await fetch(`${PUBLIC_URL}/api/ping?watchdog=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    ok = res.ok;
    detail = res.headers.get('x-vercel-error') || String(res.status);
  } catch (err) {
    detail = String(err?.cause?.code || err?.message || err);
  }
  if (ok !== publicUp) log(ok ? 'Public address is reachable.' : `Public address is NOT reachable (${detail}).`);
  publicUp = ok;
  publicFails = ok ? 0 : publicFails + 1;
  publicDownSince = ok ? 0 : publicDownSince || Date.now();
  // Unreachable for 10 minutes: the team can't use MailFlow, so hand it back to the cloud
  // (a normal handover with a full copy — nothing is lost).
  if (publicDownSince && Date.now() - publicDownSince >= HAND_BACK_AFTER_MS && CLOUD_URL) {
    await requestSwitchToCloud('the laptop server (its public address was unreachable for 10 minutes)');
    return;
  }
  if (publicFails < 3 || Date.now() - lastRepair < 10 * 60_000 || !fs.existsSync(TAILSCALE)) return;
  lastRepair = Date.now();
  log('Switching the Tailscale Funnel for the app off and on again…');
  const ts = (args) => {
    const r = spawnSync(TAILSCALE, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    return `${r.status} ${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split(/\r?\n/).slice(-2).join(' | ')}`;
  };
  log('  off:', ts(['funnel', '--yes', '--https=443', 'off']));
  log('  on: ', ts(['funnel', '--yes', '--bg', '--https=443', `http://127.0.0.1:${APP_PORT}`]));
}

// ---------- server switch ----------
// role: 'active' (MailFlow runs here) | 'standby' (MailFlow runs on the cloud) | null (not known yet)
let role = null;
let handingOver = false;
let controlDownLogged = false;
const GRACE_MS = 30_000; // requests already on their way finish before a copy starts
const PUSH_EVERY_MS = 30 * 60_000;
const control = CLOUD_URL ? new pg.Pool({ connectionString: CLOUD_URL, ssl: { rejectUnauthorized: false }, max: 2 }) : null;
control?.on('error', () => {}); // a dropped idle connection is reopened on the next query

const fmtIst = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

/** Heartbeat + read the switch in one round trip. updatedAt is left alone: it marks real changes. */
async function heartbeat() {
  const { rows } = await control.query(
    `INSERT INTO "SystemState" (id, "updatedAt", "lastLaptopSeenAt", "laptopUrl") VALUES ('main', now(), now(), $1)
     ON CONFLICT (id) DO UPDATE SET "lastLaptopSeenAt" = now(), "laptopUrl" = COALESCE($1, "SystemState"."laptopUrl")
     RETURNING *`,
    [LAPTOP_PUBLIC_URL || null],
  );
  return rows[0];
}

// SystemState's times are stored without a time zone, in UTC (Prisma's convention). Times are
// therefore always written by the database (NOW → now()) and read back as UTC: passing a JS
// Date would store this laptop's local (IST) wall-clock time instead.
// (NOW and the statement itself: switch-sql.mjs, which has a test.)
pg.types.setTypeParser(1114, (v) => new Date(v.replace(' ', 'T') + 'Z'));

async function setState(where, fields) {
  const { text, params } = stateUpdate(where, fields);
  const res = await control.query(text, params);
  return res.rowCount > 0;
}

/**
 * Standalone (no cloud database): the switch row lives in this laptop's own database, so the
 * Server page, the "Send from the laptop" checks and the other readers of it keep working
 * unchanged. Times are written by the database in UTC, as everywhere else in SystemState.
 */
let localControl = null;
async function standaloneHeartbeat() {
  if (!localControl) {
    localControl = new pg.Pool({ connectionString: LOCAL_URL, max: 1 });
    localControl.on('error', () => {}); // a dropped idle connection is reopened on the next query
  }
  await localControl.query(
    `INSERT INTO "SystemState" (id, "updatedAt", "activeServer", "lastLaptopSeenAt", "laptopUrl")
     VALUES ('main', now() AT TIME ZONE 'UTC', 'laptop', now() AT TIME ZONE 'UTC', $1)
     ON CONFLICT (id) DO UPDATE SET "activeServer" = 'laptop', "switchTo" = NULL, "switchStartedAt" = NULL,
       "lastLaptopSeenAt" = now() AT TIME ZONE 'UTC', "laptopUrl" = COALESCE($1, "SystemState"."laptopUrl")`,
    [LAPTOP_PUBLIC_URL || null],
  );
}

async function requestSwitchToCloud(by) {
  const ok = await setState(`"activeServer" = 'laptop' AND "switchTo" IS NULL`, { switchTo: 'cloud', switchStartedAt: NOW, switchRequestedBy: by, note: null }).catch(() => false);
  if (ok) log(`Asked to move MailFlow to the cloud (${by}).`);
}

// ---------- standby file server ----------
// On standby the app isn't running, but the cloud still fetches archived files from this
// laptop (lib/storage/files.ts → /api/archive/…). This small server answers on the app's port
// until the app starts again; same signed, 5-minute links as app/api/archive.
let standbyServer = null;
const ARCHIVE_TYPES = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

function archiveSig(rel, exp) {
  return createHmac('sha256', APP_ENV.CRON_SECRET ?? '').update(`${rel}\n${exp}`).digest('hex').slice(0, 32);
}

function startStandbyServer() {
  if (standbyServer) return;
  freeAppPort();
  standbyServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/api/ping') {
      // With automatic take-over this says who this server is, what it is doing (standby / claiming / switching) and its epoch.
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(FAILOVER ? FAILOVER.pingInfo() : { ok: true, standby: true }));
    }
    const m = url.pathname.match(/^\/api\/archive\/(.+)$/);
    if (!m) {
      // Not serving MailFlow: the front door reads this header and treats the server as not answering.
      res.writeHead(503, { 'x-mailflow-standby': '1', 'cache-control': 'no-store' });
      return res.end();
    }
    const rel = m[1].split('/').map(decodeURIComponent).join('/');
    const exp = Number(url.searchParams.get('exp'));
    const sig = url.searchParams.get('sig') ?? '';
    const expected = archiveSig(rel, exp);
    const full = path.resolve(FILES_DIR, rel);
    const ok = Number.isFinite(exp) && exp > Date.now() && sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) && full.startsWith(path.resolve(FILES_DIR) + path.sep);
    if (!ok) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(full, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'content-type': ARCHIVE_TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'private, no-store' });
      res.end(data);
    });
  });
  standbyServer.on('error', (e) => log('Standby file server:', String(e?.message ?? e)));
  standbyServer.listen(APP_PORT, '127.0.0.1');
}

async function stopStandbyServer() {
  if (!standbyServer) return;
  const s = standbyServer;
  standbyServer = null;
  await new Promise((resolve) => s.close(() => resolve()));
}

// ---------- archiving finished files ----------
// Once a signing request is final, its files move from Supabase Storage to this laptop
// (FILES_DIR): download, write, read back and compare, point the database at the archive copy,
// then delete the cloud copy — keeping Supabase within its free 1 GB.
const STORAGE_URL = (SUPABASE.SUPABASE_URL || '').replace(/\/+$/, '');
const STORAGE_KEY = SUPABASE.SUPABASE_SERVICE_KEY || '';
const BUCKET = 'mailflow-files';
const storageHeaders = { Authorization: `Bearer ${STORAGE_KEY}`, apikey: STORAGE_KEY };
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

async function archiveRef(ref) {
  const rel = ref.slice('storage:'.length);
  const res = await fetch(`${STORAGE_URL}/storage/v1/object/${BUCKET}/${encodePath(rel)}`, { headers: storageHeaders });
  if (!res.ok) throw new Error(`download ${rel}: ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const dest = path.resolve(FILES_DIR, rel);
  if (!dest.startsWith(path.resolve(FILES_DIR) + path.sep)) throw new Error(`unsafe path ${rel}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(`${dest}.partial`, data);
  fs.renameSync(`${dest}.partial`, dest);
  const check = fs.readFileSync(dest);
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  if (check.length !== data.length || sha(check) !== sha(data)) throw new Error(`verify ${rel} failed`);
  return { rel, archived: `archive:${rel}` };
}

async function deleteFromStorage(rel) {
  await fetch(`${STORAGE_URL}/storage/v1/object/${BUCKET}`, {
    method: 'DELETE',
    headers: { ...storageHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes: [rel] }),
  }).catch(() => undefined);
}

let archiving = false;
let lastArchive = 0;
async function tickArchive() {
  if (!control || !STORAGE_URL || !STORAGE_KEY || archiving || Date.now() - lastArchive < 6 * 3600_000) return;
  archiving = true;
  lastArchive = Date.now();
  let moved = 0;
  try {
    const { rows: requests } = await control.query(
      `SELECT id, "signedPdfData" AS pdf, attachments FROM "SigningRequest"
       WHERE status IN ('SIGNED', 'VOIDED', 'EXPIRED') AND ("signedPdfData" LIKE 'storage:%' OR attachments::text LIKE '%"storage:%') LIMIT 200`,
    );
    for (const r of requests) {
      if (r.pdf?.startsWith('storage:')) {
        const a = await archiveRef(r.pdf);
        const u = await control.query(`UPDATE "SigningRequest" SET "signedPdfData" = $1 WHERE id = $2 AND "signedPdfData" = $3`, [a.archived, r.id, r.pdf]);
        if (u.rowCount) { await deleteFromStorage(a.rel); moved++; }
      }
      const list = Array.isArray(r.attachments) ? r.attachments : [];
      if (list.some((x) => typeof x?.url === 'string' && x.url.startsWith('storage:'))) {
        const done = [];
        const next = [];
        for (const x of list) {
          if (typeof x?.url === 'string' && x.url.startsWith('storage:')) {
            const a = await archiveRef(x.url);
            done.push(a.rel);
            next.push({ ...x, url: a.archived });
          } else next.push(x);
        }
        const u = await control.query(`UPDATE "SigningRequest" SET attachments = $1::jsonb WHERE id = $2 AND attachments::text = $3::jsonb::text`, [JSON.stringify(next), r.id, JSON.stringify(list)]);
        if (u.rowCount) for (const rel of done) { await deleteFromStorage(rel); moved++; }
      }
    }
    const { rows: groups } = await control.query(
      `SELECT id, "combinedPdfData" AS pdf FROM "SigningGroup" WHERE status IN ('COMPLETED', 'VOIDED') AND "combinedPdfData" LIKE 'storage:%' LIMIT 200`,
    );
    for (const g of groups) {
      const a = await archiveRef(g.pdf);
      const u = await control.query(`UPDATE "SigningGroup" SET "combinedPdfData" = $1 WHERE id = $2 AND "combinedPdfData" = $3`, [a.archived, g.id, g.pdf]);
      if (u.rowCount) { await deleteFromStorage(a.rel); moved++; }
    }
    if (moved) log(`Archived ${moved} finished file(s) to this laptop and freed the cloud copies.`);
  } catch (err) {
    log('Archiving files failed (will retry):', String(err?.message ?? err));
    lastArchive = Date.now() - 5 * 3600_000; // retry in about an hour
  } finally {
    archiving = false;
  }
}

async function becomeActive() {
  if (role === 'active') return;
  role = 'active';
  log('Role: ACTIVE — MailFlow runs on this laptop.');
  await stopRecruiterRunner(); // the app sends every recruiter send from now on
  await stopScanRunner(); // and runs the mailbox jobs itself
  await stopStandbyServer();
  startApp();
  const up = await waitForApp();
  if (up) tickJobs();
  return up;
}

async function becomeStandby() {
  if (role === 'standby') return;
  role = 'standby';
  log(FAILOVER_ON ? 'Role: STANDBY — this server keeps a copy and does not serve MailFlow.' : 'Role: STANDBY — MailFlow runs on the cloud; this laptop keeps a copy.');
  await stopApp();
  startStandbyServer();
}

async function waitForJobs(maxMs) {
  for (let t = 0; running.size && t < maxMs; t += 500) await sleep(500);
}

async function handoverToLaptop(s) {
  handingOver = true;
  try {
    const wait = new Date(s.switchStartedAt).getTime() + GRACE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    if ((await heartbeat()).switchTo !== 'laptop') return; // cancelled meanwhile
    // Nothing may write to the cloud during the copy (the app here takes over laptop sends after).
    await stopRecruiterRunner();
    await stopScanRunner();
    log('Switching to the laptop: copying the cloud database here…');
    await backupBeforePull();
    const r = await copyDatabase(CLOUD_URL, LOCAL_URL);
    log(`Copied ${r.rows} rows from the cloud.`);
    await stopStandbyServer();
    startApp();
    if (!(await waitForApp())) throw new Error('the app did not start');
    const done = await setState(`"switchTo" = 'laptop'`, {
      activeServer: 'laptop', switchTo: null, switchStartedAt: null, lastSyncAt: NOW,
      note: `Switched to the laptop on ${fmtIst(Date.now())}.`,
    });
    if (!done) {
      log('The switch was cancelled while copying; staying on standby.');
      await stopApp();
      startStandbyServer();
      return;
    }
    role = 'active';
    lastPush = Date.now();
    log('Role: ACTIVE — switch to the laptop complete.');
    tickJobs();
  } catch (err) {
    log('Switch to the laptop failed:', err);
    await stopApp();
    startStandbyServer();
    await setState(`"switchTo" = 'laptop'`, {
      switchTo: null, switchStartedAt: null,
      note: `The switch to the laptop failed (${String(err?.message ?? err).slice(0, 200)}). MailFlow stayed on the cloud; nothing was lost.`,
    }).catch(() => {});
  } finally {
    handingOver = false;
  }
}

async function handoverToCloud(s) {
  handingOver = true; // jobs stop starting from now
  try {
    const wait = new Date(s.switchStartedAt).getTime() + GRACE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    if ((await heartbeat()).switchTo !== 'cloud') return;
    await waitForJobs(120_000);
    await stopApp();
    log('Switching to the cloud: copying this laptop\'s database there…');
    const r = await copyDatabase(LOCAL_URL, CLOUD_URL);
    log(`Copied ${r.rows} rows to the cloud.`);
    await setState(`"switchTo" = 'cloud'`, {
      activeServer: 'cloud', switchTo: null, switchStartedAt: null, lastSyncAt: NOW,
      note: `Switched to the cloud on ${fmtIst(Date.now())}${s.switchRequestedBy ? ` (requested by ${s.switchRequestedBy})` : ''}.`,
    });
    role = 'standby';
    startStandbyServer();
    state_lastPull(Date.now());
    log('Role: STANDBY — switch to the cloud complete.');
  } catch (err) {
    log('Switch to the cloud failed:', err);
    await setState(`"switchTo" = 'cloud'`, {
      switchTo: null, switchStartedAt: null,
      note: `The switch to the cloud failed (${String(err?.message ?? err).slice(0, 200)}). MailFlow stayed on the laptop; nothing was lost.`,
    }).catch(() => {});
    role = null; // re-evaluated (and the app restarted) on the next tick
  } finally {
    handingOver = false;
  }
}

// Active: keep the cloud at most 30 minutes behind, in case this laptop disappears. A copy
// rewrites the whole cloud database, so it is skipped when nothing changed here since the
// last one (Postgres's own insert/update/delete counters for this database).
let lastPush = Date.now();
let pushing = false;
let pushedFingerprint = null;
const MB = 1024 * 1024;
async function localWriteFingerprint() {
  const c = new pg.Client({ connectionString: LOCAL_URL });
  await c.connect();
  try {
    const { rows } = await c.query(`SELECT COALESCE(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::text AS n FROM pg_stat_user_tables`);
    return rows[0]?.n ?? null;
  } finally {
    await c.end().catch(() => {});
  }
}
async function tickPush() {
  if (role !== 'active' || handingOver || pushing || Date.now() - lastPush < PUSH_EVERY_MS) return;
  pushing = true;
  try {
    const fingerprint = await localWriteFingerprint().catch(() => null);
    if (fingerprint !== null && fingerprint === pushedFingerprint) {
      lastPush = Date.now();
      log('Nothing changed since the last copy to the cloud; skipped.');
      return;
    }
    const r = await copyDatabase(LOCAL_URL, CLOUD_URL);
    lastPush = Date.now();
    pushedFingerprint = fingerprint;
    await setState('true', { lastSyncAt: NOW });
    log(`Copied ${r.rows} rows (${(r.bytes / MB).toFixed(1)} MB) to the cloud (standby copy).`);
  } catch (err) {
    log('Copy to the cloud failed (will retry):', String(err?.message ?? err));
  } finally {
    pushing = false;
  }
}

// Standby: pull the cloud database at 03:00 IST, and on start-up when a pull is overdue. Every
// pull is Supabase egress the size of the whole database (free plan: 5 GB a month), so it is
// nightly while the database is under 150 MB, every third night up to 300 MB and weekly above that
// (a 400 MB database nightly is 7 GB a month). When the size cannot be read it takes the middle
// choice, not the most expensive one. A pull that fails halfway has still read its part, so a failed
// pull is not tried again for a few hours.
const PULL_DAILY_BELOW_BYTES = 150 * 1024 * 1024;
const PULL_EVERY_3_DAYS_BELOW_BYTES = 300 * 1024 * 1024;
const PULL_RETRY_AFTER_MS = 6 * 3600_000;
let lastPullFailAt = 0;
async function pullIntervalDays() {
  try {
    const { rows } = await control.query('SELECT pg_database_size(current_database())::bigint AS b');
    const bytes = Number(rows[0]?.b ?? 0);
    return bytes < PULL_DAILY_BELOW_BYTES ? 1 : bytes < PULL_EVERY_3_DAYS_BELOW_BYTES ? 3 : 7;
  } catch {
    return 3;
  }
}
function state_lastPull(t) {
  const st = readState();
  st.lastPull = t;
  writeState(st);
}
let pulling = false;
async function tickPull() {
  if (role !== 'standby' || handingOver || pulling) return;
  if (Date.now() - lastPullFailAt < PULL_RETRY_AFTER_MS) return;
  const last = readState().lastPull ?? 0;
  const now = new Date();
  const dueToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 21, 30));
  const lastDueAt = dueToday <= now ? dueToday : new Date(dueToday.getTime() - 86_400_000);
  if (last >= lastDueAt.getTime() && Date.now() - last < 86_400_000) return;
  pulling = true;
  try {
    // Every N days: the last pull must be at least N days (less half a day of slack) old.
    const days = await pullIntervalDays();
    if (days > 1 && Date.now() - last < days * 86_400_000 - 12 * 3600_000) return;
    await backupBeforePull();
    const r = await copyDatabase(CLOUD_URL, LOCAL_URL);
    state_lastPull(Date.now());
    await setState('true', { lastSyncAt: NOW });
    log(`Pulled ${r.rows} rows (${(r.bytes / MB).toFixed(1)} MB of Supabase egress) from the cloud (laptop backup copy).`);
  } catch (err) {
    lastPullFailAt = Date.now();
    log('Pulling the cloud copy failed (will retry in a few hours):', String(err?.message ?? err));
  } finally {
    pulling = false;
  }
}

// ---------- timer watch ----------
// The 15-minute /api/cron/dispatch (GitHub Actions / Supabase timer) drives cloud sending and the
// 8 PM report; it stamps SystemState.lastDispatchAt. If that is over 6 hours old while the cloud
// is active, say so in the log and in Slack (at most every 6 hours). Free: the heartbeat already
// reads the row.
const DISPATCH_STALE_MS = 6 * 3600_000;
let lastDispatchWarnAt = 0;
async function watchDispatch(s) {
  if (s.activeServer !== 'cloud' || !s.lastDispatchAt) return;
  const age = Date.now() - new Date(s.lastDispatchAt).getTime();
  if (age < DISPATCH_STALE_MS || Date.now() - lastDispatchWarnAt < DISPATCH_STALE_MS) return;
  lastDispatchWarnAt = Date.now();
  const text = `MailFlow's 15-minute timer hasn't run since ${fmtIst(s.lastDispatchAt)} (IST). Cloud sends rely on the laptop watchdog until it runs again: check the GitHub "scheduled-jobs" workflow or the Supabase timer.`;
  log(`Warning: ${text}`);
  const token = APP_ENV.SLACK_BOT_TOKEN?.trim();
  if (!token) return;
  // A warning goes to one person as a private message, not to the team channel.
  const to = APP_ENV.SLACK_ALERT_USER_ID?.trim() || 'U04DRTCE9L4';
  await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ channel: to, text: `:warning: ${text}` }),
  });
}

/** A private Slack message to the person who looks after the servers (the same one as the timer warning above). */
async function slackDm(text) {
  const token = APP_ENV.SLACK_BOT_TOKEN?.trim();
  if (!token) return;
  const to = APP_ENV.SLACK_ALERT_USER_ID?.trim() || 'U04DRTCE9L4';
  await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ channel: to, text }),
  });
}

async function controlTick() {
  if (handingOver) return;
  let s;
  try {
    s = await heartbeat();
    if (controlDownLogged) log('Cloud database reachable again.');
    controlDownLogged = false;
  } catch (err) {
    // Can't reach the cloud: keep doing what we're doing (an active laptop keeps serving).
    if (!controlDownLogged) log('Cannot reach the cloud database:', String(err?.message ?? err));
    controlDownLogged = true;
    return;
  }
  watchDispatch(s).catch(() => {});
  if (s.switchTo === 'laptop' && s.activeServer === 'cloud') return handoverToLaptop(s);
  if (s.switchTo === 'cloud' && s.activeServer === 'laptop') return handoverToCloud(s);
  if (s.switchTo) return; // the other side's move; wait
  if (s.activeServer === 'laptop') await becomeActive();
  else {
    await becomeStandby();
    startRecruiterRunner(); // (again) after a cancelled or failed switch; no-op while running
    startScanRunner();
  }
}

// ---------- restart on request ----------
// Creating MAILFLOW_DATA\restart.request makes this copy stop cleanly (app and database included);
// the Startup script starts a fresh one within a minute. Used after shipping new code.
const RESTART_FILE = path.join(DATA, 'restart.request');

// ---------- shutdown ----------
/**
 * On Windows the Postgres package ends the database with `taskkill /f /t`: a crash stop. The next
 * start has to recover, and a paired server would not get the last changes (its sender never gets
 * to hand them over). pg_ctl's fast shutdown flushes everything and lets the sender finish first.
 * The package's own stop (SIGINT, which is already a fast shutdown) is the fallback and what Linux uses.
 */
async function stopDatabase() {
  if (!pgServer) return;
  if (process.platform === 'win32') {
    const r = spawnSync(path.join(PG_BIN, pgCtlName()), ['stop', '-D', PG_DIR, '-m', 'fast', '-t', '60', '-w'], { stdio: 'ignore', windowsHide: true, timeout: 90_000 });
    if (r.status === 0) return; // stopped cleanly; the package's own stop would wait for an exit that already happened
    log(`pg_ctl stop did not finish cleanly (exit ${r.status}); stopping the database the package's way.`);
  }
  await pgServer.stop();
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log(`Stopping (${signal})…`);
  try { app?.kill(); } catch {}
  // The recruiter sender finishes the message it is on and exits by itself.
  try { runner?.stdin.write('stop\n'); } catch {}
  try { scanRunner?.stdin.write('stop\n'); } catch {}
  try { FAILOVER?.stop(); } catch {}
  try { PAIR?.stop(); } catch {}
  await sleep(1500);
  try { await stopDatabase(); } catch (e) { log('Database stop:', String(e)); }
  try { fs.rmSync(LOCK_FILE, { force: true }); } catch {}
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => shutdown(sig));
// The Postgres package (embedded-postgres) hooks the same signals with async-exit-hook and exits
// with 128+signal as soon as ITS hook has stopped the database, which on Linux (systemd sends
// SIGTERM on stop and on reboot) cut shutdown() off before it removed the lock file or gave the
// sender time to finish. An asynchronous hook of ours that never calls done() holds that exit back
// until shutdown() has finished (it ends in process.exit(0)); after 30 s the package exits anyway.
exitHook.forceExitTimeout(30_000);
exitHook((done) => {
  if (typeof done === 'function') shutdown('stop signal'); // not on the plain 'exit' event, which cannot wait
});
process.on('uncaughtException', (e) => log('Unexpected error:', e));
process.on('unhandledRejection', (e) => log('Unexpected error:', e));

// ---------- go ----------
function fail(message) {
  log(`Could not start: ${message}`);
  try { fs.rmSync(LOCK_FILE, { force: true }); } catch {}
  process.exit(1);
}

log(`MailFlow laptop server starting (app ${APP_DIR}, data ${DATA}).`);
try {
  await startDatabase();
} catch (err) {
  // 0xC0000135: a DLL is missing, almost always the Microsoft Visual C++ runtime.
  const hint = /3221225781/.test(String(err?.message)) ? ' (missing Microsoft Visual C++ runtime: see README.md)' : '';
  fail(`database: ${String(err?.message ?? err).trim()}${hint}`);
}
// A brand-new database is created straight from prisma/schema.prisma and the migration
// history is marked as applied: replaying every old migration from scratch fails (two of them
// create the SlaRule table). From then on new migrations apply normally.
async function isFreshDatabase() {
  const client = new pg.Client({ connectionString: DATABASE_URL.replace(/\?.*$/, '') });
  await client.connect();
  try {
    const { rows } = await client.query(`select to_regclass('public._prisma_migrations') is null as fresh`);
    return rows[0].fresh;
  } finally {
    await client.end();
  }
}
if (await isFreshDatabase()) {
  if (!runStep('Creating the tables', [PRISMA_BIN, 'db', 'push', '--skip-generate'])) fail('creating tables');
  const migrations = fs.readdirSync(path.join(APP_DIR, 'prisma', 'migrations')).filter((n) => fs.existsSync(path.join(APP_DIR, 'prisma', 'migrations', n, 'migration.sql'))).sort();
  for (const name of migrations) {
    if (!runStep(`Marking migration ${name} as applied`, [PRISMA_BIN, 'migrate', 'resolve', '--applied', name])) fail('marking migrations');
  }
}
if (!runStep('Applying database migrations', [PRISMA_BIN, 'migrate', 'deploy'])) fail('migrations');
// Rebuild whenever the code changed since the last build (git commit of the app folder), so a
// switch to the laptop never runs an older MailFlow than the cloud.
const BUILT_FILE = path.join(DATA, 'built-commit.txt');
// New or changed packages (package-lock.json changed) are installed first; otherwise a version
// that adds a library fails to build here ("Module not found") while the cloud builds fine.
const DEPS_FILE = path.join(DATA, 'deps-hash.txt');
const PACKAGE_LOCK = path.join(APP_DIR, 'package-lock.json');
const NPM_CLI = npmCliPath();
const depsHash = fs.existsSync(PACKAGE_LOCK) ? createHash('sha256').update(fs.readFileSync(PACKAGE_LOCK)).digest('hex') : '';
if (depsHash && (!fs.existsSync(DEPS_FILE) || fs.readFileSync(DEPS_FILE, 'utf8').trim() !== depsHash)) {
  if (!fs.existsSync(NPM_CLI)) {
    log(`npm was not found next to Node (${NPM_CLI}); if the build fails, run "npm install" in ${APP_DIR}.`);
  } else if (runStep('Installing packages (package-lock.json changed)', [NPM_CLI, 'install', '--include=dev', '--no-audit', '--no-fund'])) {
    fs.writeFileSync(DEPS_FILE, depsHash);
  } else {
    fail('npm install');
  }
}
// Next's picture drawing (the Slack report picture) cannot read its font on Windows until this small fix is applied
// to the installed package (see scripts/patch-next-og.mjs); every start checks, it does nothing when already fixed.
if (fs.existsSync(path.join(APP_DIR, 'scripts', 'patch-next-og.mjs'))) runStep('Checking the report-picture fix', [path.join(APP_DIR, 'scripts', 'patch-next-og.mjs')]);
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: APP_DIR, encoding: 'utf8', windowsHide: true }).stdout?.trim() || 'unknown';
const builtCommit = fs.existsSync(BUILT_FILE) ? fs.readFileSync(BUILT_FILE, 'utf8').trim() : '';
if (!fs.existsSync(path.join(APP_DIR, '.next', 'BUILD_ID')) || builtCommit !== commit) {
  if (!runStep(`Building the app for ${commit.slice(0, 7)} (takes a few minutes)`, [PRISMA_BIN, 'generate'])) fail('prisma generate');
  if (!runStep('Building the app', [NEXT_BIN, 'build'])) fail('build');
  fs.writeFileSync(BUILT_FILE, commit);
}
if (FAILOVER_ON) {
  // Automatic take-over: both servers start as standby (the tiny server answers the front door's checks) and the engine
  // decides when this one serves. MAILFLOW_PASSIVE has no meaning here: standby is how every start begins.
  log('Automatic take-over is ON (PAIR_FAILOVER=1): starting as standby; the failover engine decides when this server serves.');
  if (PAIR_CFG.role === 'publisher') PAIR.startTunnel(); // the laptop opens the one outbound tunnel
  await PAIR.publisherPrepare().catch((err) => log('Sync publisher not ready:', String(err?.message ?? err).slice(0, 300))); // the role the other server logs in with, and the publication
  await becomeStandby();
  FAILOVER = createFailover({
    me: PAIR_CFG.node,
    cfg: failoverConfig(APP_ENV),
    pair: PAIR,
    pairCfg: PAIR_CFG,
    log,
    slackDm,
    dataDir: DATA,
    publicUrl: PUBLIC_URL,
    peerUrl: PAIR_CFG.peerUrl,
    dbName: db.database,
    hooks: {
      // The app learns which server it is and the take-over number from its environment (/api/ping answers with them).
      activate: async (epoch) => {
        APP_ENV.MAILFLOW_NODE = PAIR_CFG.node;
        APP_ENV.MAILFLOW_EPOCH = String(epoch);
        await standaloneHeartbeat().catch((err) => log('Standalone heartbeat failed:', String(err?.message ?? err)));
        const wasActive = role === 'active';
        if (wasActive) await becomeStandby(); // restart the app so it starts with the new epoch
        return (await becomeActive()) !== false;
      },
      deactivate: () => becomeStandby(),
      backup: (label) => backupTo(label),
    },
  });
  FAILOVER.start();
  setInterval(() => { if (role === 'active') standaloneHeartbeat().catch(() => {}); }, 30_000);
} else if (APP_ENV.MAILFLOW_PASSIVE === '1') {
  // Used while a new server is being filled (docs: README.md, "Moving to a Linux server"): the
  // database, its tables and the build are ready, but the app, the jobs, the sender and the
  // heartbeat are NOT running, so nothing can send or write while the data is copied in.
  log('MAILFLOW_PASSIVE=1: database, migrations and build only; the app and every job are OFF. Remove it from app.env and create restart.request to go live.');
  fs.rmSync(RESTART_FILE, { force: true });
  setInterval(() => {
    if (!fs.existsSync(RESTART_FILE)) return;
    fs.rmSync(RESTART_FILE, { force: true });
    shutdown('restart requested');
  }, 5000);
  if (PAIR?.state.role === 'subscriber') {
    // The standby follows the active server's changes (and seeds itself once, when it has no subscription yet).
    const follow = () => PAIR.subscriberTick().catch((err) => log('Sync:', String(err?.message ?? err).slice(0, 300)));
    log('Sync: following the other server (change-only).');
    setTimeout(follow, 5_000);
    setInterval(follow, 30_000);
  }
  await new Promise(() => {}); // stay up (the database keeps running)
}
if (!FAILOVER_ON && PAIR?.state.role === 'publisher') {
  // The active server publishes its changes; the tunnel is opened from here, outbound only.
  PAIR.startTunnel();
  await PAIR.publisherPrepare().catch((err) => log('Sync publisher not ready:', String(err?.message ?? err).slice(0, 300)));
  setInterval(() => PAIR.publisherTick().catch((err) => log('Sync check failed:', String(err?.message ?? err).slice(0, 300))), 30_000);
}
if (FAILOVER_ON) {
  log('No server switch in this mode: the failover engine decides who serves.');
} else if (control) {
  log(`Server switch: following the cloud database${LAPTOP_PUBLIC_URL ? `; public address ${LAPTOP_PUBLIC_URL}` : ' (LAPTOP_PUBLIC_URL not set in app.env!)'}.`);
  await controlTick();
  setInterval(controlTick, 15_000);
  setInterval(tickPush, 60_000);
  setInterval(tickPull, 5 * 60_000);
  setTimeout(tickArchive, 60_000);
  setInterval(tickArchive, 15 * 60_000);
  setTimeout(tickPull, 20_000);
} else {
  log('No supabase.env: no server switch, this laptop is always the active server (standalone).');
  await standaloneHeartbeat();
  setInterval(() => standaloneHeartbeat().catch((err) => log('Standalone heartbeat failed:', String(err?.message ?? err))), 30_000);
  await becomeActive();
}
log('Ready.');
setInterval(tickJobs, 20_000);
tickBackup();
setInterval(tickBackup, 10 * 60_000);
fs.rmSync(RESTART_FILE, { force: true });
setInterval(() => {
  if (!fs.existsSync(RESTART_FILE)) return;
  fs.rmSync(RESTART_FILE, { force: true });
  shutdown('restart requested');
}, 5000);
setTimeout(() => {
  checkPublicRoute();
  setInterval(checkPublicRoute, 60_000);
}, 30_000);
