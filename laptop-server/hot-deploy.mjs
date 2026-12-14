#!/usr/bin/env node
/**
 * Hot deploy: puts an app-only change on the LIVE laptop without the 5-6 minute pause of a full restart.
 *
 * A normal deploy (restart.request) stops the whole server, migrates, REBUILDS the app (about 5 minutes) and starts again,
 * so MailFlow is down for the whole build. This script builds the new version NEXT TO the running one (in a second folder,
 * at low priority) while the site keeps serving, then swaps only the app process: the supervisor, the database, the failover
 * engine and the lease never stop; the site is unreachable for the few seconds the app needs to restart (the Vercel front door
 * retries during that time).
 *
 *   node laptop-server/hot-deploy.mjs plan  <commit>   what would be refused, nothing changes
 *   node laptop-server/hot-deploy.mjs build <commit>   build in MAILFLOW_HOT_BUILD_DIR (site not affected)
 *   node laptop-server/hot-deploy.mjs swap  <commit>   check out the commit, swap the build, restart the app (seconds)
 *   node laptop-server/hot-deploy.mjs all   <commit>   build, then swap
 *   node laptop-server/hot-deploy.mjs cleanup          remove the old build and the build folder
 *
 * Only for changes the app itself carries. It REFUSES (use restart.request instead) when the commit touches the database
 * schema or migrations, the package files, or the supervisor's own files (laptop-server/*), because those are applied by a
 * restart of the supervisor. `--force` overrides the refusal. It also refuses unless this server is the active one.
 * If the new app does not come back, the old build is put back and the old commit is checked out again.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killTree, listenerPids } from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The live checkout: the folder this script sits in, unless MAILFLOW_APP_DIR names it (the first run, before the script is in the live checkout).
const APP_DIR = process.env.MAILFLOW_APP_DIR ? path.resolve(process.env.MAILFLOW_APP_DIR) : path.resolve(HERE, '..');
const DATA = process.env.MAILFLOW_DATA || path.join(os.homedir(), 'mailflow-data');
const APP_PORT = Number(process.env.MAILFLOW_APP_PORT) || 3100;
const PG_PORT = Number(process.env.MAILFLOW_PG_PORT) || 5433;
const APP_LOCAL = `http://127.0.0.1:${APP_PORT}`;
const BUILD_DIR = process.env.MAILFLOW_HOT_BUILD_DIR || path.join(path.dirname(APP_DIR), 'mailflow-hot-build');
const PREV_NEXT = process.env.MAILFLOW_HOT_PREV_DIR || path.join(path.dirname(APP_DIR), 'mailflow-next-prev'); // the previous .next, kept for a quick way back
const BAD_NEXT = path.join(path.dirname(APP_DIR), 'mailflow-next-bad');
const MARKER = path.join(DATA, 'hot-build.json');
const BUILT_FILE = path.join(DATA, 'built-commit.txt');
const LOG_DIR = path.join(DATA, 'logs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function say(...parts) {
  const line = `${new Date().toISOString()} [hot-deploy] ${parts.join(' ')}`;
  console.log(line);
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(path.join(LOG_DIR, 'hot-deploy.log'), line + '\n'); } catch {}
}
function die(msg) { say('STOPPED:', msg); process.exit(1); }

function git(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** Files the swap cannot apply: they need the supervisor's own restart (migrations, packages, the supervisor's code). */
export function blockedFiles(changed) {
  return changed.filter((f) =>
    /^prisma\//.test(f) ||
    /^package(-lock)?\.json$/.test(f) ||
    /^scripts\/patch-next-og\.mjs$/.test(f) ||
    (/^laptop-server\//.test(f) && !/^laptop-server\/(hot-deploy\.mjs|README\.md)$/.test(f)));
}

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

/** The environment the supervisor builds and runs the app with (start.mjs), so the build is the same one it would make. */
function appEnv() {
  const db = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
  const url = `postgresql://${db.user}:${db.password}@127.0.0.1:${PG_PORT}/${db.database}?connection_limit=10`;
  const env = {
    ...process.env,
    ...readEnvFile(path.join(DATA, 'app.env')),
    DATABASE_URL: url,
    DIRECT_URL: url,
    INTERNAL_APP_URL: APP_LOCAL,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    MAILFLOW_SERVER: 'laptop',
  };
  delete env.REDIS_URL;
  delete env.LAPTOP_UPSTREAM;
  delete env.NEXT_DIST_DIR;
  return env;
}

async function ping() {
  try {
    const res = await fetch(`${APP_LOCAL}/api/ping`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

function checkCommit(commit) {
  if (!commit) die('give a commit');
  if (!git(APP_DIR, ['cat-file', '-e', `${commit}^{commit}`]).ok) git(APP_DIR, ['fetch', '-q', 'origin']);
  const full = git(APP_DIR, ['rev-parse', `${commit}^{commit}`]);
  if (!full.ok) die(`commit ${commit} is not known to this checkout`);
  return full.out;
}

function planFor(commit, force) {
  const head = git(APP_DIR, ['rev-parse', 'HEAD']).out;
  const changed = git(APP_DIR, ['diff', '--name-only', head, commit]).out.split('\n').filter(Boolean);
  const blocked = blockedFiles(changed);
  say(`live is at ${head.slice(0, 7)}, target ${commit.slice(0, 7)}: ${changed.length} files change`);
  if (blocked.length && !force) die(`this change needs a full restart (restart.request), not a hot deploy; it touches: ${blocked.slice(0, 6).join(', ')}`);
  if (blocked.length) say(`FORCED although it touches: ${blocked.slice(0, 6).join(', ')}`);
  return { head, changed };
}

function makeLink(target, link) {
  fs.symlinkSync(target, link, 'junction'); // a junction on Windows (no admin rights needed), a plain link elsewhere
}
function removeLink(link) {
  if (!fs.existsSync(link)) return;
  if (process.platform === 'win32') spawnSync('cmd', ['/c', 'rmdir', link], { windowsHide: true }); // removes the link only, never the target's files
  else fs.unlinkSync(link);
}

async function build(commit, force) {
  planFor(commit, force);
  const pre = await ping();
  say(pre ? `live app answers (${pre.role ?? 'serving'}); it keeps serving during the build` : 'note: the live app did not answer just now');
  // The second folder: a worktree of the same repository, at the target commit, sharing the live packages.
  if (!fs.existsSync(BUILD_DIR)) {
    const r = git(APP_DIR, ['worktree', 'add', '--detach', BUILD_DIR, commit]);
    if (!r.ok) die(`could not create the build folder: ${r.err.slice(0, 300)}`);
  } else {
    const r = git(BUILD_DIR, ['checkout', '--detach', '--force', commit]);
    if (!r.ok) die(`could not move the build folder to the commit: ${r.err.slice(0, 300)}`);
  }
  const modules = path.join(BUILD_DIR, 'node_modules');
  if (!fs.existsSync(modules)) makeLink(path.join(APP_DIR, 'node_modules'), modules);
  fs.rmSync(path.join(BUILD_DIR, '.next'), { recursive: true, force: true });
  // Lowest-impact build: below normal priority (children inherit it) and a memory cap, so the live site stays quick.
  try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  const nextBin = path.join(APP_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
  const logFile = path.join(LOG_DIR, 'hot-build.log');
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const out = fs.openSync(logFile, 'w');
  say(`building ${commit.slice(0, 7)} in ${BUILD_DIR} (log: ${logFile})…`);
  const started = Date.now();
  const child = spawn(process.execPath, ['--max-old-space-size=3072', nextBin, 'build'], { cwd: BUILD_DIR, env: appEnv(), stdio: ['ignore', out, out], windowsHide: true });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  if (code !== 0) die(`the build failed (exit ${code}); the live site was not touched; see ${logFile}`);
  const idFile = path.join(BUILD_DIR, '.next', 'BUILD_ID');
  if (!fs.existsSync(idFile)) die('the build finished without a BUILD_ID');
  const buildId = fs.readFileSync(idFile, 'utf8').trim();
  fs.writeFileSync(MARKER, JSON.stringify({ commit, buildId, builtAt: new Date().toISOString() }));
  say(`build ready in ${Math.round((Date.now() - started) / 1000)} s (build id ${buildId}); the live site was not touched`);
}

async function renameRetry(from, to, ms = 2500) {
  const until = Date.now() + ms;
  for (;;) {
    try { fs.renameSync(from, to); return true; } catch (e) {
      if (Date.now() > until) { say(`could not rename ${path.basename(from)}: ${e.code}`); return false; }
      await sleep(100);
    }
  }
}

async function swap(commit, force) {
  const marker = fs.existsSync(MARKER) ? JSON.parse(fs.readFileSync(MARKER, 'utf8')) : null;
  if (!marker || marker.commit !== commit) die(`no finished build for ${commit.slice(0, 7)} (run build first)`);
  const builtNext = path.join(BUILD_DIR, '.next');
  if (!fs.existsSync(path.join(builtNext, 'BUILD_ID'))) die('the built folder is missing');
  if (git(BUILD_DIR, ['rev-parse', 'HEAD']).out !== commit) die('the build folder is not at the commit any more');
  const { head: oldCommit } = planFor(commit, force);
  const dirty = git(APP_DIR, ['status', '--porcelain', '--untracked-files=no']).out;
  if (dirty) die(`the live checkout has local changes, nothing was swapped: ${dirty.split('\n').slice(0, 4).join(' | ')}`);
  const before = await ping();
  if (!before || before.role !== 'active') die(`this server is not the active one right now (${before ? before.role : 'no answer'}); use restart.request instead`);
  if (fs.statSync(builtNext).dev !== fs.statSync(APP_DIR).dev) die('the build folder is on another drive; a swap would be a slow copy');

  const liveNext = path.join(APP_DIR, '.next');
  const prevNext = PREV_NEXT;
  fs.rmSync(prevNext, { recursive: true, force: true });
  fs.rmSync(BAD_NEXT, { recursive: true, force: true });
  if (fs.statSync(path.dirname(prevNext)).dev !== fs.statSync(APP_DIR).dev) die('the folder for the old build is on another drive');
  const co = git(APP_DIR, ['checkout', '--detach', commit]);
  if (!co.ok) die(`could not check out the commit: ${co.err.slice(0, 300)}`);
  const pids = listenerPids(APP_PORT);
  if (pids.length !== 1) { git(APP_DIR, ['checkout', '--detach', oldCommit]); die(`expected one program on port ${APP_PORT}, found ${pids.length}; nothing was swapped`); }

  say(`swapping now: stopping the app (pid ${pids[0]}) and putting build ${marker.buildId} in place; the supervisor restarts the app by itself`);
  const t0 = Date.now();
  killTree(pids[0]);
  let swapped = false;
  if (await renameRetry(liveNext, prevNext)) {
    if (await renameRetry(builtNext, liveNext)) swapped = true;
    else await renameRetry(prevNext, liveNext); // put the old one straight back
  }
  if (!swapped) {
    git(APP_DIR, ['checkout', '--detach', oldCommit]);
    die('the folders could not be swapped; the old build stays in place and the supervisor restarts it (a few seconds of downtime)');
  }
  fs.writeFileSync(BUILT_FILE, commit);

  const back = await waitUp(90_000);
  if (back) {
    const login = await fetch(`${APP_LOCAL}/login`, { signal: AbortSignal.timeout(10_000) }).then(async (r) => ({ status: r.status, body: await r.text() })).catch(() => null);
    const confirmed = login?.body?.includes(marker.buildId);
    say(`app is back after ${((Date.now() - t0) / 1000).toFixed(1)} s; /login ${login?.status ?? 'no answer'}; new build ${confirmed ? 'confirmed in the page' : 'not visible in the page (up, unconfirmed)'}`);
    say(`done: ${commit.slice(0, 7)} is live. The old build stays in ${PREV_NEXT} for a quick way back; run "cleanup" later.`);
    return;
  }
  say('the new app did not come back within 90 s: putting the old build back');
  for (const pid of listenerPids(APP_PORT)) killTree(pid);
  await renameRetry(liveNext, BAD_NEXT);
  await renameRetry(prevNext, liveNext);
  git(APP_DIR, ['checkout', '--detach', oldCommit]);
  fs.writeFileSync(BUILT_FILE, oldCommit);
  const again = await waitUp(90_000);
  die(again ? 'the new build failed to start; the OLD build is back and serving (${BAD_NEXT} has the failed one)' : 'the new build failed AND the old one did not answer: use restart.request now');
}

async function waitUp(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const p = await ping();
    if (p && p.role === 'active') return true;
    await sleep(500);
  }
  return false;
}

function cleanup() {
  fs.rmSync(PREV_NEXT, { recursive: true, force: true });
  fs.rmSync(BAD_NEXT, { recursive: true, force: true });
  if (fs.existsSync(BUILD_DIR)) {
    removeLink(path.join(BUILD_DIR, 'node_modules'));
    const r = git(APP_DIR, ['worktree', 'remove', '--force', BUILD_DIR]);
    if (!r.ok) say(`could not remove the build folder: ${r.err.slice(0, 200)}`);
  }
  fs.rmSync(MARKER, { force: true });
  say('cleaned up');
}

const [cmd, arg, ...rest] = process.argv.slice(2);
const force = [arg, ...rest].includes('--force');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (cmd === 'plan') planFor(checkCommit(arg), force);
  else if (cmd === 'build') await build(checkCommit(arg), force);
  else if (cmd === 'swap') await swap(checkCommit(arg), force);
  else if (cmd === 'all') { const c = checkCommit(arg); await build(c, force); await swap(c, force); }
  else if (cmd === 'cleanup') cleanup();
  else { console.log('usage: hot-deploy.mjs plan|build|swap|all <commit> [--force]   |   hot-deploy.mjs cleanup'); process.exit(2); }
}
