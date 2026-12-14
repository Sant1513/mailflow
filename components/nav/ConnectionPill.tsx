'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ServerIdentity } from '@/lib/system/serverIdentity';
import {
  formatMs,
  judge,
  rate,
  rateCpu,
  rateWifi,
  type ConnLevel,
  type HealthSnapshot,
  type Rating,
  type RequestSample,
  type Verdict,
} from '@/lib/system/connectionVerdict';

const LEVEL_TEXT: Record<ConnLevel, string> = { good: 'text-success', slow: 'text-warning', bad: 'text-destructive', unknown: 'text-faint' };
const LEVEL_WORD: Record<ConnLevel, string> = { good: 'good', slow: 'slow', bad: 'bad', unknown: 'being measured' };
const RATING_DOT: Record<Rating | 'none', string> = { good: 'bg-success', slow: 'bg-warning', bad: 'bg-destructive', none: 'bg-faint' };

/** Four rising bars, `bars` of them filled in the current text colour. */
export function SignalBars({ bars, className = '' }: { bars: number; className?: string }) {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" className={`shrink-0 ${className}`} aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={i * 4} y={11 - i * 3.5} width="3" height={3 + i * 3.5} rx="1" fill="currentColor" opacity={i < bars ? 1 : 0.22} />
      ))}
    </svg>
  );
}

/**
 * The connection-strength pill next to the server badge: signal bars and the typical response time (the median time to
 * first byte of the page's recent requests), green / amber / red. A click opens what the time is made of and why it is slow.
 * It makes no request of its own (see useServerStatus).
 */
export function ConnectionPill({ info, offline, samples, health }: { info: ServerIdentity | null; offline: boolean; samples: RequestSample[]; health: HealthSnapshot | null }) {
  const verdict = useMemo(() => judge({ samples, health, kind: info?.kind ?? null, offline }), [samples, health, info?.kind, offline]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!info) return null; // like the server badge: nothing until the first answer
  return (
    <div ref={ref} className="relative">
      <ConnectionButton verdict={verdict} open={open} panelId={panelId} buttonRef={button} onClick={() => setOpen((o) => !o)} />
      {open && (
        <div id={panelId} role="dialog" aria-label="Connection details" className="glass-nav absolute right-0 top-12 z-30 w-80 origin-top-right animate-fade-in rounded-2xl p-3 text-xs dark:bg-[hsl(240_6%_8%/0.95)]">
          <ConnectionDetails verdict={verdict} health={health} kind={info.kind} label={info.label} />
        </div>
      )}
    </div>
  );
}

/** The pill itself. Exported for tests. */
export function ConnectionButton({
  verdict,
  open = false,
  panelId,
  buttonRef,
  onClick,
}: {
  verdict: Verdict;
  open?: boolean;
  panelId?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
  onClick?: () => void;
}) {
  const offline = verdict.cause === 'offline';
  const typical = verdict.summary.ttfbMs;
  const shown = offline ? 'Offline' : typical === null ? '…' : formatMs(typical);
  const word = LEVEL_WORD[verdict.level];
  const spoken = offline ? 'Connection: offline' : typical === null ? 'Connection: being measured' : `Connection: ${word}, ${shown}`;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        aria-label={`${spoken}. ${verdict.message}. Press for details.`}
        title={`${verdict.message}`}
        className={`flex h-9 items-center gap-1.5 rounded-full border border-border-subtle bg-muted px-3 text-xs font-medium hover:border-border focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${LEVEL_TEXT[verdict.level]}`}
      >
        <SignalBars bars={verdict.bars} />
        <span className="whitespace-nowrap tabular-nums">{shown}</span>
      </button>
      {/* Spoken only when the level or the cause changes (the milliseconds change all the time and would be read out each time). */}
      <span role="status" className="sr-only">{`Connection ${LEVEL_WORD[verdict.level]}: ${verdict.message}`}</span>
    </>
  );
}

function Row({ label, value, rating }: { label: string; value: string; rating?: Rating | null }) {
  const missing = value === '—';
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-1.5 text-right font-medium tabular-nums text-foreground">
        {value}
        <span className={`h-2 w-2 shrink-0 rounded-full ${RATING_DOT[missing || !rating ? 'none' : rating]}`} aria-hidden />
      </dd>
    </div>
  );
}

const ms = (v: number | null | undefined) => (v === null || v === undefined ? '—' : formatMs(v));
const rateOrNull = (metric: Parameters<typeof rate>[0], v: number | null | undefined): Rating | null => (v === null || v === undefined ? null : rate(metric, v));

export function formatMem(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** What the time is made of and how the machine is doing. The laptop's own readings only show for the laptop. */
export function ConnectionDetails({ verdict, health, kind, label }: { verdict: Verdict; health: HealthSnapshot | null; kind: ServerIdentity['kind']; label: string }) {
  const s = verdict.summary;
  const m = kind === 'laptop' ? 'laptop' : 'server';
  const M = m === 'laptop' ? 'Laptop' : 'Server';
  const viaServer = kind === 'laptop' || kind === 'oracle';
  const wifi = health?.wifi ?? null;
  return (
    <div>
      <div className="flex items-start gap-2">
        <SignalBars bars={verdict.bars} className={`mt-0.5 ${LEVEL_TEXT[verdict.level]}`} />
        <div className="min-w-0">
          <div className="font-semibold text-foreground">{verdict.message}</div>
          {verdict.detail && <div className="mt-0.5 text-muted-foreground">{verdict.detail}</div>}
        </div>
      </div>
      <div className="my-2 h-px bg-border-subtle" />
      <dl>
        <Row label="Round trip (typical)" value={ms(s.ttfbMs)} rating={rateOrNull('ttfb', s.ttfbMs)} />
        {viaServer && (
          <>
            <Row label="Your connection" value={ms(s.yourMs)} rating={rateOrNull('yours', s.yourMs)} />
            <Row label={`Cloud to ${m}`} value={ms(s.linkMs)} rating={rateOrNull('link', s.linkMs)} />
            <Row label={`${M} work`} value={ms(s.workMs)} rating={rateOrNull('work', s.workMs)} />
          </>
        )}
        {kind === 'laptop' && health && (
          <>
            <div className="my-1 h-px bg-border-subtle" />
            <Row
              label="Laptop database"
              value={health.dbMs !== null ? ms(health.dbMs) : health.dbTimedOut ? 'no answer' : '—'}
              rating={health.dbTimedOut ? 'bad' : rateOrNull('db', health.dbMs)}
            />
            <Row label="App lag" value={health.eventLoop ? ms(health.eventLoop.p99Ms) : '—'} rating={health.eventLoop ? rate('loop', health.eventLoop.p99Ms) : null} />
            <Row
              label="Laptop Wi-Fi"
              value={wifi && wifi.signalPct !== null ? `${Math.round(wifi.signalPct)}%` : 'not measured'}
              rating={wifi && wifi.signalPct !== null ? rateWifi(wifi.signalPct) : null}
            />
            {wifi && (wifi.txMbps !== null || wifi.rxMbps !== null) && (
              <div className="-mt-0.5 flex justify-between gap-3 pb-1 text-faint">
                <span>Link speed</span>
                <span className="tabular-nums">
                  up {wifi.txMbps !== null ? Math.round(wifi.txMbps) : '—'} · down {wifi.rxMbps !== null ? Math.round(wifi.rxMbps) : '—'} Mbps
                </span>
              </div>
            )}
            <Row label="Laptop CPU" value={health.cpuPct !== null ? `${Math.round(health.cpuPct)}%` : '—'} rating={health.cpuPct !== null ? rateCpu(health.cpuPct) : null} />
            <div className="-mt-0.5 flex justify-between gap-3 pb-1 text-faint">
              <span>Free memory</span>
              <span className="tabular-nums">{health.freeMemMb !== null ? `${formatMem(health.freeMemMb)}${health.totalMemMb ? ` of ${formatMem(health.totalMemMb)}` : ''}` : '—'}</span>
            </div>
          </>
        )}
      </dl>
      <div className="mt-2 text-[11px] text-faint">
        {s.count ? `Based on the last ${s.count} request${s.count === 1 ? '' : 's'} to ${label}.` : `Waiting for requests to ${label}.`}
        {viaServer && s.count > 0 && s.viaDoor === 0 ? ' No server timing came with them, so the parts cannot be split.' : ''}
      </div>
    </div>
  );
}
