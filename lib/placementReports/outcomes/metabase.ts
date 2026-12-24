import { OUTCOME_COLUMNS, OUTCOME_REQUIRED, type OutcomeRow } from '@/lib/placementReports/outcomes/build';
import { PlacementReportError } from '@/lib/placementReports/errors';

/**
 * Reads the "Etl Placement User" table from the company's Metabase, read-only, with an API key kept on the server (never in the browser, the
 * database or the report). Set in the server's environment:
 *   METABASE_URL       https://metabase.example.com
 *   METABASE_API_KEY   a key from Metabase > Admin > Authentication > API keys (a group that can only view that table is enough)
 *   METABASE_ETL_USER_TABLE_ID  (optional, default 28653)   METABASE_DATABASE_ID  (optional, default 34)
 *   METABASE_ORGANIZATION_ID    (optional; needed only when the system holds more than one company)
 */
export interface MetabaseConfig {
  baseUrl: string;
  apiKey: string;
  tableId: number;
  databaseId: number;
}

export function metabaseConfig(env: Record<string, string | undefined> = process.env): MetabaseConfig | null {
  const url = env.METABASE_URL?.trim().replace(/\/+$/, '');
  const apiKey = env.METABASE_API_KEY?.trim();
  if (!url || !apiKey) return null;
  if (!/^https:\/\//i.test(url)) return null; // the key is only ever sent over https
  return { baseUrl: url, apiKey, tableId: Number(env.METABASE_ETL_USER_TABLE_ID) || 28653, databaseId: Number(env.METABASE_DATABASE_ID) || 34 };
}

interface MetaField {
  id: number;
  name: string;
  display_name: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_]+/g, '');
const TIMEOUT_MS = 50_000;

async function call(cfg: MetabaseConfig, path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.baseUrl}${path}`, { ...init, headers: { 'x-api-key': cfg.apiKey, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error', cache: 'no-store' });
  } catch {
    throw new PlacementReportError('Metabase did not answer in time. The report still shows the data it had.', 502);
  }
  if (res.status === 401 || res.status === 403) throw new PlacementReportError('Metabase refused the API key. Check that the key is valid and can view the table.', 502);
  if (!res.ok) throw new PlacementReportError(`Metabase answered with an error (${res.status}).`, 502);
  return res.json().catch(() => {
    throw new PlacementReportError('Metabase sent an answer that could not be read.', 502);
  });
}

/** The table's rows, one object per row keyed by column display name, with only the columns the report needs (no email, mobile or links). */
export async function readEtlPlacementUser(cfg: MetabaseConfig, fetchImpl: typeof fetch = fetch): Promise<OutcomeRow[]> {
  const meta = (await call(cfg, `/api/table/${cfg.tableId}/query_metadata`, { method: 'GET' }, fetchImpl)) as { fields?: MetaField[] };
  const fields = meta.fields ?? [];
  const wanted = new Set<string>(OUTCOME_COLUMNS.map(norm));
  const picked = fields.filter((f) => wanted.has(norm(f.display_name)) || wanted.has(norm(f.name)));
  const missing = OUTCOME_REQUIRED.filter((c) => !picked.some((f) => norm(f.display_name) === norm(c) || norm(f.name) === norm(c)));
  if (missing.length) throw new PlacementReportError(`The Metabase table has no column named ${missing.map((c) => `"${c}"`).join(', ')}.`, 502);
  const query = { database: cfg.databaseId, type: 'query', query: { 'source-table': cfg.tableId, fields: picked.map((f) => ['field', f.id, null]) } };
  const rows = await call(cfg, '/api/dataset/json', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `query=${encodeURIComponent(JSON.stringify(query))}` }, fetchImpl);
  if (!Array.isArray(rows)) {
    const why = rows && typeof rows === 'object' && typeof (rows as { error?: unknown }).error === 'string' ? ` (${String((rows as { error: string }).error).slice(0, 160)})` : '';
    throw new PlacementReportError(`Metabase could not run the query${why}.`, 502);
  }
  return rows as OutcomeRow[];
}
