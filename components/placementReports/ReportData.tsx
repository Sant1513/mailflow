'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

interface Upload {
  id: string;
  asOf: string;
  rows: number;
  sizeBytes: number;
  createdAt: string;
  uploadedBy: string | null;
}
interface Source {
  spreadsheetId: string;
  spreadsheetTitle: string;
  accountEmail: string | null;
  connectedAt: string;
  lastRefreshAt: string | null;
  lastError: string | null;
}
interface ReportInfo {
  slug: string;
  name: string;
  description: string;
  kind: 'sheet' | 'metabase';
  metabase: { configured: boolean; host: string | null; file: { savedAt: string; bytes: number } | null; filePath: string; lastError: string | null } | null;
  source: Source | null;
  history: Upload[];
}
interface Account {
  id: string;
  email: string;
  owner: string;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const btn = 'rounded-full border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-elevated disabled:opacity-60';
const primary = 'rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-60';

/** One card per report: its connected Google Sheet, a refresh button, the history import, and a manual upload as a fallback. */
export function ReportData({ reports, accounts }: { reports: ReportInfo[]; accounts: Account[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [account, setAccount] = useState(accounts[0]?.id ?? '');
  const file = useRef<Record<string, HTMLInputElement | null>>({});
  const hist = useRef<Record<string, HTMLInputElement | null>>({});

  async function call(key: string, path: string, init: RequestInit, ok: (json: Record<string, any>) => string) {
    setBusy(key);
    const res = await fetch(path, init).catch(() => null);
    setBusy(null);
    const json = (await res?.json().catch(() => ({}))) ?? {};
    if (!res?.ok || json.refresh?.ok === false || json.ok === false) {
      toast.error(json.error ?? json.refresh?.error ?? 'That did not work');
      router.refresh();
      return;
    }
    toast.success(ok(json));
    router.refresh();
  }
  const json = { 'Content-Type': 'application/json' };

  return (
    <div className="space-y-4">
      {reports.map((r) => {
        const s = r.source;
        const now = r.history[0];
        return (
          <section key={r.slug} className="panel space-y-5 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-heading text-lg font-bold text-foreground">{r.name}</h2>
                <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{r.description}</p>
                <p className="mt-2 text-sm">
                  {now ? (
                    <>
                      Showing data as of <b>{day(now.asOf)}</b>: {now.rows.toLocaleString('en-IN')} students, stored {when(now.createdAt)}
                      {now.uploadedBy ? ` (uploaded by ${now.uploadedBy})` : s ? ' (read from the sheet)' : r.metabase ? ' (read from Metabase)' : ''}.
                    </>
                  ) : (
                    'No data yet: the report shows nothing until the sheet is connected or a file is uploaded.'
                  )}
                </p>
              </div>
              <a href={`/placement-reports/${r.slug}`} className={btn}>
                Open report
              </a>
            </div>

            {r.metabase && (
              <div className="space-y-3 rounded-lg border border-border-subtle p-4">
                <h3 className="text-sm font-semibold text-foreground">Metabase</h3>
                {r.metabase.configured || r.metabase.file ? (
                  <>
                    {r.metabase.configured ? (
                      <p className="text-sm">
                        Reading the <b>Etl Placement User</b> table from <b>{r.metabase.host}</b> with the API key kept on the server (read only). It refreshes by itself every 30 minutes, and when someone presses Refresh in the report.
                      </p>
                    ) : (
                      <p className="text-sm">
                        Reading the downloaded file <code>{r.metabase.filePath}</code>, saved {r.metabase.file ? when(r.metabase.file.savedAt) : ''}. MailFlow checks for a newer file every 30 minutes and when someone presses Refresh, and reads it only when it is newer than the data it shows.
                      </p>
                    )}
                    {r.metabase.lastError && <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">The last read failed: {r.metabase.lastError} The report still shows the data it had.</p>}
                    <button type="button" disabled={busy === `${r.slug}:refresh`} className={primary} onClick={() => call(`${r.slug}:refresh`, `/api/placement-reports/${r.slug}/refresh`, { method: 'POST' }, (j) => (j.skipped === 'fresh' ? 'Already read in the last two minutes' : `Read from Metabase: ${j.students?.toLocaleString('en-IN') ?? ''} episodes`))}>
                      {busy === `${r.slug}:refresh` ? 'Reading…' : 'Refresh now'}
                    </button>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No data source yet. Save the JSON download of the Etl Placement User table as <code>{r.metabase.filePath}</code> on the server and MailFlow reads it within 30 minutes. Or set up an API key: in Metabase open Admin, Authentication, API keys, create a key
                    that can view the table, and put it on the server as <code>METABASE_API_KEY</code> with the address as <code>METABASE_URL</code> (https).
                  </p>
                )}
              </div>
            )}

            {r.kind === 'sheet' && (
            <div className="space-y-3 rounded-lg border border-border-subtle p-4">
              <h3 className="text-sm font-semibold text-foreground">Google Sheet</h3>
              {s ? (
                <>
                  <p className="text-sm">
                    <a className="font-medium text-primary hover:underline" href={`https://docs.google.com/spreadsheets/d/${s.spreadsheetId}`} target="_blank" rel="noreferrer">
                      {s.spreadsheetTitle || s.spreadsheetId}
                    </a>{' '}
                    read through <b>{s.accountEmail ?? 'a Google account that is no longer connected'}</b>.{' '}
                    {s.lastRefreshAt ? <>Last read {when(s.lastRefreshAt)}.</> : 'Not read yet.'}
                  </p>
                  {s.lastError && <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">The last read failed: {s.lastError} The report still shows the data it had.</p>}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy === `${r.slug}:refresh`} className={primary} onClick={() => call(`${r.slug}:refresh`, `/api/placement-reports/${r.slug}/refresh`, { method: 'POST' }, (j) => (j.skipped === 'fresh' ? 'Already read in the last two minutes' : `Read from the sheet: ${j.students?.toLocaleString('en-IN') ?? ''} students`))}>
                      {busy === `${r.slug}:refresh` ? 'Reading…' : 'Refresh now'}
                    </button>
                    <button type="button" disabled={!!busy} className={btn} onClick={() => confirm('Disconnect the sheet? The report keeps the data it has but stops refreshing.') && call(`${r.slug}:off`, `/api/placement-reports/${r.slug}/source`, { method: 'DELETE' }, () => 'Sheet disconnected')}>
                      Disconnect
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">Paste the link of the placement sheet and pick the Google account MailFlow should read it with. That account must be able to open the sheet. MailFlow only reads it.</p>
                  {accounts.length === 0 ? (
                    <p className="text-sm">
                      No connected Google account has Sheets access yet.{' '}
                      <a className="font-medium text-primary hover:underline" href="/api/gmail/connect?with=sheets&return=/placement-reports/data">
                        Connect Google Sheets
                      </a>
                      , sign in with the account that can open the sheet, then come back here.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-[18rem] flex-1 text-sm">
                        <span className="mb-1 block text-xs text-muted-foreground">Sheet link</span>
                        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" className="w-full rounded-md border border-border bg-background px-3 py-2" />
                      </label>
                      <label className="text-sm">
                        <span className="mb-1 block text-xs text-muted-foreground">Read with</span>
                        <select value={account} onChange={(e) => setAccount(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2">
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.email}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button type="button" disabled={!url.trim() || !account || !!busy} className={primary} onClick={() => call(`${r.slug}:on`, `/api/placement-reports/${r.slug}/source`, { method: 'POST', headers: json, body: JSON.stringify({ url, accountId: account }) }, (j) => `Connected and read: ${j.refresh?.students?.toLocaleString('en-IN') ?? ''} students`)}>
                        {busy === `${r.slug}:on` ? 'Connecting…' : 'Connect and read'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
            )}

            <details className="rounded-lg border border-border-subtle p-4 text-sm">
              <summary className="cursor-pointer font-semibold text-foreground">Advanced: history and manual upload</summary>
              <div className="mt-3 space-y-4">
                {r.kind === 'sheet' && (
                <div>
                  <p className="text-muted-foreground">
                    The 7 and 14-day windows, the weekly trend and the risk-tier changes compare one day with another, so MailFlow stores a small record of every day from the day it first reads the sheet. To have them from the start, import the past
                    days kept before (one or more history files).
                  </p>
                  <button type="button" disabled={!!busy} className={`${btn} mt-2`} onClick={() => hist.current[r.slug]?.click()}>
                    {busy === `${r.slug}:hist` ? 'Importing…' : 'Import history files'}
                  </button>
                  <input
                    ref={(el) => { hist.current[r.slug] = el; }}
                    type="file"
                    multiple
                    accept="application/json,.json"
                    className="hidden"
                    onChange={async (e) => {
                      const files = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      for (const f of files) await call(`${r.slug}:hist`, `/api/placement-reports/${r.slug}/history`, { method: 'POST', headers: json, body: await f.text() }, (j) => `${f.name}: ${j.imported} days imported`);
                    }}
                  />
                </div>
                )}
                <div>
                  <p className="text-muted-foreground">If the source cannot be read, a data file can be uploaded by hand instead. It is checked first and shown at once.</p>
                  <button type="button" disabled={!!busy} className={`${btn} mt-2`} onClick={() => file.current[r.slug]?.click()}>
                    {busy === `${r.slug}:file` ? 'Uploading…' : 'Upload a data file'}
                  </button>
                  <input
                    ref={(el) => { file.current[r.slug] = el; }}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) await call(`${r.slug}:file`, `/api/placement-reports/${r.slug}/data`, { method: 'POST', headers: json, body: await f.text() }, (j) => `Uploaded: ${j.rows.toLocaleString('en-IN')} students, data as of ${day(j.asOf)}`);
                    }}
                  />
                </div>
              </div>
            </details>

            {r.history.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-4">Data as of</th>
                      <th className="py-2 pr-4">Students</th>
                      <th className="py-2 pr-4">Size</th>
                      <th className="py-2 pr-4">Stored</th>
                      <th className="py-2 pr-4">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.history.map((h, i) => (
                      <tr key={h.id} className="border-t border-border-subtle">
                        <td className="py-2 pr-4">
                          {day(h.asOf)}
                          {i === 0 && <span className="ml-2 rounded-full bg-elevated px-2 py-0.5 text-xs">Showing</span>}
                        </td>
                        <td className="py-2 pr-4">{h.rows.toLocaleString('en-IN')}</td>
                        <td className="py-2 pr-4">{size(h.sizeBytes)}</td>
                        <td className="py-2 pr-4">{when(h.createdAt)}</td>
                        <td className="py-2 pr-4">{h.uploadedBy ? `Uploaded by ${h.uploadedBy}` : (r.kind === 'metabase' ? 'Read from Metabase' : 'Read from the sheet')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
