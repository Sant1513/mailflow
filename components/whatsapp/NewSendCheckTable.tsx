'use client';

import { Fragment, useMemo, useState } from 'react';
import type { CampaignView } from '@/lib/whatsapp/campaign';
import type { CheckedRowDTO } from '@/lib/whatsapp/sends';
import { ToneBadge } from '@/components/whatsapp/Badges';
import { NewSendPreview } from '@/components/whatsapp/NewSendPreview';
import { templateOf } from '@/components/whatsapp/NewSendParse';

type Filter = 'all' | 'send' | 'look' | 'skipped';

const PAGE = 50;

const FILTERS: Array<{ key: Filter; label: string; test: (r: CheckedRowDTO) => boolean }> = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'send', label: 'Will send', test: (r) => r.willSend },
  { key: 'look', label: 'Needs a look', test: (r) => r.state === 'warn' },
  { key: 'skipped', label: 'Skipped', test: (r) => !r.willSend },
];

function badgeOf(r: CheckedRowDTO) {
  if (!r.willSend) return <ToneBadge tone={r.state === 'bad' ? 'danger' : 'warning'}>Skipped</ToneBadge>;
  if (r.state === 'warn') return <ToneBadge tone="warning">Needs a look</ToneBadge>;
  return <ToneBadge tone="success">Will send</ToneBadge>;
}

/** The check table: one row per person, filter chips, 50 rows at a time, a click opens the final message. */
export function NewSendCheckTable({ rows, mixed, campaigns, sendAgain, onSendAgain, selected, onSelect, highlight, onHighlight, stale }: {
  rows: CheckedRowDTO[];
  mixed: boolean;
  campaigns: Map<string, CampaignView>;
  sendAgain: ReadonlySet<number>;
  onSendAgain: (rowNo: number, on: boolean) => void;
  selected: number | null;
  onSelect: (rowNo: number | null) => void;
  highlight: boolean;
  onHighlight: (on: boolean) => void;
  /** The rows on screen are from an earlier check and a new one is running. */
  stale: boolean;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(PAGE);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.key, rows.filter(f.test).length])) as Record<Filter, number>, [rows]);
  const shown = useMemo(() => rows.filter(FILTERS.find((f) => f.key === filter)!.test), [rows, filter]);
  const visible = shown.slice(0, limit);
  const cols = mixed ? 6 : 5;

  return (
    <div className={stale ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={stale}>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Show rows">
        {FILTERS.map((f) => {
          const on = filter === f.key;
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={on}
              onClick={() => { setFilter(f.key); setLimit(PAGE); }}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${on ? 'border-transparent bg-ink text-ink-foreground' : 'border-border text-muted-foreground hover:bg-elevated hover:text-foreground'}`}
            >
              {f.label} <span className={on ? 'opacity-80' : 'text-faint'}>{counts[f.key].toLocaleString('en-IN')}</span>
            </button>
          );
        })}
      </div>

      {shown.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No rows here. Try another filter.</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Row</th>
                <th className="px-3 py-2 font-medium">What happens</th>
                <th className="px-3 py-2 font-medium">Person</th>
                {mixed && <th className="px-3 py-2 font-medium">Campaign</th>}
                <th className="px-3 py-2 font-medium">Phone (cleaned)</th>
                <th className="px-3 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const on = selected === r.rowNo;
                const again = sendAgain.has(r.rowNo);
                const canAgain = r.code === 'RECENT' || again;
                const campaign = r.campaign ? campaigns.get(r.campaign.id) ?? null : null;
                return (
                  <Fragment key={r.rowNo}>
                    <tr
                      onClick={() => onSelect(r.rowNo)}
                      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onSelect(r.rowNo); } }}
                      tabIndex={0}
                      aria-selected={on}
                      className={`cursor-pointer border-t border-border-subtle align-top hover:bg-elevated ${on ? 'bg-elevated' : ''}`}
                    >
                      <td className="px-3 py-2 text-faint">{r.rowNo}</td>
                      <td className="whitespace-nowrap px-3 py-2">{badgeOf(r)}</td>
                      <td className="px-3 py-2">{r.personName || <span className="text-faint">—</span>}</td>
                      {mixed && (
                        <td className="px-3 py-2">{r.campaign ? r.campaign.name : <span className="text-faint">{templateOf(r.row) || 'none named'}</span>}</td>
                      )}
                      <td className={`whitespace-nowrap px-3 py-2 ${r.e164 ? '' : 'text-faint'}`}>{r.phoneShown || '—'}</td>
                      <td className="px-3 py-2">
                        {r.willSend ? (
                          <>
                            {r.notes.length > 0 ? <ul className="space-y-0.5 text-xs text-warning">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul> : <span className="text-muted-foreground">All good</span>}
                          </>
                        ) : (
                          <span className={r.state === 'bad' ? 'text-primary' : 'text-warning'}>{r.message}</span>
                        )}
                        {canAgain && (
                          <label className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground" onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" checked={again} onChange={(e) => onSendAgain(r.rowNo, e.target.checked)} />
                            Send again (it will reach this person a second time)
                          </label>
                        )}
                      </td>
                    </tr>
                    {on && (
                      <tr className="border-t border-border-subtle bg-muted/40 lg:hidden">
                        <td colSpan={cols} className="px-3 py-3">
                          {/* The table scrolls sideways on a phone: this block stays at the left edge, as wide as the screen. */}
                          <div className="sticky left-0 w-[calc(100vw-4.5rem)] max-w-[420px]">
                            <div className="mb-2 flex items-center justify-between text-sm font-semibold text-foreground">
                              <span>Message for row {r.rowNo}</span>
                              <button type="button" onClick={() => onSelect(null)} className="rounded border px-2 py-0.5 text-xs font-medium text-muted-foreground hover:bg-elevated">Hide</button>
                            </div>
                            <NewSendPreview row={r} campaign={campaign} highlight={highlight} onHighlight={onHighlight} compact />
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
      )}

      {shown.length > limit && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <button type="button" className="btn-secondary" onClick={() => setLimit((n) => n + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button>
          <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setLimit(shown.length)}>Show all {shown.length.toLocaleString('en-IN')}</button>
          <span className="text-xs text-faint">Showing {limit.toLocaleString('en-IN')} of {shown.length.toLocaleString('en-IN')}</span>
        </div>
      )}
    </div>
  );
}

