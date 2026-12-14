'use client';

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DomainAuth } from '@/lib/home/dnsCache';

/**
 * Sender authentication (SPF, DKIM, DMARC) per sending domain, with when it was checked (INS-13). The answer is cached on the server
 * for six hours; "Check again" asks for a fresh lookup (at most once a minute per domain). A lookup that could not run says
 * "could not check" and keeps the last good answer: a DNS blip is never shown as a failure.
 */
const STATE: Record<string, { cls: string; text: string }> = {
  ok: { cls: 'badge-success', text: 'OK' },
  warn: { cls: 'badge-warning', text: 'Check' },
  bad: { cls: 'badge-danger', text: 'Missing' },
  unknown: { cls: 'badge-neutral', text: 'Could not check' },
};

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

export function DnsAuthCard({ initial, canRecheck }: { initial: DomainAuth[]; canRecheck: boolean }) {
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function recheck(domain: string) {
    setBusy(domain);
    setError(null);
    try {
      const res = await fetch('/api/deliverability-health/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not check again.');
      setItems((xs) => xs.map((x) => (x.domain === domain ? (data.auth as DomainAuth) : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check again.');
    } finally {
      setBusy(null);
    }
  }

  if (items.length === 0) return <p className="mt-2 text-sm text-muted-foreground">No sending domain to check.</p>;
  return (
    <div className="mt-3 space-y-3">
      {items.map((d) => (
        <div key={d.domain} className="rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-foreground">{d.domain}</div>
            <div className="flex items-center gap-2 text-[11px] text-faint">
              <span>checked {when(d.checkedAt)} (India time)</span>
              {canRecheck && (
                <button type="button" onClick={() => recheck(d.domain)} disabled={busy === d.domain} className="btn-secondary flex items-center gap-1 px-2 py-1 text-[11px]" aria-label={`Check ${d.domain} again`}>
                  <RefreshCw size={11} className={busy === d.domain ? 'animate-spin' : ''} aria-hidden /> Check again
                </button>
              )}
            </div>
          </div>
          <ul className="mt-2 grid gap-2 sm:grid-cols-3">
            {d.checks.map((c) => {
              const st = STATE[c.state] ?? STATE.unknown!;
              return (
                <li key={c.label} className="rounded-md bg-muted/50 p-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">{c.label}</span>
                    <span className={`badge ${st.cls}`}>{st.text}</span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{c.detail}</p>
                  {c.verifiedAt && <p className="mt-0.5 text-[10px] text-faint">last confirmed {when(c.verifiedAt)}</p>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
