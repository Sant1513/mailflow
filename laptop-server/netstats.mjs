/**
 * What the machine itself is doing, sampled by the supervisor for the connection pill in the top bar
 * (components/nav/ConnectionPill.tsx): the Wi-Fi signal and link speed (Windows laptop on Wi-Fi), the CPU use, and the free
 * memory. It is written to one small JSON file (MAILFLOW_DATA\netstats.json; the app is told its path in
 * MAILFLOW_NETSTATS_FILE) which /api/server-info reads. The app works without the file (dev, tests, a server with no
 * supervisor): the readings are then simply left out.
 *
 * Only numbers are ever read from `netsh wlan show interfaces`: the network's name (SSID), the access point's address
 * (BSSID) and the adapter's address are never kept, logged or written. Kept apart from start.mjs so tests can read it.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const NUMBER = /^\d+(?:[.,]\d+)?$/;
const PERCENT = /^(\d{1,3})\s*%$/;

const toNumber = (value) => (NUMBER.test(value) ? Number(value.replace(',', '.')) : null);

/**
 * The Wi-Fi link from `netsh wlan show interfaces`: { signalPct, txMbps, rxMbps } (each null when not found), or null when
 * no adapter is connected (wired, Wi-Fi off, no adapter, or an error message instead of a table).
 * English labels are used when present ("Receive rate", "Transmit rate", "Signal"); in any other language the lines are
 * recognised by their shape instead: the signal is the one value that ends in "%", and the two plain numbers right above
 * it are the receive and the transmit rate (netsh prints them in that order in every language).
 */
export function parseWlan(text) {
  // Several adapters are separated by a blank line; take the first one that is connected (that has a signal).
  for (const block of String(text ?? '').split(/\r?\n[ \t]*\r?\n/)) {
    const rows = [];
    for (const line of block.split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i < 1) continue;
      rows.push({ label: line.slice(0, i).trim().toLowerCase(), value: line.slice(i + 1).trim() });
    }
    // "Signal" by name (English); otherwise the "NN%" row that sits right below two plain numbers (the rates). A network
    // called "95%" must not pass for the signal, so a bare "NN%" anywhere else does not count.
    let signalAt = rows.findIndex((r) => /^signal/.test(r.label) && PERCENT.test(r.value));
    if (signalAt < 0) {
      signalAt = rows.findIndex((r, i) => i >= 2 && PERCENT.test(r.value) && toNumber(rows[i - 1].value) !== null && toNumber(rows[i - 2].value) !== null);
    }
    if (signalAt < 0) continue;
    const signalPct = Math.min(100, Number(PERCENT.exec(rows[signalAt].value)[1]));
    let rxMbps = null;
    let txMbps = null;
    for (const r of rows) {
      if (/^receive rate/.test(r.label)) rxMbps = toNumber(r.value);
      else if (/^transmit rate/.test(r.label)) txMbps = toNumber(r.value);
    }
    if (rxMbps === null && txMbps === null) {
      // Labels in another language: the two plain-number rows directly before the signal are receive, then transmit
      // (when they are not both numbers, as on an old Windows with no rate lines, nothing is taken).
      const a = rows[signalAt - 2] && toNumber(rows[signalAt - 2].value);
      const b = rows[signalAt - 1] && toNumber(rows[signalAt - 1].value);
      if (a !== null && a !== undefined && b !== null && b !== undefined) {
        rxMbps = a;
        txMbps = b;
      }
    }
    return { signalPct, txMbps, rxMbps };
  }
  return null;
}

/** Idle and total CPU time of all cores, in the units os.cpus() reports. */
export function cpuTimes(cpus = os.cpus()) {
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  return { idle, total };
}

/** CPU use in percent (0-100, one decimal) between two cpuTimes() readings; null when no time passed. */
export function cpuPercent(prev, next) {
  const total = next.total - prev.total;
  if (!(total > 0)) return null;
  const busy = 100 * (1 - (next.idle - prev.idle) / total);
  return Math.round(Math.max(0, Math.min(100, busy)) * 10) / 10;
}

/** Runs `netsh wlan show interfaces` and returns the parsed Wi-Fi link (Windows only; null anywhere else or on any trouble). */
export function readWifi(platform = process.platform) {
  if (platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('netsh', ['wlan', 'show', 'interfaces'], { timeout: 5000, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024 }, (err, stdout) => {
      // A non-zero exit (service stopped, no permission) still prints a message; parseWlan finds no signal in it.
      resolve(parseWlan(err && !stdout ? '' : stdout));
    });
  });
}

/** One reading, as written to the file. */
export function snapshot({ prev, next, wifi, now = Date.now(), freeMem = os.freemem(), totalMem = os.totalmem() }) {
  return {
    at: now,
    cpuPct: cpuPercent(prev, next),
    freeMemMb: Math.round(freeMem / 1048576),
    totalMemMb: Math.round(totalMem / 1048576),
    wifi: wifi ?? null,
  };
}

/** Writes through a temporary file and a rename, so the app never reads half a file. */
export function writeStats(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

/**
 * Starts sampling: the first reading after `firstMs`, then every `intervalMs` (the CPU figure is the average over the time
 * since the previous reading). Does not keep the process alive. Returns { stop, tick } (tick = one reading now, for tests).
 */
export function startNetstats({ file, intervalMs = 45_000, firstMs = 5_000, log = () => {}, platform = process.platform, wifiReader = readWifi } = {}) {
  let prev = cpuTimes();
  let failed = false;
  const tick = async () => {
    try {
      const next = cpuTimes();
      const wifi = await wifiReader(platform);
      writeStats(file, snapshot({ prev, next, wifi }));
      prev = next;
      failed = false;
    } catch (err) {
      if (!failed) log('Connection readings could not be written:', String(err?.message ?? err).slice(0, 200));
      failed = true; // said once, not every time
    }
  };
  const first = setTimeout(() => void tick(), firstMs);
  const timer = setInterval(() => void tick(), intervalMs);
  first.unref?.();
  timer.unref?.();
  return { tick, stop: () => { clearTimeout(first); clearInterval(timer); } };
}
