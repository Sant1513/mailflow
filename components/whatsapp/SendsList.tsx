'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { PageHeader } from '@/components/ui/PageHeader';
import { ListPager } from '@/components/ui/ListPager';
import { SendBadge, TestTag } from '@/components/whatsapp/Badges';
import { LookupBox } from '@/components/whatsapp/LookupBox';
import { ResultBar } from '@/components/whatsapp/SendsResultBar';
import { waFetch, inr, ago, istShort } from '@/lib/whatsapp/client';
import { SEND_STATUS } from '@/lib/whatsapp/ui';
import type { listSends } from '@/lib/whatsapp/sends';

type SendsPage = Awaited<ReturnType<typeof listSends>>;
type Tests = 'show' | 'hide' | 'only';
interface CampaignOption {
  id: string;
  name: string;
}

const STATUS_OPTIONS = ['SENDING', 'SCHEDULED', 'PAUSED', 'COMPLETED', 'CANCELLED'] as const;

/** WhatsApp Sender home: every send under its name, with search, filters, a number look-up above and a pager under the table. */
export function SendsList() {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [status, setStatus] = useState('');
  const [tests, setTests] = useState<Tests>('show');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [data, setData] = useState<SendsPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  // The search waits until the typing pauses; any change of filter goes back to the first page.
  useEffect(() => {
    const t = setTimeout(() => { setDebouncedQ(q.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let alive = true;
    waFetch<{ campaigns: CampaignOption[] }>('/api/whatsapp/campaigns')
      .then((r) => { if (alive) setCampaigns(r.campaigns.map((c) => ({ id: c.id, name: c.name }))); })
      .catch(() => undefined); // the filter just stays empty; the list itself still works
    return () => { alive = false; };
  }, []);

  const load = useCallback(async (quiet = false) => {
    const mine = ++latest.current;
    if (!quiet) setLoading(true);
    const p = new URLSearchParams({ tests, page: String(page), pageSize: String(pageSize) });
    if (debouncedQ) p.set('q', debouncedQ);
    if (campaignId) p.set('campaignId', campaignId);
    if (status) p.set('status', status);
    try {
      const res = await waFetch<SendsPage>(`/api/whatsapp/sends?${p}`);
      if (mine !== latest.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (mine !== latest.current) return;
      if (!quiet) setError(err instanceof Error ? err.message : 'The sends could not be loaded.');
    } finally {
      if (mine === latest.current && !quiet) setLoading(false);
    }
  }, [debouncedQ, campaignId, status, tests, page, pageSize]);

  useEffect(() => { void load(); }, [load]);

  // While something on this page is sending, the numbers refresh by themselves (only while the tab is in front).
  const anySending = !!data?.sends.some((s) => s.status === 'SENDING');
  useEffect(() => {
    if (!anySending) return;
    const t = setInterval(() => { if (!document.hidden) void load(true); }, 10_000);
    return () => clearInterval(t);
  }, [anySending, load]);

  const filtered = !!(debouncedQ || campaignId || status || tests !== 'show');
  const reset = () => { setQ(''); setDebouncedQ(''); setCampaignId(''); setStatus(''); setTests('show'); setPage(1); };
  const pick = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        eyebrow="WhatsApp Sender"
        title="Sends"
        description="Every send, under the name you gave it. Find one by name, note or file, or look up a number to see everything it was sent."
        actions={<Link href="/whatsapp/send" className="btn-primary"><Plus className="h-4 w-4" aria-hidden /> New send</Link>}
      />

      <LookupBox />

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, note or file"
          aria-label="Search sends"
          className="w-full rounded border bg-background px-2 py-1.5 text-sm sm:w-72"
        />
        <select value={campaignId} onChange={(e) => pick(setCampaignId)(e.target.value)} className="rounded border bg-background px-2 py-1.5 text-sm" aria-label="Campaign">
          <option value="">All campaigns</option>
          {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={status} onChange={(e) => pick(setStatus)(e.target.value)} className="rounded border bg-background px-2 py-1.5 text-sm" aria-label="Status">
          <option value="">Any status</option>
          {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{SEND_STATUS[s]?.label ?? s}</option>)}
        </select>
        <select value={tests} onChange={(e) => pick(setTests)(e.target.value as Tests)} className="rounded border bg-background px-2 py-1.5 text-sm" aria-label="Test sends">
          <option value="show">Tests: show</option>
          <option value="hide">Tests: hide</option>
          <option value="only">Tests: only</option>
        </select>
        {filtered && <button type="button" onClick={reset} className="text-xs text-primary hover:underline">Clear filters</button>}
        {loading && data && <span className="text-xs text-faint" aria-live="polite">Updating…</span>}
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-primary" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => void load()} className="mt-2 font-medium underline">Try again</button>
        </div>
      ) : !data ? (
        <div className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">Loading the sends…</div>
      ) : data.sends.length === 0 ? (
        <div className="rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground">
          {filtered ? (
            <>
              <p>No send matches. Try a shorter name, or clear the filters.</p>
              <button type="button" onClick={reset} className="btn-secondary mt-3">Clear filters</button>
            </>
          ) : (
            <>
              <p className="font-medium text-foreground">No send yet</p>
              <p className="mt-1">A send is one named run of a campaign to a list of people. Your first one starts with a test to your own number.</p>
              <Link href="/whatsapp/send" className="btn-primary mt-4"><Plus className="h-4 w-4" aria-hidden /> Start a send</Link>
            </>
          )}
        </div>
      ) : (
        <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Send</th>
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">What happened</th>
                  <th className="px-3 py-2 text-right font-medium">People</th>
                  <th className="px-3 py-2 text-right font-medium">Cost, at most</th>
                  <th className="px-3 py-2 font-medium">Started by</th>
                  <th className="px-3 py-2 font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {data.sends.map((s) => (
                  <tr key={s.id} className="border-t border-border-subtle align-top">
                    <td className="px-3 py-3" style={{ minWidth: 200 }}>
                      <Link href={`/whatsapp/sends/${s.id}`} className="font-medium text-foreground hover:underline">{s.name}</Link>
                      {s.isTest && <> <TestTag /></>}
                      {(s.note || s.fileName) && (
                        <div className="mt-0.5 max-w-xs text-xs text-muted-foreground">
                          {s.note}
                          {s.note && s.fileName ? ' · ' : ''}
                          {s.fileName && <span className="text-faint">{s.fileName}</span>}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-muted-foreground">
                      {s.campaign ? <Link href={`/whatsapp/campaigns/${s.campaign.id}`} className="hover:underline">{s.campaign.name}</Link> : 'Mixed'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      <SendBadge status={s.status} title={s.banner ?? undefined} />
                      {s.status === 'SCHEDULED' && s.scheduledAt && <div className="mt-0.5 text-xs text-muted-foreground">for {istShort(s.scheduledAt)}</div>}
                    </td>
                    <td className="px-3 py-3"><ResultBar counts={s.counts} total={s.total} /></td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{s.total.toLocaleString('en-IN')}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{inr(s.estimatedCostInr)}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{s.by ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-muted-foreground" title={istShort(s.createdAt)}>{ago(s.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ListPager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} noun="sends" sizes={[25, 50, 100]} />
        </div>
      )}
    </div>
  );
}
