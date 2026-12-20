'use client';

import Link from '@/components/ui/AppLink';
import { useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import { Check, ChevronDown, Link2, Save, Trash2 } from 'lucide-react';
import {
  CHANNELS,
  CHANNEL_LABEL,
  COMPARES,
  COMPARE_LABEL,
  GLOBAL_FILTER_KEYS,
  PRESET_DAYS,
  pickGlobalQuery,
  serializeFilters,
  type Channel,
  type Compare,
  type ResolvedFilters,
} from '@/lib/home/filters';
import type { SavedView } from '@/lib/settings/org-schema';

/**
 * The one filter bar of Home and the health pages (DASH-13, VIS-04): period (India-time days or a custom range), comparison, scope,
 * channel. Everything lives in the address, so a link carries it, the back button undoes it and the sidebar keeps it between
 * pages (components/nav/AppNav.tsx). Saved views are named combinations kept per person (lib/home/savedViews.ts).
 */
export interface FilterBarProps {
  filters: ResolvedFilters;
  /** Today in India (YYYY-MM-DD): the latest date a custom range may end on. */
  today: string;
  canSeeOrg: boolean;
  defaultOrg: boolean;
  canSeeRecruiter: boolean;
  /** The health page compares nothing. */
  showCompare?: boolean;
  /** "Mon 15 Nov to Tue 14 Dec 2026 · 30 days (India time)" and the comparison, printed under the controls. */
  rangeText: string;
  compareText: string | null;
  views: SavedView[];
  canSaveViews: boolean;
  /** Whose scope the numbers are: printed so a Super Admin always knows which one they are looking at. */
  scopeLabel: string;
}

const segBtn = (on: boolean) => `relative rounded-full px-3 py-1 text-xs font-semibold ${on ? 'text-ink-foreground' : 'text-muted-foreground hover:text-foreground'}`;

function Segment<T extends string | number>({ label, value, options, onPick, pillId }: { label: string; value: T | null; options: { value: T; label: string }[]; onPick: (v: T) => void; pillId: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button key={String(o.value)} type="button" aria-pressed={on} onClick={() => onPick(o.value)} className={segBtn(on)}>
            {on && <motion.span layoutId={pillId} className="absolute inset-0 rounded-full bg-ink" transition={{ type: 'spring', stiffness: 480, damping: 36 }} />}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const Label = ({ id, children }: { id?: string; children: React.ReactNode }) => (
  <span id={id} className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-faint">
    {children}
  </span>
);

export function GlobalFilterBar(p: FilterBarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const { filters } = p;
  const [custom, setCustom] = useState(filters.preset === null);
  const [from, setFrom] = useState(filters.from);
  const [to, setTo] = useState(filters.to);
  const [views, setViews] = useState<SavedView[]>(p.views);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  function go(next: Partial<ResolvedFilters>) {
    const merged: ResolvedFilters = { ...filters, ...next };
    const extra: Record<string, string> = {};
    search.forEach((v, k) => {
      if (!(GLOBAL_FILTER_KEYS as readonly string[]).includes(k)) extra[k] = v;
    });
    const qs = serializeFilters(merged, { canSeeOrg: p.canSeeOrg, defaultOrg: p.defaultOrg }, extra);
    router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  const customInvalid = !from || !to || from > to || to > p.today;

  async function saveView() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/saved-views', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, path: pathname, query: pickGlobalQuery(search) }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save the view.');
      setViews(data.views);
      setName('');
      setMsg({ tone: 'ok', text: 'Saved.' });
    } catch (e) {
      setMsg({ tone: 'bad', text: e instanceof Error ? e.message : 'Could not save the view.' });
    } finally {
      setBusy(false);
    }
  }

  async function deleteView(id: string) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/saved-views?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not delete the view.');
      setViews(data.views);
    } catch (e) {
      setMsg({ tone: 'bad', text: e instanceof Error ? e.message : 'Could not delete the view.' });
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setMsg({ tone: 'bad', text: 'Copy the address from the browser bar instead.' });
    }
  }

  const here = views.filter((v) => v.path === pathname);
  const channels = CHANNELS.filter((c) => c !== 'recruiter' || p.canSeeRecruiter);

  return (
    <section aria-label="Filters" className="panel p-3">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <Label id="gf-period">Period (India time)</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Segment
              label="Period"
              value={custom ? null : filters.preset}
              pillId="gf-period-pill"
              options={[...PRESET_DAYS.map((d) => ({ value: d as number, label: `${d} days` }))]}
              onPick={(d) => {
                setCustom(false);
                go({ preset: d as ResolvedFilters['preset'], days: d });
              }}
            />
            <button type="button" aria-pressed={custom} onClick={() => setCustom((v) => !v)} className={`rounded-full border border-border px-3 py-1 text-xs font-semibold ${custom ? 'bg-ink text-ink-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
              Custom
            </button>
          </div>
        </div>

        {custom && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!customInvalid) go({ preset: null, from, to });
            }}
          >
            <label className="text-xs text-muted-foreground">
              <Label>From</Label>
              <input type="date" value={from} max={p.today} onChange={(e) => setFrom(e.target.value)} className="rounded-lg border border-border bg-card px-2 py-1.5 text-xs" />
            </label>
            <label className="text-xs text-muted-foreground">
              <Label>To</Label>
              <input type="date" value={to} max={p.today} onChange={(e) => setTo(e.target.value)} className="rounded-lg border border-border bg-card px-2 py-1.5 text-xs" />
            </label>
            <button type="submit" disabled={customInvalid} className="btn-secondary px-3 py-1.5 text-xs">
              Apply
            </button>
            {customInvalid && <span className="pb-1.5 text-[11px] text-destructive">Pick a start on or before the end, and not after today.</span>}
          </form>
        )}

        {p.showCompare !== false && (
          <label className="text-xs text-muted-foreground">
            <Label>Compare</Label>
            <select value={filters.compare} onChange={(e) => go({ compare: e.target.value as Compare })} className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
              {COMPARES.map((c) => (
                <option key={c} value={c}>
                  {COMPARE_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
        )}

        {p.canSeeOrg && (
          <div>
            <Label>Scope</Label>
            <Segment
              label="Scope"
              value={filters.scope}
              pillId="gf-scope-pill"
              options={[
                { value: 'workspace' as const, label: 'My workspace' },
                { value: 'org' as const, label: 'Whole organization' },
              ]}
              onPick={(s) => go({ scope: s })}
            />
          </div>
        )}

        <label className="text-xs text-muted-foreground">
          <Label>Channel</Label>
          <select value={filters.channel} onChange={(e) => go({ channel: e.target.value as Channel })} className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
            {channels.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABEL[c]}
              </option>
            ))}
          </select>
        </label>

        <div className="ml-auto flex items-end gap-2">
          <details className="relative">
            <summary className="btn-secondary flex cursor-pointer list-none items-center gap-1.5 px-3 py-1.5 text-xs">
              Views
              {views.length > 0 && <span className="rounded-full bg-muted px-1.5 text-[10px]">{views.length}</span>}
              <ChevronDown size={13} aria-hidden />
            </summary>
            <div className="absolute right-0 z-30 mt-2 w-72 rounded-xl border border-border bg-card p-3 shadow-lift">
              <div className="mb-2 text-xs font-semibold text-foreground">Saved views</div>
              {here.length === 0 && <p className="mb-2 text-xs text-muted-foreground">None for this page yet.</p>}
              <ul className="mb-2 space-y-1">
                {here.map((v) => (
                  <li key={v.id} className="flex items-center gap-1">
                    <Link href={v.query ? `${v.path}?${v.query}` : v.path} className="min-w-0 flex-1 truncate rounded-md px-2 py-1 text-xs hover:bg-muted" title={v.query || 'Default filters'}>
                      {v.name}
                    </Link>
                    <button type="button" aria-label={`Delete view ${v.name}`} disabled={busy} onClick={() => deleteView(v.id)} className="rounded-md p-1 text-faint hover:bg-muted hover:text-destructive">
                      <Trash2 size={13} />
                    </button>
                  </li>
                ))}
              </ul>
              {p.canSaveViews ? (
                <form
                  className="flex items-center gap-1.5 border-t border-border pt-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (name.trim()) void saveView();
                  }}
                >
                  <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Name this view" aria-label="Name for the saved view" className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2 py-1.5 text-xs" />
                  <button type="submit" disabled={busy || !name.trim()} className="btn-secondary flex items-center gap-1 px-2.5 py-1.5 text-xs">
                    <Save size={12} aria-hidden /> Save
                  </button>
                </form>
              ) : (
                <p className="border-t border-border pt-2 text-[11px] text-muted-foreground">Saving views is switched off while you view another workspace or with read-only access.</p>
              )}
              {msg && (
                <p role="status" className={`mt-2 text-[11px] ${msg.tone === 'ok' ? 'text-success' : 'text-destructive'}`}>
                  {msg.text}
                </p>
              )}
            </div>
          </details>
          <button type="button" onClick={copyLink} className="btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs" aria-label="Copy a link to this view">
            {copied ? <Check size={13} aria-hidden /> : <Link2 size={13} aria-hidden />}
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      </div>
      <p className="mt-2.5 text-xs text-faint">
        <span className="font-medium text-muted-foreground">{p.scopeLabel}</span> · {p.rangeText}
        {p.compareText && p.showCompare !== false ? ` · ${p.compareText}` : ''}
      </p>
    </section>
  );
}
