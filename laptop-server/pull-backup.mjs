/**
 * Run on YOUR computer (the old laptop) to keep a copy of the new server's data on your own disk:
 * the newest nightly backup and the files folder, fetched over SSH (through Tailscale).
 *
 *   node pull-backup.mjs <user@server> [remoteDataDir=mailflow-data] [localDir=<home>/mailflow-data/server-backups]
 *
 * Needs the `ssh`, `scp` and `tar` programs (all part of Windows 10/11 and Linux) and an SSH key
 * that signs in without a password. A backup is skipped when it is already here; the last 7 are
 * kept; a download appears under its final name only when complete. Schedule it daily, after the
 * server's 03:00 IST backup, e.g. on Windows:
 *   schtasks /Create /SC DAILY /ST 04:30 /TN "MailFlow backup pull" /TR "node C:\path\to\laptop-server\pull-backup.mjs user@server"
 * restore-backup.mjs loads a pulled backup into a database.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [target, remoteData = 'mailflow-data', localArg] = process.argv.slice(2);
if (!target || !/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$/.test(target) || !/^[A-Za-z0-9._\/-]+$/.test(remoteData)) {
  console.error('Usage: node pull-backup.mjs <user@server> [remoteDataDir] [localDir]');
  process.exit(1);
}
const local = localArg || path.join(os.homedir(), 'mailflow-data', 'server-backups');
fs.mkdirSync(local, { recursive: true });
const log = (...a) => console.log(new Date().toISOString(), ...a);
const ssh = (args, opts = {}) => spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', target, ...args], { encoding: 'utf8', ...opts });

const list = ssh(['ls', '-1', `${remoteData}/backups`]);
if (list.status !== 0) {
  log('Could not list the backups on the server:', (list.stderr || '').trim());
  process.exit(1);
}
const newest = list.stdout.split(/\s+/).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().at(-1);
if (!newest) {
  log('The server has no dated backup yet.');
  process.exit(1);
}
const dest = path.join(local, newest);
if (fs.existsSync(path.join(dest, 'tables.json'))) {
  log(`Backup ${newest} is already here.`);
} else {
  const part = `${dest}.partial`;
  fs.rmSync(part, { recursive: true, force: true });
  const r = spawnSync('scp', ['-o', 'BatchMode=yes', '-r', `${target}:${remoteData}/backups/${newest}`, part], { stdio: 'inherit' });
  if (r.status !== 0 || !fs.existsSync(path.join(part, 'tables.json'))) {
    log('Download failed; nothing was kept.');
    fs.rmSync(part, { recursive: true, force: true });
    process.exit(1);
  }
  // Every table must have arrived: counts.json lists them all.
  const counts = fs.existsSync(path.join(part, 'counts.json')) ? Object.keys(JSON.parse(fs.readFileSync(path.join(part, 'counts.json'), 'utf8'))) : JSON.parse(fs.readFileSync(path.join(part, 'tables.json'), 'utf8'));
  const missing = counts.filter((t) => !fs.existsSync(path.join(part, `${t}.csv.gz`)));
  if (missing.length) {
    log(`Download incomplete (${missing.length} tables missing); nothing was kept.`);
    fs.rmSync(part, { recursive: true, force: true });
    process.exit(1);
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(part, dest);
  log(`Backup ${newest} saved to ${dest}.`);
}

// Files (signed documents the server holds): copied when new, never overwritten or removed here.
const filesDir = path.join(local, 'files');
fs.mkdirSync(filesDir, { recursive: true });
const pack = ssh(['tar', '-C', remoteData, '-cf', '-', 'files'], { encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 });
if (pack.status === 0 && pack.stdout?.length) {
  const tmp = fs.mkdtempSync(path.join(local, 'files-'));
  const unpack = spawnSync('tar', ['-xf', '-', '-C', tmp], { input: pack.stdout });
  if (unpack.status === 0 && fs.existsSync(path.join(tmp, 'files'))) fs.cpSync(path.join(tmp, 'files'), filesDir, { recursive: true, force: false, errorOnExist: false });
  fs.rmSync(tmp, { recursive: true, force: true });
  log('Files folder synced.');
}

const dated = fs.readdirSync(local).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
for (const old of dated.slice(0, -7)) fs.rmSync(path.join(local, old), { recursive: true, force: true });
