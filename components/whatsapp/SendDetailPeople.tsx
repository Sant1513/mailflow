'use client';

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { ListPager } from '@/components/ui/ListPager';
import { RecipientBadge } from '@/components/whatsapp/Badges';
import { Bubble, FormattedText } from '@/components/whatsapp/Bubble';
import { handedOf, waitingOf } from '@/components/whatsapp/SendsResultBar';
import { waFetch, istShort } from '@/lib/whatsapp/client';
import type { listRecipients, SendCounts } from '@/lib/whatsapp/sends';

type Recipients = NonNullable<Awaited<ReturnType<typeof listRecipients>>>;
export type PersonRow = Recipients['recipients'][number];
export type PeopleFilter = 'all' | 'waiting' | 'handed' | 'failed' | 'skipped' | 'check';

/** What each reason code means, in words for the person using the page. */
export const REASON_WORDS: Record<string, string> = {
  BAD_PHONE: 'Phone number not usable',
  MISSING_FIELD: 'A value was missing',
  DUPLICATE: 'Same number twice in the list',
  RECENT: 'Same message already sent',
  OPTED_OUT: 'Opted out',
  NO_CAMPAIGN: 'No campaign for the row',
  CANCELLED: 'Send was cancelled',
  REFUSED: 'AiSensy refused the data',
  PROVIDER: 'AiSensy had a problem',
  DELIVERY: 'WhatsApp could not deliver it',
  UNCERTAIN: 'Not sure if it went',
  OTHER: 'Another reason',
};

/** "6:03 PM" in Indian time: the clock shown inside the bubble. */
function clockIst(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).format(d).toUpperCase();
}

const captionFor = (status: string) =>
  status === 'QUEUED' || status === 'SENDING' ? 'The message that will be sent'
  : status === 'ACCEPTED' || status === 'DELIVERED' || status === 'READ' ? 'The message that was sent'
  : status === 'UNCERTAIN' ? 'The message that may have been sent'
  : 'The message that would have been sent';

/**
 * The People table of one send: filter tabs with counts, search, a pager. A click on a row opens the exact message (in a WhatsApp bubble); a
 * "Check needed" row can be sent again from here. The table refreshes itself when the send's numbers change (`refreshKey`).
 */
export function PeopleTable({
  sendId,
  counts,
  total,
  refreshKey,
  filter,
  onFilter,
  onSendAgain,
  busy,
  toolbar,
}: {
  sendId: string;
  counts: SendCounts;
  total: number;
  refreshKey: string;
  filter: PeopleFilter;
  onFilter: (f: PeopleFilter) => void;
  onSendAgain: (row: PersonRow) => void;
  busy: boolean;
  toolbar?: ReactNode;
}) {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [pageSize, setPageSize] = useState(50);
  // The page belongs to one combination of filter + search + size: any change of those starts again at page 1 without a second request.
  const key = `${filter}|${debouncedQ}|${pageSize}`;
  const [pg, setPg] = useState({ key: '', page: 1 });
  const page = pg.key === key ? pg.page : 1;
  const setPage = (p: number) => setPg({ key, page: p });

  const [data, setData] = useState<Recipients | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const seq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async (quiet: boolean) => {
    const mine = ++seq.current;
    if (!quiet) setLoading(true);
    const p = new URLSearchParams({ filter, page: String(page), pageSize: String(pageSize) });
    if (debouncedQ) p.set('q', debouncedQ);
    try {
      const res = await waFetch<Recipients>(`/api/whatsapp/sends/${sendId}/recipients?${p}`);
      if (mine !== seq.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (mine !== seq.current) return;
      if (!quiet) setError(err instanceof Error ? err.message : 'The people could not be loaded.');
    } finally {
      if (mine === seq.current && !quiet) setLoading(false);
    }
  }, [sendId, filter, debouncedQ, page, pageSize]);

  useEffect(() => { void load(false); }, [load]);
  const seen = useRef(refreshKey);
  useEffect(() => {
    if (seen.current === refreshKey) return;
    seen.current = refreshKey;
    void load(true);
  }, [refreshKey, load]);

  const tabs: Array<[PeopleFilter, string, number]> = [
    ['all', 'All', total],
    ['waiting', 'Waiting', waitingOf(counts)],
    ['handed', 'Handed', handedOf(counts)],
    ['failed', 'Failed', counts.FAILED],
    ['skipped', 'Skipped', counts.SKIPPED],
    ['check', 'Check needed', counts.UNCERTAIN],
  ];
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <section id="people" className="panel scroll-mt-4 p-4" aria-label="People">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-base font-semibold text-foreground">People</h2>
        {toolbar && <div className="flex flex-wrap gap-2">{toolbar}</div>}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="segmented max-w-full overflow-x-auto" role="group" aria-label="Show">
          {tabs.map(([k, label, n]) => (
            <button
              key={k}
              type="button"
              aria-pressed={filter === k}
              onClick={() => onFilter(k)}
              className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${filter === k ? 'bg-ink text-ink-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {label} <span className="tabular-nums opacity-80">{n.toLocaleString('en-IN')}</span>
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name or phone"
            aria-label="Search people in this send"
            className="w-full rounded border bg-background py-1.5 pl-7 pr-2 text-sm"
          />
        </div>
        {loading && data && <span className="text-xs text-faint" aria-live="polite">Updating…</span>}
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-primary" role="alert">
          {error} <button type="button" onClick={() => void load(false)} className="ml-1 font-medium underline">Try again</button>
        </div>
      ) : !data ? (
        <div className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Loading the people…</div>
      ) : data.recipients.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {debouncedQ || filter !== 'all' ? 'No one matches. Try another tab or a shorter search.' : 'No one is in this send.'}
        </div>
      ) : (
        <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="w-8 px-2 py-2" aria-label="Open" />
                  <th className="px-2 py-2 font-medium">Row</th>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Phone</th>
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Time</th>
                </tr>
              </thead>
              <tbody>
                {data.recipients.map((r) => {
                  const isOpen = open.has(r.id);
                  return (
                    <Fragment key={r.id}>
                      <tr className="cursor-pointer border-t border-border-subtle align-top hover:bg-elevated" onClick={() => toggle(r.id)}>
                        <td className="px-2 py-2">
                          <button type="button" aria-expanded={isOpen} aria-label={isOpen ? 'Hide the message' : 'Show the message'} onClick={(e) => { e.stopPropagation(); toggle(r.id); }} className="rounded p-0.5 text-faint hover:text-foreground">
                            {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </button>
                        </td>
                        <td className="px-2 py-2 tabular-nums text-muted-foreground">{r.rowNo}</td>
                        <td className="px-3 py-2">{r.name || <span className="text-faint">—</span>}</td>
                        <td className="whitespace-nowrap px-3 py-2">{r.phone || <span className="text-faint">—</span>}</td>
                        <td className="px-3 py-2 text-muted-foreground">{r.campaign ?? '—'}</td>
                        <td className="px-3 py-2">
                          <RecipientBadge status={r.status} />
                          {r.reasonCode && <div className="mt-0.5 text-xs text-foreground">{REASON_WORDS[r.reasonCode] ?? REASON_WORDS.OTHER}</div>}
                          {r.reason && <div className="line-clamp-2 max-w-xs text-xs text-muted-foreground" title={r.reason}>{r.reason}</div>}
                          {r.status === 'UNCERTAIN' && (
                            <button type="button" className="btn-secondary mt-1.5 !px-3 !py-1 text-xs" disabled={busy} onClick={(e) => { e.stopPropagation(); onSendAgain(r); }}>
                              Send again…
                            </button>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{r.acceptedAt ? istShort(r.acceptedAt) : ''}</td>
                      </tr>
                      {isOpen && (
                        <tr className="border-t border-border-subtle bg-muted/40">
                          <td />
                          <td colSpan={6} className="px-3 py-3">
                            <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
                              <div>
                                {r.text && <div className="mb-1 text-xs text-muted-foreground">{captionFor(r.status)}</div>}
                                {r.text ? (
                                  <Bubble time={clockIst(r.acceptedAt)}><FormattedText text={r.text} /></Bubble>
                                ) : (
                                  <div className="max-w-xs rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No message was made for this row{r.reason ? `: ${r.reason}` : '.'}</div>
                                )}
                              </div>
                              <div className="min-w-[200px] max-w-md space-y-1 text-sm">
                                <div className="flex items-center gap-2"><RecipientBadge status={r.status} />{r.reasonCode && <span className="text-xs text-foreground">{REASON_WORDS[r.reasonCode] ?? REASON_WORDS.OTHER}</span>}</div>
                                {r.reason && <p className="text-muted-foreground">{r.reason}</p>}
                                {r.attempts > 1 && <p className="text-xs text-faint">AiSensy was asked {r.attempts} times.</p>}
                                {r.retryable && <p className="text-xs text-muted-foreground">This one can be tried again with “Retry failed”.</p>}
                                {r.status === 'UNCERTAIN' && (
                                  <button type="button" className="btn-secondary !px-3 !py-1 text-xs" disabled={busy} onClick={() => onSendAgain(r)}>Send again…</button>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ListPager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onPageSize={setPageSize} noun="people" sizes={[25, 50, 100, 200]} />
        </div>
      )}
      <p className="mt-1 text-xs text-faint">Click a row to see the exact message. “Export CSV” has everyone.</p>
    </section>
  );
}

