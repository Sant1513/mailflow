import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { cpuPercent, cpuTimes, parseWlan, snapshot, startNetstats, writeStats } from '../../laptop-server/netstats.mjs';

// Sample `netsh wlan show interfaces` output (made-up names and addresses). The network is called "95%" on purpose:
// the parser must read the Signal line, not anything that merely looks like a percentage.
const CONNECTED_EN = [
  'There is 1 interface on the system:',
  '',
  '    Name                   : Wi-Fi',
  '    Description            : Intel(R) Wi-Fi 6 AX201 160MHz',
  '    GUID                   : 11111111-2222-3333-4444-555555555555',
  '    Physical address       : aa:bb:cc:dd:ee:ff',
  '    Interface type         : Primary',
  '    State                  : connected',
  '    SSID                   : 95%',
  '    BSSID                  : 11:22:33:44:55:66',
  '    Network type           : Infrastructure',
  '    Radio type             : 802.11ax',
  '    Authentication         : WPA2-Personal',
  '    Cipher                 : CCMP',
  '    Connection mode        : Auto Connect',
  '    Band                   : 5 GHz',
  '    Channel                : 44',
  '    Receive rate (Mbps)    : 286.7',
  '    Transmit rate (Mbps)   : 243.7',
  '    Signal                 : 78%',
  '    Profile                : 95%',
  '',
  '    Hosted network status  : Not available',
  '',
].join('\r\n');

const DISCONNECTED_EN = [
  'There is 1 interface on the system:',
  '',
  '    Name                   : Wi-Fi',
  '    Description            : Intel(R) Wi-Fi 6 AX201 160MHz',
  '    GUID                   : 11111111-2222-3333-4444-555555555555',
  '    Physical address       : aa:bb:cc:dd:ee:ff',
  '    Interface type         : Primary',
  '    State                  : disconnected',
  '    Radio status           : Hardware On',
  '                             Software On',
  '',
  '    Hosted network status  : Not available',
  '',
].join('\r\n');

describe('parseWlan (netsh wlan show interfaces)', () => {
  it('reads the signal and the two link rates of a connected adapter, as numbers only', () => {
    const wifi = parseWlan(CONNECTED_EN);
    expect(wifi).toEqual({ signalPct: 78, rxMbps: 286.7, txMbps: 243.7 });
    // Nothing else comes out: no network name, no addresses.
    expect(Object.keys(wifi).sort()).toEqual(['rxMbps', 'signalPct', 'txMbps']);
    expect(JSON.stringify(wifi)).not.toMatch(/95%|aa:bb|11:22|Wi-Fi 6/);
  });

  it('returns null for an adapter that is not connected', () => {
    expect(parseWlan(DISCONNECTED_EN)).toBeNull();
  });

  it('returns null with no adapter, a stopped Wi-Fi service, a location-permission message, or nothing at all', () => {
    expect(parseWlan('There is no wireless interface on the system.\r\n')).toBeNull();
    expect(parseWlan('The Wireless AutoConfig Service (wlansvc) is not running.')).toBeNull();
    expect(parseWlan('Network shell commands need location permission to access WLAN information. Turn on Location services on the Settings app > Privacy & security > Location.')).toBeNull();
    expect(parseWlan('')).toBeNull();
    expect(parseWlan(undefined)).toBeNull();
  });

  it('skips a disconnected adapter and uses the connected one when there are two', () => {
    const two = DISCONNECTED_EN.replace('There is 1 interface', 'There are 2 interfaces') + '\r\n' + CONNECTED_EN.split('\r\n').slice(2).join('\r\n');
    expect(parseWlan(two)).toEqual({ signalPct: 78, rxMbps: 286.7, txMbps: 243.7 });
  });

  it('copes with a language other than English (rates found by position, decimal comma)', () => {
    const german = [
      'Auf dem System sind 1 Schnittstellen vorhanden:',
      '',
      '    Name                   : WLAN',
      '    Beschreibung           : Intel(R) Wi-Fi 6 AX201 160MHz',
      '    Physische Adresse      : aa:bb:cc:dd:ee:ff',
      '    Status                 : Verbunden',
      '    SSID                   : Heimnetz',
      '    BSSID                  : 11:22:33:44:55:66',
      '    Kanal                  : 36',
      '    Empfangsrate (MBit/s)  : 433,3',
      '    Übertragungsrate (MBit/s) : 351',
      '    Signal                 : 64%',
      '    Profil                 : Heimnetz',
    ].join('\r\n');
    expect(parseWlan(german)).toEqual({ signalPct: 64, rxMbps: 433.3, txMbps: 351 });
    // and with no word of English at all, even for the signal
    const russian = ['    Имя                    : Wi-Fi', '    SSID                   : 80%', '    Канал                  : 40', '    Скорость приёма (Мбит/с) : 866.7', '    Скорость передачи (Мбит/с) : 650', '    Уровень сигнала        : 71%'].join('\n');
    expect(parseWlan(russian)).toEqual({ signalPct: 71, rxMbps: 866.7, txMbps: 650 });
  });

  it('keeps the signal even when an old Windows prints no rate lines', () => {
    const old = ['    State                  : connected', '    SSID                   : x', '    Channel                : 6', '    Radio type             : 802.11n', '    Signal                 : 55%'].join('\r\n');
    expect(parseWlan(old)).toEqual({ signalPct: 55, rxMbps: null, txMbps: null });
  });
});

describe('CPU and memory readings', () => {
  const cores = (idle: number, busy: number) => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }, { times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }];

  it('turns two readings of the cores into a percentage', () => {
    const a = cpuTimes(cores(1000, 1000));
    const b = cpuTimes(cores(1750, 1250)); // each core: 750 more idle, 250 more busy -> a quarter busy
    expect(cpuPercent(a, b)).toBe(25);
    expect(cpuPercent(a, cpuTimes(cores(1000, 2000)))).toBe(100);
    expect(cpuPercent(a, a)).toBeNull(); // no time passed
  });

  it('builds the snapshot that is written to the file', () => {
    const prev = cpuTimes(cores(0, 0));
    const next = cpuTimes(cores(900, 100));
    const s = snapshot({ prev, next, wifi: { signalPct: 70, txMbps: 100, rxMbps: 200 }, now: 1234, freeMem: 4 * 1073741824, totalMem: 16 * 1073741824 });
    expect(s).toEqual({ at: 1234, cpuPct: 10, freeMemMb: 4096, totalMemMb: 16384, wifi: { signalPct: 70, txMbps: 100, rxMbps: 200 } });
    expect(snapshot({ prev, next, wifi: undefined, now: 1, freeMem: 0, totalMem: 0 }).wifi).toBeNull();
  });
});

describe('the sampler writes its file', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-netstats-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes the file in one piece and replaces it on the next reading', () => {
    const file = path.join(dir, 'netstats.json');
    writeStats(file, { at: 1, cpuPct: 5 });
    writeStats(file, { at: 2, cpuPct: 6 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ at: 2, cpuPct: 6 });
    expect(fs.readdirSync(dir)).toEqual(['netstats.json']); // no temporary file left behind
  });

  it('one tick writes cpu, memory and the Wi-Fi reading; no Wi-Fi reading leaves it null', async () => {
    const file = path.join(dir, 'netstats.json');
    const sampler = startNetstats({ file, intervalMs: 3_600_000, firstMs: 3_600_000, wifiReader: async () => ({ signalPct: 66, txMbps: 150, rxMbps: 300 }) });
    await sampler.tick();
    const withWifi = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(withWifi.wifi).toEqual({ signalPct: 66, txMbps: 150, rxMbps: 300 });
    expect(withWifi.freeMemMb).toBeGreaterThan(0);
    expect(typeof withWifi.at).toBe('number');
    sampler.stop();

    const wired = startNetstats({ file, intervalMs: 3_600_000, firstMs: 3_600_000, wifiReader: async () => null });
    await wired.tick();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).wifi).toBeNull();
    wired.stop();
  });

  it('says once, and keeps going, when the file cannot be written', async () => {
    const lines: string[] = [];
    const sampler = startNetstats({ file: path.join(dir, 'no', 'such', 'folder', 'x.json'), intervalMs: 3_600_000, firstMs: 3_600_000, log: (...p: string[]) => lines.push(p.join(' ')), wifiReader: async () => null });
    await sampler.tick();
    await sampler.tick();
    expect(lines).toHaveLength(1);
    sampler.stop();
  });
});
