import type { BounceLevel } from '@/lib/home/thresholds';

/** Small formatting helpers shared by the Home and Deliverability & Health components (pure: safe in server and client components). */

export const fmtInt = (n: number): string => n.toLocaleString('en-IN');

export const fmtPct = (p: number | null | undefined, digits = 1): string => (p === null || p === undefined ? '—' : `${p.toFixed(digits).replace(/\.0+$/, '')}%`);

const IST: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Kolkata' };

/** "Mon, 14 Dec, 3:12 pm" in India time. */
export const istStamp = (iso: string | Date | null | undefined): string => {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
};

/** "14 Dec 2026" in India time. */
export const istDate = (iso: string | Date): string => (typeof iso === 'string' ? new Date(iso) : iso).toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' });

/** "3 h ago", "2 days ago" from two instants. */
export function agoText(iso: string | null | undefined, nowIso: string): string {
  if (!iso) return 'never';
  const mins = Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(iso)) / 60_000));
  if (mins < 2) return 'just now';
  if (mins < 90) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Text colour and badge class of a bounce level. */
export const LEVEL_TEXT: Record<BounceLevel, string> = {
  none: 'text-faint',
  ok: 'text-success',
  watch: 'text-warning',
  high: 'text-destructive',
  rest: 'text-destructive',
};
export const LEVEL_BADGE: Record<BounceLevel, string> = {
  none: 'badge-neutral',
  ok: 'badge-success',
  watch: 'badge-warning',
  high: 'badge-danger',
  rest: 'badge-danger',
};
export const TONE_BADGE: Record<'good' | 'warn' | 'bad' | 'info', string> = {
  good: 'badge-success',
  warn: 'badge-warning',
  bad: 'badge-danger',
  info: 'badge-info',
};
