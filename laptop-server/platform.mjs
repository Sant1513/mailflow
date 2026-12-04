/**
 * The few things start.mjs does differently on Windows (the laptop) and Linux (an Oracle Cloud
 * server): where the embedded Postgres programs live, who is listening on a port, how a
 * process and its children are ended, and where Tailscale and npm are. Kept apart from start.mjs
 * so tests can read it. On Windows every function returns exactly what start.mjs used before.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PG_OS = { win32: 'windows', linux: 'linux', darwin: 'darwin' };

/** Folder holding postgres, initdb and pg_ctl inside node_modules/@embedded-postgres. */
export function pgBinDir(hereDir, platform = process.platform, arch = process.arch) {
  const os = PG_OS[platform];
  if (!os) throw new Error(`Unsupported platform for the embedded Postgres: ${platform}`);
  return path.join(hereDir, 'node_modules', '@embedded-postgres', `${os}-${arch}`, 'native', 'bin');
}

export const pgCtlName = (platform = process.platform) => (platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl');

/** Process ids listening on 127.0.0.1:<port>, from `netstat -ano -p TCP` (Windows). */
export function parseNetstat(text, port) {
  const pids = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().split(/\s+/);
    if (m[1] === `127.0.0.1:${port}` && m[3] === 'LISTENING' && /^\d+$/.test(m[4] ?? '')) pids.add(Number(m[4]));
  }
  return [...pids];
}

/** Process ids listening on <port> (loopback or any address), from `ss -ltnpH` (Linux). */
export function parseSs(text, port) {
  const pids = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    // State Recv-Q Send-Q Local-Address:Port Peer-Address:Port Process
    if (cols[0] !== 'LISTEN') continue;
    if (!new RegExp(`[:\\]]${port}$`).test(cols[3] ?? '')) continue;
    for (const m of line.matchAll(/pid=(\d+)/g)) pids.add(Number(m[1]));
  }
  return [...pids];
}

export function listenerPids(port, platform = process.platform) {
  if (platform === 'win32') {
    const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
    return parseNetstat(r.stdout ?? '', port);
  }
  const r = spawnSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  return parseSs(r.stdout ?? '', port);
}

/** Ends a process and everything it started. */
export function killTree(pid, platform = process.platform) {
  if (platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  // Children first (a Next server may have started helpers), then the process itself.
  const kids = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout?.split(/\s+/).filter(Boolean) ?? [];
  for (const kid of kids) killTree(Number(kid), platform);
  try { process.kill(Number(pid), 'SIGKILL'); } catch {}
}

/** The Tailscale command-line program, or a path that does not exist when it is not installed. */
export function tailscalePath(platform = process.platform, env = process.env) {
  if (platform === 'win32') return path.join(env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
  for (const p of ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']) if (fs.existsSync(p)) return p;
  return '/usr/bin/tailscale';
}

/** npm-cli.js next to the running Node (Windows installer layout, or the Linux/macOS prefix layout). */
export function npmCliPath(execPath = process.execPath, platform = process.platform) {
  const dir = path.dirname(execPath);
  const candidates = platform === 'win32'
    ? [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return candidates.map((p) => path.normalize(p)).find((p) => fs.existsSync(p)) ?? candidates[0];
}
