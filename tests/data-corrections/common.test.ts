import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GuardError, expectRows, loadBackup, newId, parseArgs, requireConfirm, resolveTarget, sha256, writeBackup, type Manifest } from '../../scripts/data-corrections/common';

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-test-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const base: Omit<Manifest, 'files'> = {
  correction: '1.11', scriptVersion: 't', createdAtUtc: '2026-12-14T00:00:00Z', database: { host: '127.0.0.1', port: '5513', name: 'mf_dc' },
  planHash: 'abc', counts: { events: 2 }, extra: {},
};

describe('parseArgs', () => {
  it('splits words, --name=value and bare flags', () => {
    expect(parseArgs(['1.11', 'apply', '--backup=C:/x y/z', '--force'])).toEqual({ words: ['1.11', 'apply'], flags: { backup: 'C:/x y/z', force: true } });
  });
});

describe('resolveTarget', () => {
  it('reads DC_DATABASE_URL, names the database, and never puts the password in the label', () => {
    const t = resolveTarget(parseArgs([]), { DC_DATABASE_URL: 'postgresql://user:s3cr%40t@127.0.0.1:5433/mailflow' });
    expect(t.label).toBe('127.0.0.1:5433/mailflow');
    expect(t.label).not.toContain('s3cr');
    expect(t.database).toBe('mailflow');
    expect(t.url).toContain('connection_limit=1');
    expect(t.url).toContain('application_name=mailflow-data-corrections');
  });

  it('builds the URL from a db.json without printing it', () => {
    const d = tmp();
    const f = path.join(d, 'db.json');
    fs.writeFileSync(f, JSON.stringify({ user: 'u', password: 'p@ss/word', database: 'mailflow' }));
    const t = resolveTarget(parseArgs([`--db-json=${f}`]), {});
    expect(t.port).toBe('5433');
    expect(new URL(t.url).password).toBe(encodeURIComponent('p@ss/word'));
    expect(t.label).toBe('127.0.0.1:5433/mailflow');
  });

  it('refuses to guess a database: nothing given, nothing connected', () => {
    expect(() => resolveTarget(parseArgs([]), {})).toThrow(GuardError);
    expect(() => resolveTarget(parseArgs([]), { DC_DATABASE_URL: 'mysql://x/y' })).toThrow(/postgresql/);
  });
});

describe('guards', () => {
  const target = resolveTarget(parseArgs([]), { DC_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/mailflow' });
  it('a write needs the database name typed in --confirm', () => {
    expect(() => requireConfirm(parseArgs([]), target)).toThrow(/--confirm=mailflow/);
    expect(() => requireConfirm(parseArgs(['--confirm=other']), target)).toThrow(GuardError);
    expect(() => requireConfirm(parseArgs(['--confirm=mailflow']), target)).not.toThrow();
  });

  it('the row-count guard passes on an exact match only', () => {
    expect(() => expectRows('x', 3, 3)).not.toThrow();
    expect(() => expectRows('x', 2, 3)).toThrow(/x: found 2, expected 3.*rolled back/);
    expect(() => expectRows('x', 4, 3)).toThrow(GuardError);
  });

  it('ids made by the scripts are unique and recognisable', () => {
    const ids = new Set(Array.from({ length: 500 }, () => newId()));
    expect(ids.size).toBe(500);
    expect([...ids].every((i) => i.startsWith('dc'))).toBe(true);
  });
});

describe('backup folder', () => {
  const lines = [JSON.stringify({ id: 'a', n: 1 }), JSON.stringify({ id: 'b', n: 2 })];

  it('round-trips, with checksums and row counts', () => {
    const dir = path.join(tmp(), 'bk');
    const m = writeBackup(dir, base, [{ name: 'T', table: 'T', lines }, { name: 'Empty', table: 'T', lines: [] }]);
    expect(m.files.T).toMatchObject({ rows: 2 });
    expect(m.files.Empty).toMatchObject({ rows: 0 });
    const b = loadBackup(dir, '1.11');
    expect(b.lines('T')).toEqual(lines);
    expect(b.lines('Empty')).toEqual([]);
    expect(fs.existsSync(`${dir}.partial`)).toBe(false);
  });

  it('refuses to overwrite an existing folder', () => {
    const dir = path.join(tmp(), 'bk');
    writeBackup(dir, base, []);
    expect(() => writeBackup(dir, base, [])).toThrow(/already exists/);
  });

  it('a changed file, a missing file, a wrong correction and a missing manifest are all refused', () => {
    const dir = path.join(tmp(), 'bk');
    writeBackup(dir, base, [{ name: 'T', table: 'T', lines }]);
    expect(() => loadBackup(dir, '1.12')).toThrow(/correction 1.11/);
    expect(() => loadBackup(path.join(dir, 'nope'), '1.11')).toThrow(/No backup here/);
    const copy = path.join(tmp(), 'copy');
    fs.cpSync(dir, copy, { recursive: true });
    fs.appendFileSync(path.join(copy, 'T.ndjson.gz'), Buffer.from([0]));
    expect(() => loadBackup(copy, '1.11')).toThrow(/checksum/);
    fs.rmSync(path.join(copy, 'T.ndjson.gz'));
    expect(() => loadBackup(copy, '1.11')).toThrow(/missing/);
  });

  it('sha256 is the plain hex digest', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
