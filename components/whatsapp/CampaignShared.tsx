import type { ReactNode } from 'react';
import { CATEGORY_LABEL, type Category, type CampaignView } from '@/lib/whatsapp/campaign';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';
import { ToneBadge } from '@/components/whatsapp/Badges';
import { WaFetchError, inr } from '@/lib/whatsapp/client';

/** Types, small parts and words shared by the Campaigns screens (list and editor). */

export interface CampaignUsage {
  sends: number;
  lastAt: string | null;
}
export type CampaignListItem = CampaignView & { usage: CampaignUsage };
export interface CampaignListResponse {
  campaigns: CampaignListItem[];
  provider: ProviderSummary;
}
export interface CampaignHistoryItem {
  version: number;
  summary: string;
  at: string;
  by: string | null;
}
export interface CampaignDetailResponse {
  campaign: CampaignView;
  history: CampaignHistoryItem[];
  provider: ProviderSummary;
}

export const INPUT = 'w-full rounded border bg-background px-2 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-60';
export const INPUT_MONO = `${INPUT} font-mono`;

/** The words of a failed call. A rejected form comes back with the first reasons, which are more useful than "Validation failed". */
export function errorText(err: unknown): string {
  if (err instanceof WaFetchError) {
    const issues = (err.body as { issues?: Array<{ message?: string }> } | null)?.issues;
    const first = Array.isArray(issues) ? issues.map((i) => i.message).filter((m): m is string => !!m) : [];
    if (err.message === 'Validation failed' && first.length) return first.slice(0, 2).join(' ');
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong. Try again.';
}

export const rateText = (provider: ProviderSummary, category: Category) => `${inr(provider.rates[category])} per delivered message`;

export function CategoryBadge({ category }: { category: Category }) {
  return <ToneBadge tone={category === 'MARKETING' ? 'warning' : 'info'}>{CATEGORY_LABEL[category]}</ToneBadge>;
}

/** A labelled form field with a line of help under it. */
export function Field({ label, htmlFor, hint, children, className = '' }: { label: ReactNode; htmlFor?: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-foreground">{label}</label>
      {children}
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

/** One numbered card of the editor. */
export function Section({ title, children, className = '' }: { title: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel p-4 sm:p-5 ${className}`}>
      <h2 className="mb-3 font-heading text-sm font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

/** The red box a failed load shows, with a way to try again. */
export function CampaignLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="max-w-xl rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-foreground">
      <p className="font-medium">Could not load this page</p>
      <p className="mt-1 text-muted-foreground">{message}</p>
      <button type="button" onClick={onRetry} className="btn-secondary mt-3 !px-3 !py-1 text-xs">Try again</button>
    </div>
  );
}

/** Grey blocks while a page loads. */
export function CampaignSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-24 animate-pulse rounded-lg bg-muted" />
      ))}
    </div>
  );
}
