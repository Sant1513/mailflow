/**
 * End-to-end test of the MailFlow server and of moving it to another server, on this machine
 * (Windows or Linux). It never touches real data: two throwaway servers run in a temp folder on
 * their own ports.
 *
 *   node laptop-server/e2e-server.mjs            (from the app folder, after npm ci in it and in laptop-server)
 *
 *   E2E_PORT_BASE   app port of server A (default 3161); B uses +1, their databases 5461 / 5462
 *   E2E_PDF=1       also print a PDF with the app's renderer (needs Chrome/Chromium: CHROME_PATH)
 *   E2E_KEEP=1      keep the temp folder
 *
 * What it proves, the same way a real move works:
 *   1. server A starts from nothing (new database, tables, build) and the app answers;
 *   2. a signed-in user (database session) and a mailbox with encrypted tokens exist on A;
 *   3. A is put in passive mode (restart with MAILFLOW_PASSIVE=1): database only, app and jobs off;
 *   4. server B is brought up passive too, then everything is moved A -> B with move-data.mjs
 *      (every table's content checked before the copy commits) and the files folder is copied;
 *   5. A is stopped, B goes live (restart without MAILFLOW_PASSIVE);
 *   6. on B the SAME session cookie still signs the same user in, the stored tokens still decrypt
 *      with the same key, the files are identical, the database runs in UTC, a backup is written,
 *      and a restart request stops it cleanly.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { writeBackup } from './backup.mjs';
import { hashFolder } from './hash-files.mjs';
import { compareDatabases } from './move-data.mjs';
import { restoreBackup } from './restore-backup.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const WORK = process.env.E2E_WORK || fs.mkdtempSync(path.join(os.tmpdir(), 'mailflow-e2e-'));
const BASE = Number(process.env.E2E_PORT_BASE) || 3161;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const secrets = {
  NEXTAUTH_SECRET: crypto.randomBytes(32).toString('hex'),
  AUTH_SECRET: crypto.randomBytes(32).toString('hex'),
  ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
  CRON_SECRET: crypto.randomBytes(16).toString('hex'),
};
const mk = (name, app, pgPort) => ({ name, app, pg: pgPort, data: path.join(WORK, name), child: null, supervise: false, exits: 0 });
const A = mk('a', BASE, BASE + 2300);
const B = mk('b', BASE + 1, BASE + 2301);
const baseUrl = (s) => `http://127.0.0.1:${s.app}`;

function writeAppEnv(s, extra = {}) {
  const env = {
    NEXTAUTH_URL: baseUrl(s),
    NEXT_PUBLIC_APP_URL: baseUrl(s),
    LAPTOP_PUBLIC_URL: baseUrl(s),
    GOOGLE_CLIENT_ID: 'e2e',
    GOOGLE_CLIENT_SECRET: 'e2e',
    ALLOWED_EMAIL_DOMAIN: 'e2e.test',
    PG_TIMEZONE: 'UTC',
    ...secrets,
    ...extra,
  };
  fs.mkdirSync(s.data, { recursive: true });
  fs.writeFileSync(path.join(s.data, 'app.env'), Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
}
const dbUrl = (s) => {
  const d = JSON.parse(fs.readFileSync(path.join(s.data, 'db.json'), 'utf8'));
  return `postgresql://${d.user}:${encodeURIComponent(d.password)}@127.0.0.1:${s.pg}/${d.database}`;
};
const logFile = (s) => path.join(s.data, 'logs', 'server.log');
const logSize = (s) => (fs.existsSync(logFile(s)) ? fs.statSync(logFile(s)).size : 0);

/** Starts start.mjs; with supervise on, starts it again when it exits (what systemd or the Windows Startup loop does). */
function launch(s) {
  const child = spawn(process.execPath, ['start.mjs'], {
    cwd: HERE,
    env: { ...process.env, MAILFLOW_DATA: s.data, MAILFLOW_PG_PORT: String(s.pg), MAILFLOW_APP_PORT: String(s.app), TZ: 'Asia/Kolkata' },
    stdio: 'ignore',
  });
  s.child = child;
  child.on('exit', (code, signal) => {
    s.child = null;
    s.exits++;
    s.lastExit = { code, signal };
    if (s.supervise) setTimeout(() => s.supervise && !s.child && launch(s), 2000);
  });
}

async function waitLog(s, re, fromOffset, ms, label) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fs.existsSync(logFile(s))) {
      const text = fs.readFileSync(logFile(s), 'utf8').slice(fromOffset);
      if (re.test(text)) return text;
      const fail = /Could not start: (.*)/.exec(text);
      if (fail) throw new Error(`server ${s.name} could not start: ${fail[1]} (waiting for ${label})`);
    }
    await sleep(1000);
  }
  throw new Error(`server ${s.name}: timed out waiting for ${label}`);
}

async function waitExit(s, ms, label) {
  const until = Date.now() + ms;
  while (s.child && Date.now() < until) await sleep(500);
  if (s.child) throw new Error(`server ${s.name} did not stop (${label})`);
}

const get = async (url, cookie, accept = 'text/html') => {
  const r = await fetch(url, { headers: { ...(cookie ? { cookie } : {}), accept }, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
  return { status: r.status, location: r.headers.get('location'), text: await r.text() };
};
const reachable = async (url) => fetch(url, { signal: AbortSignal.timeout(4000) }).then(() => true, () => false);

const fixture = (mode, s, extraEnv = {}) =>
  execFileSync(process.execPath, ['--import', 'tsx', path.join('laptop-server', 'e2e-fixture.ts'), mode], {
    cwd: REPO,
    env: { ...process.env, DATABASE_URL: dbUrl(s), DIRECT_URL: dbUrl(s), ENCRYPTION_KEY: secrets.ENCRYPTION_KEY, NODE_ENV: 'production', ...extraEnv },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().split('\n').pop();

async function showTimezone(s) {
  const c = new pg.Client({ connectionString: dbUrl(s) });
  await c.connect();
  try {
    return (await c.query('show timezone')).rows[0].TimeZone;
  } finally {
    await c.end();
  }
}

let failed = null;
const results = [];
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push(`PASS  ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
    console.log(results.at(-1));
  } catch (err) {
    results.push(`FAIL  ${name}: ${err.message}`);
    console.log(results.at(-1));
    failed = err;
    throw err;
  }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  const lockHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, 'package-lock.json'))).digest('hex');
  for (const s of [A, B]) {
    writeAppEnv(s, s === B ? { MAILFLOW_PASSIVE: '1' } : {});
    fs.writeFileSync(path.join(s.data, 'deps-hash.txt'), lockHash); // packages were installed by npm ci
  }

  let token;
  await step('A: starts from nothing (new database, tables, build) and the app answers', async () => {
    A.supervise = true;
    launch(A);
    await waitLog(A, /\bReady\./, 0, 35 * 60_000, 'Ready');
    expect((await get(`${baseUrl(A)}/api/ping`)).status === 200, '/api/ping is not 200');
    expect((await showTimezone(A)) === 'UTC', 'the database is not running in UTC');
  });

  await step('A: a signed-in user and a mailbox with encrypted tokens exist', async () => {
    const out = JSON.parse(fixture('seed', A));
    token = out.token;
    const cookie = `next-auth.session-token=${token}`;
    const s = await get(`${baseUrl(A)}/api/auth/session`, cookie, 'application/json');
    expect(JSON.parse(s.text).user?.email === out.email, `the session did not sign in: ${s.text.slice(0, 120)}`);
    for (const p of ['/dashboard', '/inbox', '/recruiter-send', '/settings/server']) {
      const r = await get(`${baseUrl(A)}${p}`, cookie);
      expect(r.status === 200 && !/Application error|Something went wrong/.test(r.text), `${p} -> ${r.status}`);
    }
    const anon = await get(`${baseUrl(A)}/dashboard`);
    expect(anon.status >= 300 && anon.status < 400, `signed-out /dashboard gave ${anon.status}, expected a redirect`);
    fs.mkdirSync(path.join(A.data, 'files', 'docs'), { recursive: true });
    fs.writeFileSync(path.join(A.data, 'files', 'docs', 'signed.bin'), crypto.randomBytes(200_000));
    fs.writeFileSync(path.join(A.data, 'files', 'note.txt'), 'archived document 1\n');
  });

  await step('A: passive mode (restart with MAILFLOW_PASSIVE=1): database only, app and jobs off', async () => {
    const off = logSize(A);
    fs.appendFileSync(path.join(A.data, 'app.env'), 'MAILFLOW_PASSIVE=1\n');
    fs.writeFileSync(path.join(A.data, 'restart.request'), '');
    await waitLog(A, /MAILFLOW_PASSIVE=1: database/, off, 5 * 60_000, 'passive start');
    expect(!(await reachable(`${baseUrl(A)}/api/ping`)), 'the app is still answering in passive mode');
  });

  await step('B: a second server comes up passive (new database, tables) beside it', async () => {
    fs.copyFileSync(path.join(A.data, 'built-commit.txt'), path.join(B.data, 'built-commit.txt')); // same build
    B.supervise = true;
    launch(B);
    await waitLog(B, /MAILFLOW_PASSIVE=1: database/, 0, 10 * 60_000, 'passive start');
    expect(!(await reachable(`${baseUrl(B)}/api/ping`)), 'the app answers on B in passive mode');
  });

  await step('move: every table copied and its content verified before the copy commits', async () => {
    const out = execFileSync(process.execPath, [path.join(HERE, 'move-data.mjs'), dbUrl(A), dbUrl(B)], { encoding: 'utf8' });
    expect(/content was checked/.test(out), `unexpected output: ${out}`);
    const cmp = execFileSync(process.execPath, [path.join(HERE, 'move-data.mjs'), '--compare', dbUrl(A), dbUrl(B)], { encoding: 'utf8' });
    expect(/identical/.test(cmp), `the comparison did not confirm: ${cmp}`);
  });

  await step('move: the files folder is identical on both sides', async () => {
    fs.cpSync(path.join(A.data, 'files'), path.join(B.data, 'files'), { recursive: true });
    const a = hashFolder(path.join(A.data, 'files'));
    const b = hashFolder(path.join(B.data, 'files'));
    expect(a.length === 2 && JSON.stringify(a) === JSON.stringify(b), 'the files differ');
  });

  await step('backup: a backup of A rebuilds B exactly, after B was damaged on purpose', async () => {
    const dir = path.join(WORK, 'backup-test');
    await writeBackup(dbUrl(A), dir);
    expect(fs.existsSync(path.join(dir, 'counts.json')), 'the backup has no counts.json');
    const c = new pg.Client({ connectionString: dbUrl(B) });
    await c.connect();
    await c.query('delete from "Session"');
    await c.end();
    const damaged = await compareDatabases(dbUrl(A), dbUrl(B));
    expect(damaged.differences.some((d) => d.startsWith('Session')), 'the comparison did not notice the deleted sessions');
    const res = await restoreBackup(dir, dbUrl(B));
    expect(res.checked, 'the restore did not check counts');
    const after = await compareDatabases(dbUrl(A), dbUrl(B));
    expect(after.differences.length === 0, `still different after the restore: ${after.differences.join('; ')}`);
  });

  await step('cutover: A stops, B goes live', async () => {
    A.supervise = false;
    fs.writeFileSync(path.join(A.data, 'restart.request'), '');
    await waitExit(A, 2 * 60_000, 'A stop');
    expect(!fs.existsSync(path.join(A.data, 'server.lock')), 'A left its lock file behind');
    const off = logSize(B);
    writeAppEnv(B); // without MAILFLOW_PASSIVE
    fs.writeFileSync(path.join(B.data, 'restart.request'), '');
    await waitLog(B, /\bReady\./, off, 10 * 60_000, 'Ready');
    expect((await get(`${baseUrl(B)}/api/ping`)).status === 200, '/api/ping on B is not 200');
  });

  await step('B: the same sign-in still works, the stored tokens still decrypt, nothing is lost', async () => {
    const out = JSON.parse(fixture('check', B, { E2E_BASE: baseUrl(B), E2E_TOKEN: token }));
    expect(out.ok && out.tokensDecrypt, 'fixture check failed');
    const cookie = `next-auth.session-token=${token}`;
    for (const p of ['/dashboard', '/inbox', '/recruiter-send', '/settings/server']) {
      const r = await get(`${baseUrl(B)}${p}`, cookie);
      expect(r.status === 200 && !/Application error|Something went wrong/.test(r.text), `${p} -> ${r.status}`);
    }
    expect((await showTimezone(B)) === 'UTC', 'the database on B is not in UTC');
  });

  await step('B: a nightly backup is written, and a restart request stops it cleanly', async () => {
    const dir = path.join(B.data, 'backups');
    const until = Date.now() + 120_000;
    let ok = false;
    while (Date.now() < until && !ok) {
      ok = fs.existsSync(dir) && fs.readdirSync(dir).some((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && fs.existsSync(path.join(dir, n, 'tables.json')));
      if (!ok) await sleep(2000);
    }
    expect(ok, 'no backup was written');
    B.supervise = false;
    fs.writeFileSync(path.join(B.data, 'restart.request'), '');
    await waitExit(B, 2 * 60_000, 'B stop');
    expect(!fs.existsSync(path.join(B.data, 'server.lock')), 'B left its lock file behind');
  });

  if (process.platform !== 'win32') {
    // What systemd sends on "stop" and at reboot: SIGTERM must end in a clean exit (code 0) that
    // has stopped the database and removed the lock file, not in the exit(143) of the Postgres package.
    await step('SIGTERM (systemd stop, reboot) stops the server cleanly', async () => {
      const off = logSize(B);
      B.supervise = false;
      launch(B);
      await waitLog(B, /\bReady\./, off, 10 * 60_000, 'Ready');
      B.child.kill('SIGTERM');
      await waitExit(B, 60_000, 'SIGTERM stop');
      expect(B.lastExit.code === 0, `exit status after SIGTERM was ${JSON.stringify(B.lastExit)}, expected code 0`);
      expect(!fs.existsSync(path.join(B.data, 'server.lock')), 'the lock file was left behind after SIGTERM');
      const text = fs.readFileSync(logFile(B), 'utf8').slice(off);
      expect(/Stopping \((SIGTERM|stop signal)\)/.test(text), 'shutdown did not start on SIGTERM');
    });
  }

  if (process.env.E2E_PDF === '1') {
    await step('signing PDFs: the app prints a PDF with the installed Chrome/Chromium', async () => {
      const out = execFileSync(process.execPath, ['--import', 'tsx', path.join('laptop-server', 'e2e-pdf.ts')], { cwd: REPO, env: process.env, encoding: 'utf8' });
      expect(/PDF ok/.test(out), out);
    });
  }
} catch {
  // reported below
} finally {
  A.supervise = false;
  B.supervise = false;
  for (const s of [A, B]) {
    if (s.child) {
      try { fs.writeFileSync(path.join(s.data, 'restart.request'), ''); } catch {}
      await waitExit(s, 60_000, 'final stop').catch(() => { try { s.child?.kill('SIGKILL'); } catch {} });
    }
  }
  console.log('\n' + results.join('\n'));
  if (failed) {
    for (const s of [A, B]) {
      for (const f of ['server.log', 'app.log']) {
        const p = path.join(s.data, 'logs', f);
        if (fs.existsSync(p)) console.log(`\n--- ${s.name}/${f} (last 40 lines) ---\n${fs.readFileSync(p, 'utf8').trim().split('\n').slice(-40).join('\n')}`);
      }
    }
  }
  if (!process.env.E2E_KEEP && !failed) fs.rmSync(WORK, { recursive: true, force: true });
  else console.log(`\n(temp folder kept: ${WORK})`);
  process.exit(failed ? 1 : 0);
}
