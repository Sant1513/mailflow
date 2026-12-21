import type { Category } from '@/lib/whatsapp/campaign';

/**
 * What a send costs, in rupees (docs/whatsapp-sender/DESIGN.md, 4). WhatsApp charges per DELIVERED message, so the number shown before sending
 * is "at most": everything counted as delivered. GST is added on top. The AiSensy invoice is the truth; these rates only drive estimates and are
 * editable in Setup.
 */
export type Rates = Record<Category, number>;

/** India, per delivered message, excluding GST (Meta's list, from 2026-12-21 research). */
export const DEFAULT_RATES: Rates = { MARKETING: 1.09, UTILITY: 0.145, AUTHENTICATION: 0.145 };
export const DEFAULT_GST_PERCENT = 18;

/** Reads rates stored as JSON, filling anything missing or odd from the defaults. */
export function ratesFrom(json: unknown): Rates {
  const o = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
  const pick = (k: Category) => (typeof o[k] === 'number' && Number.isFinite(o[k]) && (o[k] as number) >= 0 ? (o[k] as number) : DEFAULT_RATES[k]);
  return { MARKETING: pick('MARKETING'), UTILITY: pick('UTILITY'), AUTHENTICATION: pick('AUTHENTICATION') };
}

export interface CostLine {
  category: Category;
  count: number;
  rate: number;
  amount: number;
}
export interface CostEstimate {
  lines: CostLine[];
  subtotal: number;
  gst: number;
  gstPercent: number;
  total: number;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function estimateCost(counts: Partial<Record<Category, number>>, rates: Rates, gstPercent = DEFAULT_GST_PERCENT): CostEstimate {
  const lines: CostLine[] = (Object.keys(counts) as Category[])
    .filter((c) => (counts[c] ?? 0) > 0)
    .map((category) => ({ category, count: counts[category]!, rate: rates[category], amount: round4(counts[category]! * rates[category]) }));
  const subtotal = round4(lines.reduce((a, l) => a + l.amount, 0));
  const gst = round4((subtotal * gstPercent) / 100);
  return { lines, subtotal, gst, gstPercent, total: round4(subtotal + gst) };
}

/** "Rs 1.09" for totals (2 decimals); `inr(0.145, 3)` for per-message rates. */
export function inr(amount: number, digits = 2): string {
  return `Rs ${amount.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
