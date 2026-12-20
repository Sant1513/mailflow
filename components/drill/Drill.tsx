'use client';

import Link from '@/components/ui/AppLink';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, Download, ExternalLink, Search, X } from 'lucide-react';
import type { DrillResult, DrillRow } from '@/lib/analytics/drill';
import { DRILL_CSV_ROWS } from '@/lib/export/csvCore';
import { trapTab } from '@/lib/ui/focusTrap';
import type { DrillLevels } from '@/lib/analytics/drillLevels';

/**
 * Click a number, see everything behind it. Wrap any number (or card) in <Drill spec={…}>: a click opens
 * a panel that lists the rows the number counted — who, which campaign, what was sent, when, from which
 * mailbox, what went wrong, the content — fetched from GET /api/drill with the same filters the number
 * used (lib/analytics/drill.ts). Search, page through, expand a row for every detail, download as CSV.
 */
export interface DrillSpec {
  /** Which list (see lib/analytics/drill.ts). */
  kind: string;
  /** Shown at the top of the panel, e.g. "Replies received · last 30 days". */
  title: string;
  /** Filters: since/until, campaignId, userId, view, scope=org, … (empty values are left out). */
  params?: Record<string, string | number | boolean | null | undefined>;
  /** A page that shows the same thing in full, linked from the panel. */
  openHref?: string;
}

const TONE: Record<string, string> = { good: 'badge-success', warn: 'badge-warning', bad: 'badge-danger', info: 'badge-info', neutral: 'badge-neutral' };
const fmt = (n: number) => n.toLocaleString('en-IN');

function paramsString(spec: DrillSpec, extra: Record<string, string>): URLSearchParams {
  const u = new URLSearchParams();
  u.set('kind', spec.kind);
  for (const [k, v] of Object.entries(spec.params ?? {})) if (v !== null && v !== undefined && v !== '' && v !== false) u.set(k, v === true ? '1' : String(v));
  for (const [k, v] of Object.entries(extra)) if (v) u.set(k, v);
  return u;
}

/**
 * A number inside a sentence or a legend is 15-25 px tall: too small to hit on a phone (VIS-13, WCAG 2.5.8). Inline padding grows
 * the clickable box without moving any text (an inline element's vertical padding takes no room in the line, and the side padding
 * is cancelled by the negative margin), so the look is unchanged.
 */
export const HIT_AREA = '-mx-1 px-1 py-1.5';

export function Drill({ spec, children, className = '', block = false, hint = 'Click to see the details' }: { spec: DrillSpec; children: ReactNode; className?: string; block?: boolean; /** The hover text (a count can say more about itself, then add the click hint). */ hint?: string }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const Tag = block ? 'div' : 'span';
  const show = (e?: { stopPropagation: () => void }) => {
    e?.stopPropagation();
    setOpen(true);
  };
  return (
    <>
      <Tag
        ref={opener as never}
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        title={hint}
        onClick={show}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            show(e);
          }
        }}
        className={`cursor-pointer ${block ? 'block h-full' : `underline decoration-dotted decoration-1 underline-offset-[3px] hover:text-primary ${HIT_AREA}`} ${className}`}
      >
        {children}
      </Tag>
      {open && (
        <DrillPanel
          spec={spec}
          onClose={() => {
            setOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** The facets of the Outreach drill (lib/outreach/levels.ts FACET_PARAM): a click inside the panel replaces them as a set. */
const FACET_KEYS = ['channel', 'ref', 'mailbox', 'workspace', 'user', 'domain', 'day', 'outcome', 'why'];

export function DrillPanel({ spec: opened, onClose }: { spec: DrillSpec; onClose: () => void }) {
  // Levels (doc 05): the Outreach drill answers with a breadcrumb, a breakdown and the causes around its list. Clicking one of them
  // replaces the facets with the complete set that level stands for (the server builds every set, so nothing the person chose is lost).
  const [facet, setFacet] = useState<Record<string, string> | null>(null);
  const [by, setBy] = useState('');
  const spec = useMemo<DrillSpec>(() => {
    if (!facet) return opened;
    const rest = Object.fromEntries(Object.entries(opened.params ?? {}).filter(([k]) => !FACET_KEYS.includes(k)));
    return { ...opened, params: { ...rest, ...facet } };
  }, [opened, facet]);
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState<DrillResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [tries, setTries] = useState(0);
  const closeBtn = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const specKey = JSON.stringify([spec.kind, spec.params, by]);
  const go = useCallback((params: Record<string, string>) => {
    setFacet(params);
    setBy('');
    setPage(1);
  }, []);

  // Search waits for a pause in typing, then starts again from page 1.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [typed]);

  const query = useMemo(() => paramsString(spec, { q, page: String(page), by }).toString(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [specKey, q, page]);

  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    fetch(`/api/drill?${query}`, { cache: 'no-store', signal: ctl.signal })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j?.error ?? `Could not load (${r.status})`);
        return j as DrillResult;
      })
      .then((j) => {
        setData(j);
        setError(null);
        setOpenRows(new Set());
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoading(false);
      });
    return () => ctl.abort();
  }, [query, tries]);

  // Esc closes; the page behind does not scroll while the panel is open.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
      else trapTab(e, dialogRef.current); // Tab and Shift+Tab stay inside the panel (VIS-15)
    };
    document.addEventListener('keydown', key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtn.current?.focus();
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = prev;
    };
  }, []);

  const toggle = useCallback((id: string) => setOpenRows((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  }), []);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const from = data && data.total ? (page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, page * data.pageSize) : 0;
  const allOpen = !!data?.rows.length && data.rows.every((r) => openRows.has(r.id));
  const csv = `/api/drill?${paramsString(spec, { q, format: 'csv' }).toString()}`;
  const csvCapped = !!data && data.total > DRILL_CSV_ROWS;

  return createPortal(
    <div ref={dialogRef} className="fixed inset-0 z-[100]" role="dialog" aria-modal="true" aria-label={spec.title}>
      <motion.div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={onClose} />
      <motion.aside
        className="absolute inset-y-0 right-0 flex w-full max-w-[46rem] flex-col border-l border-border-subtle bg-card shadow-2xl"
        initial={{ x: 48, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        transition={{ duration: 0.22, ease: 'easeOut' }}
      >
        <header className="border-b border-border-subtle px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-heading text-lg font-bold leading-tight text-foreground">{facet && data?.title ? `${data.title} · ${(opened.params?.from as string) ?? ''}${opened.params?.to ? ` to ${opened.params.to}` : ''}` : spec.title}</h2>
              <p className="mt-1 text-xs text-faint">{data ? data.description : 'Loading the details…'}</p>
            </div>
            <button ref={closeBtn} type="button" onClick={onClose} aria-label="Close" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-elevated hover:text-foreground">
              <X size={16} />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="relative min-w-[12rem] flex-1">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search name, email, subject…" aria-label="Search" className="h-9 w-full rounded-full border border-border-subtle bg-muted pl-8 pr-3 text-sm" />
            </label>
            <button type="button" onClick={() => setOpenRows(allOpen ? new Set() : new Set(data?.rows.map((r) => r.id)))} disabled={!data?.rows.length} className="flex h-9 items-center gap-1.5 rounded-full border border-border-subtle px-3 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40">
              <ChevronsUpDown size={13} /> {allOpen ? 'Collapse all' : 'Expand all'}
            </button>
            <a href={csv} title={csvCapped ? `The file holds the first ${fmt(DRILL_CSV_ROWS)} of ${fmt(data!.total)} rows; narrow the search to get the rest.` : undefined} className={`flex h-9 items-center gap-1.5 rounded-full border border-border-subtle px-3 text-xs text-muted-foreground hover:text-foreground ${data?.total ? '' : 'pointer-events-none opacity-40'}`}>
              <Download size={13} /> CSV{csvCapped ? ` (first ${fmt(DRILL_CSV_ROWS)} of ${fmt(data!.total)})` : ''}
            </a>
            {spec.openHref && (
              <Link href={spec.openHref} onClick={onClose} className="flex h-9 items-center gap-1.5 rounded-full border border-border-subtle px-3 text-xs text-muted-foreground hover:text-foreground">
                <ExternalLink size={13} /> Open page
              </Link>
            )}
          </div>
        </header>

        <div className={`min-h-0 flex-1 overflow-y-auto transition-opacity ${loading && data ? 'opacity-60' : ''}`}>
          {!error && data?.levels && <Levels levels={data.levels} onFacet={go} onBy={(v) => { setBy(v); setPage(1); }} />}
          {error && (
            <div className="p-5 text-sm">
              <p className="text-destructive">{error}</p>
              <button type="button" className="btn-secondary mt-3 !py-1 text-xs" onClick={() => setTries((t) => t + 1)}>Try again</button>
            </div>
          )}
          {!error && !data && (
            <ul className="divide-y divide-border-subtle" aria-busy="true">
              {Array.from({ length: 6 }, (_, i) => (
                <li key={i} className="space-y-2 px-5 py-4"><div className="h-4 w-1/2 animate-pulse rounded bg-muted" /><div className="h-3 w-3/4 animate-pulse rounded bg-muted" /></li>
              ))}
            </ul>
          )}
          {!error && data && data.rows.length === 0 && (
            <p className="px-5 py-10 text-center text-sm text-muted-foreground">{q ? 'Nothing matches your search.' : 'Nothing was counted here.'}</p>
          )}
          {!error && data && data.rows.length > 0 && (
            <ul className="divide-y divide-border-subtle">
              {data.rows.map((r) => (
                <Row key={r.id} row={r} open={openRows.has(r.id)} onToggle={() => toggle(r.id)} onNavigate={onClose} />
              ))}
            </ul>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-border-subtle px-5 py-3 text-xs text-muted-foreground">
          <span>{data ? (data.total ? `${fmt(from)}–${fmt(to)} of ${fmt(data.total)}` : '0 results') : ' '}</span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading} aria-label="Previous page" className="flex h-8 w-8 items-center justify-center rounded-full border border-border-subtle hover:bg-elevated disabled:opacity-40"><ChevronLeft size={15} /></button>
            <span className="px-2">Page {fmt(page)} of {fmt(pages)}</span>
            <button type="button" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages || loading} aria-label="Next page" className="flex h-8 w-8 items-center justify-center rounded-full border border-border-subtle hover:bg-elevated disabled:opacity-40"><ChevronRight size={15} /></button>
          </div>
        </footer>
      </motion.aside>
    </div>,
    document.body,
  );
}

const LEVEL_NUM = 'px-2 py-1.5 text-right tabular-nums';

/** Breadcrumb, breakdown and causes around the list. The rows of the breakdown add up to its total; the tail is one "Other" row that is said, not hidden. */
function Levels({ levels, onFacet, onBy }: { levels: DrillLevels; onFacet: (p: Record<string, string>) => void; onBy: (v: string) => void }) {
  const { crumbs, breakdown, why } = levels;
  // The column the list was opened from comes first, so it is on screen on a phone; its rows add up to the list.
  const cols = breakdown ? [...breakdown.columns.filter((c) => c.key === breakdown.focus), ...breakdown.columns.filter((c) => c.key !== breakdown.focus)] : [];
  return (
    <div className="space-y-4 border-b border-border-subtle px-5 py-4" data-testid="drill-levels">
      {crumbs.length > 1 && (
        <nav aria-label="Where you are" className="flex flex-wrap items-center gap-1 text-xs" data-testid="drill-crumbs">
          {crumbs.map((c, i) =>
            i === crumbs.length - 1 ? (
              <span key={i} aria-current="page" className="font-medium text-foreground">{c.label}</span>
            ) : (
              <span key={i} className="flex items-center gap-1">
                <button type="button" onClick={() => onFacet(c.params)} className="text-primary hover:underline">{c.label}</button>
                <ChevronRight size={12} className="text-faint" aria-hidden />
              </span>
            ),
          )}
        </nav>
      )}

      {breakdown && (
        <section aria-label="Break this number down" data-testid="drill-breakdown">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Break it down by</h3>
            <select value={breakdown.by} onChange={(e) => onBy(e.target.value)} aria-label="Break down by" className="rounded border border-border-subtle bg-background px-2 py-1 text-xs">
              {breakdown.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border-subtle">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="border-b border-border-subtle text-muted-foreground">
                  <th className="px-2 py-1.5 text-left font-medium" />
                  {cols.map((c) => <th key={c.key} className={`px-2 py-1.5 text-right font-medium ${c.key === breakdown.focus ? 'text-foreground' : ''}`}>{c.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {breakdown.rows.map((r, i) => (
                  <tr key={r.key ?? `other-${i}`} className={`border-b border-border-subtle last:border-0 ${r.params ? '' : 'text-muted-foreground'}`}>
                    <td className="min-w-[9rem] max-w-[16rem] px-2 py-1.5 [overflow-wrap:anywhere]">
                      {r.params ? <button type="button" onClick={() => onFacet(r.params!)} className="text-left text-primary hover:underline">{r.label}</button> : r.label}
                    </td>
                    {cols.map((c) => <td key={c.key} className={`${LEVEL_NUM} ${c.key === breakdown.focus ? 'font-semibold text-foreground' : ''}`}>{fmt(r.counts[c.key] ?? 0)}</td>)}
                  </tr>
                ))}
                <tr className="bg-muted/40 font-medium">
                  <td className="px-2 py-1.5">Total</td>
                  {cols.map((c) => <td key={c.key} className={LEVEL_NUM}>{fmt(breakdown.total[c.key] ?? 0)}</td>)}
                </tr>
              </tbody>
            </table>
          </div>
          {breakdown.note && <p className="mt-1 text-[11px] text-muted-foreground" data-testid="drill-breakdown-note">{breakdown.note}</p>}
        </section>
      )}

      {why && (
        <section aria-label={why.title} data-testid="drill-why">
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{why.title} <span className="font-normal normal-case">({fmt(why.total)})</span></h3>
          <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-xs">
            {why.rows.map((w) => (
              <li key={w.key}>
                <button type="button" onClick={() => onFacet(w.params)} className="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:bg-elevated/60">
                  <span className="min-w-0">
                    <span className="block font-medium text-foreground">{w.label}{w.statusCode ? <span className="ml-1 font-normal text-muted-foreground">({w.statusCode})</span> : null}</span>
                    {w.remark && <span className="block text-muted-foreground">{w.remark}</span>}
                  </span>
                  <span className="shrink-0 tabular-nums text-foreground">{fmt(w.count)}</span>
                </button>
              </li>
            ))}
          </ul>
          {why.note && <p className="mt-1 text-[11px] text-muted-foreground">{why.note}</p>}
        </section>
      )}
    </div>
  );
}

function Row({ row, open, onToggle, onNavigate }: { row: DrillRow; open: boolean; onToggle: () => void; onNavigate: () => void }) {
  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-3 px-5 py-3 text-left hover:bg-elevated/60">
        <ChevronDown size={15} className={`mt-1 shrink-0 text-faint transition-transform ${open ? '' : '-rotate-90'}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{row.title}</span>
          {row.subtitle && <span className="block truncate text-xs text-faint">{row.subtitle}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {row.badge && <span className={`badge rounded-full ${TONE[row.badge.tone] ?? 'badge-neutral'}`}>{row.badge.text}</span>}
          {row.at && <span className="whitespace-nowrap text-[11px] text-faint">{row.at}</span>}
        </span>
      </button>
      {open && (
        <div className="space-y-3 px-5 pb-4 pl-11">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {row.fields.map((fl) => (
              <div key={fl.label} className={fl.long ? 'sm:col-span-2' : ''}>
                <dt className="text-[11px] font-medium uppercase tracking-wide text-faint">{fl.label}</dt>
                <dd className={`break-words text-foreground ${fl.long ? 'whitespace-pre-wrap' : ''}`}>
                  {fl.href ? <Link href={fl.href} onClick={onNavigate} className="underline hover:text-primary">{fl.value}</Link> : fl.value}
                </dd>
              </div>
            ))}
          </dl>
          {row.body && (
            <div>
              <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-faint">{row.body.label}</div>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-muted p-3 font-sans text-sm text-foreground">{row.body.text}</pre>
            </div>
          )}
          {row.href && (
            <Link href={row.href} onClick={onNavigate} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
              Open in MailFlow <ExternalLink size={12} />
            </Link>
          )}
        </div>
      )}
    </li>
  );
}
