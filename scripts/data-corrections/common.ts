/**
 * Shared pieces of the two production data corrections (package C of the dashboard audit):
 *   1.11  scanner-backfill.ts   flag historical machine opens, mark pre-4-Dec Recruiter opens "estimated"
 *   1.12  restore-signed.ts     put the signed document that was flipped to EXPIRED back to SIGNED
 *
 * Rules every command here follows (see README.md in this folder for the runbook):
 *  - It never connects anywhere by itself: the database comes from DC_DATABASE_URL or --db-json=<file>.
 *  - dry-run and backup run inside a READ ONLY, REPEATABLE READ transaction. The database itself refuses a write.
 *  - apply and rollback run in ONE transaction. Any guard that fails throws, and the transaction is rolled back.
 *  - apply and rollback need --confirm=<database name> (the name of the database being written to).
 *  - Nothing here prints a password, an email address or any other personal data.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Prisma, PrismaClient } from '@prisma/client';

export const SCRIPT_VERSION = '2026-12-14.1';

export type Tx = Prisma.TransactionClient;

/** A guard failed: nothing was (or will be) written. */
export class GuardError extends Error {}

// ───────────────────────────── arguments ─────────────────────────────

export interface Args {
  /** Positional words, e.g. ['1.11', 'dry-run']. */
  words: string[];
  /** --name=value (string) or --name (true). */
  flags: Record<string, string | true>;
}

export function parseArgs(argv: string[]): Args {
  const words: string[] = [];
  const flags: Record<string, string | true> = {};
  for (const a of argv) {
    if (!a.startsWith('--')) { words.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq === -1) flags[a.slice(2)] = true;
    else flags[a.slice(2, eq)] = a.slice(eq + 1);
  }
  return { words, flags };
}

export function strFlag(args: Args, name: string): string | undefined {
  const v = args.flags[name];
  return typeof v === 'string' ? v : undefined;
}

export function intFlag(args: Args, name: string): number | undefined {
  const v = strFlag(args, name);
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new GuardError(`--${name} must be a whole number, got "${v}"`);
  return Number(v);
}

// ───────────────────────────── database ─────────────────────────────

export interface Target {
  url: string;
  host: string;
  port: string;
  database: string;
  /** "127.0.0.1:5433/name" — safe to print, no credentials. */
  label: string;
}

/**
 * The database to work on. DC_DATABASE_URL (a postgresql:// URL), or --db-json=<file> with
 * { user, password, database } as the laptop server keeps it in mailflow-data/db.json
 * (host 127.0.0.1, port 5433 unless --host / --port say otherwise). Credentials are never printed.
 */
export function resolveTarget(args: Args, env: Record<string, string | undefined> = process.env): Target {
  let raw = env.DC_DATABASE_URL;
  const dbJson = strFlag(args, 'db-json');
  if (!raw && dbJson) {
    const j = JSON.parse(fs.readFileSync(dbJson, 'utf8')) as { user?: string; password?: string; database?: string };
    if (!j.user || !j.password || !j.database) throw new GuardError(`${dbJson} must hold user, password and database`);
    raw = `postgresql://${encodeURIComponent(j.user)}:${encodeURIComponent(j.password)}@${strFlag(args, 'host') ?? '127.0.0.1'}:${strFlag(args, 'port') ?? '5433'}/${encodeURIComponent(j.database)}`;
  }
  if (!raw) throw new GuardError('No database given: set DC_DATABASE_URL or pass --db-json=<path to db.json>.');
  const u = new URL(raw);
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') throw new GuardError('The database URL must start with postgresql://');
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  // One connection, patient; named so it is easy to spot in pg_stat_activity.
  u.searchParams.set('connection_limit', '1');
  u.searchParams.set('pool_timeout', '60');
  u.searchParams.set('connect_timeout', '20');
  u.searchParams.set('application_name', 'mailflow-data-corrections');
  return { url: u.toString(), host: u.hostname, port: u.port || '5432', database, label: `${u.hostname}:${u.port || '5432'}/${database}` };
}

export function connect(target: Target): PrismaClient {
  return new PrismaClient({ datasources: { db: { url: target.url } }, log: ['error'] });
}

/** Everything inside can only read: the database rejects any write. One snapshot for the whole read. */
export async function readOnly<T>(prisma: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '120s'`);
      return fn(tx);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 30_000, timeout: 300_000 },
  );
}

/** One writing transaction. Throwing anything inside rolls everything back. */
export async function writeTx<T>(prisma: PrismaClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '10s'`);
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '120s'`);
      return fn(tx);
    },
    { maxWait: 30_000, timeout: 300_000 },
  );
}

export async function currentDatabase(tx: Tx): Promise<string> {
  const r = await tx.$queryRawUnsafe<{ d: string }[]>('SELECT current_database() AS d');
  return r[0]!.d;
}

/** apply / rollback only run when the operator typed the name of the database they mean to write to. */
export function requireConfirm(args: Args, target: Target): void {
  const given = strFlag(args, 'confirm');
  if (given !== target.database) {
    throw new GuardError(`Refusing to write: pass --confirm=${target.database} (the database this run would change, ${target.label}).`);
  }
}

export async function columnExists(tx: Tx, table: string, column: string): Promise<boolean> {
  const r = await tx.$queryRawUnsafe<unknown[]>(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    table,
    column,
  );
  return r.length > 0;
}

/** Throws unless `got` equals `expected` (rows touched by a write, rows found by a check). The core of every row-count guard. */
export function expectRows(what: string, got: number, expected: number): void {
  if (got !== expected) throw new GuardError(`Row-count guard: ${what}: found ${got}, expected ${expected}. Nothing was written (transaction rolled back).`);
}

/** Ids for rows this script inserts (audit rows, history rows); the "dc" prefix makes them easy to find. */
export function newId(): string {
  return `dc${Date.now().toString(36)}${randomBytes(9).toString('hex')}`;
}

export const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

export const fmt = (n: number): string => n.toLocaleString('en-US');

// ───────────────────────────── backup files ─────────────────────────────

export interface FileEntry { table: string; rows: number; sha256: string }

export interface Manifest {
  correction: '1.11' | '1.12';
  scriptVersion: string;
  createdAtUtc: string;
  database: { host: string; port: string; name: string };
  /** Hash of exactly what apply is going to change; apply recomputes it and aborts if it differs. */
  planHash: string;
  counts: Record<string, number>;
  files: Record<string, FileEntry>;
  /** Free-form facts the rollback needs (e.g. the cut-off used). */
  extra: Record<string, unknown>;
}

const gz = (lines: string[]): Buffer => zlib.gzipSync(Buffer.from(lines.length ? `${lines.join('\n')}\n` : '', 'utf8'));
const ungz = (file: string): string[] => {
  const text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
  return text.split('\n').filter((l) => l.length > 0);
};

/** Full rows of `ids` from `table`, as JSON text, one per line (row_to_json: every column, exact values). */
export async function dumpRows(tx: Tx, table: 'EmailTrackingEvent' | 'RecruiterBlast' | 'SigningRequest' | 'Record', ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await tx.$queryRawUnsafe<{ j: string }[]>(`SELECT row_to_json(t)::text AS j FROM "${table}" t WHERE t.id = ANY($1::text[]) ORDER BY t.id`, ids);
  return r.map((x) => x.j);
}

/**
 * Writes <dir>/manifest.json and one <name>.ndjson.gz per file. The folder appears under its final
 * name only when complete (written to <dir>.partial first). Refuses an existing folder.
 */
export function writeBackup(dir: string, manifest: Omit<Manifest, 'files'>, files: { name: string; table: string; lines: string[] }[]): Manifest {
  if (fs.existsSync(dir)) throw new GuardError(`${dir} already exists: pick a new folder for a new backup.`);
  const tmp = `${dir}.partial`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const entries: Record<string, FileEntry> = {};
  for (const f of files) {
    const buf = gz(f.lines);
    fs.writeFileSync(path.join(tmp, `${f.name}.ndjson.gz`), buf);
    entries[f.name] = { table: f.table, rows: f.lines.length, sha256: sha256(buf) };
  }
  const full: Manifest = { ...manifest, files: entries };
  fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(full, null, 2));
  fs.renameSync(tmp, dir);
  return full;
}

export interface LoadedBackup { dir: string; manifest: Manifest; lines(name: string): string[] }

/** Reads a backup folder and proves every file is intact (hash and row count) before anything relies on it. */
export function loadBackup(dir: string, correction: Manifest['correction']): LoadedBackup {
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) throw new GuardError(`No backup here: ${mf} is missing. Run the backup command first.`);
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8')) as Manifest;
  if (manifest.correction !== correction) throw new GuardError(`This backup is for correction ${manifest.correction}, not ${correction}.`);
  for (const [name, e] of Object.entries(manifest.files)) {
    const file = path.join(dir, `${name}.ndjson.gz`);
    if (!fs.existsSync(file)) throw new GuardError(`Backup file ${name}.ndjson.gz is missing.`);
    if (sha256(fs.readFileSync(file)) !== e.sha256) throw new GuardError(`Backup file ${name}.ndjson.gz does not match its checksum: do not use this backup.`);
    if (ungz(file).length !== e.rows) throw new GuardError(`Backup file ${name}.ndjson.gz holds a different number of rows than recorded.`);
  }
  return { dir, manifest, lines: (name) => ungz(path.join(dir, `${name}.ndjson.gz`)) };
}

export function writeJson(dir: string, name: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2));
}

export function readJson<T>(dir: string, name: string): T | null {
  const f = path.join(dir, name);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as T) : null;
}

/** The backup's database must be the one being written to (a backup of another database is no backup). */
export function checkSameDatabase(m: Manifest, target: Target): void {
  if (m.database.name !== target.database || m.database.port !== target.port || m.database.host !== target.host) {
    throw new GuardError(`The backup was taken from ${m.database.host}:${m.database.port}/${m.database.name}, this run points at ${target.label}.`);
  }
}

/** Inserts one AuditLog row (who: nobody, it is a script). The Audit page shows it like any other. */
export async function insertAudit(tx: Tx, row: { organizationId: string; action: string; targetType?: string | null; targetId?: string | null; metadata: unknown }): Promise<string> {
  const id = newId();
  const n = await tx.$executeRawUnsafe(
    `INSERT INTO "AuditLog" (id, "organizationId", action, "targetType", "targetId", metadata, "createdAt") VALUES ($1, $2, $3, $4, $5, $6::jsonb, (now() AT TIME ZONE 'UTC'))`,
    id,
    row.organizationId,
    row.action,
    row.targetType ?? null,
    row.targetId ?? null,
    JSON.stringify(row.metadata),
  );
  expectRows('AuditLog insert', n, 1);
  return id;
}
