'use client';

import Link from '@/components/ui/AppLink';
import { CATEGORY_LABEL } from '@/lib/whatsapp/campaign';
import type { Rates } from '@/lib/whatsapp/cost';
import { inr } from '@/lib/whatsapp/client';
import { CampaignBadge } from '@/components/whatsapp/Badges';
import type { CampaignItem } from '@/components/whatsapp/NewSendParse';

export const MIXED = 'mixed';

const CARD = 'flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-left transition-colors';
const cardClass = (on: boolean) => `${CARD} ${on ? 'border-ink bg-elevated ring-1 ring-ink' : 'border-border-subtle hover:border-faint hover:bg-elevated'}`;

/** Step 1: which campaign (or "mixed": each row names its own). */
export function NewSendCampaignStep({ campaigns, rates, chosen, onChoose, loading, error, onRetry }: {
  campaigns: CampaignItem[] | null;
  rates: Rates | null;
  chosen: string | null;
  onChoose: (id: string) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2" aria-busy="true" aria-label="Loading campaigns">
        <div className="skeleton h-24" />
        <div className="skeleton h-24" />
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-primary/40 bg-destructive/10 px-3 py-2 text-sm text-primary">
        {error}{' '}
        <button type="button" className="font-medium underline" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  if (!campaigns || campaigns.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        There is no campaign to send yet. A campaign is the saved setup of one message.{' '}
        <Link href="/whatsapp/campaigns" className="font-medium text-foreground underline">Open WhatsApp Campaigns</Link> to add one.
      </div>
    );
  }

  const chosenCampaign = campaigns.find((c) => c.id === chosen) ?? null;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Campaign">
        {campaigns.map((c) => {
          const on = chosen === c.id;
          const cols = [...new Set(['Phone', ...c.params.map((p) => p.col.trim()).filter(Boolean)])];
          return (
            <label key={c.id} className={cardClass(on)}>
              <input type="radio" name="newsend-campaign" className="mt-1" checked={on} onChange={() => onChoose(c.id)} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium text-foreground">{c.name}</span>
                  <CampaignBadge status={c.status} />
                </span>
                <span className="mt-0.5 block break-words text-xs text-muted-foreground">
                  {c.providerCampaignName} · {CATEGORY_LABEL[c.category]}
                  {rates ? ` · ${inr(rates[c.category])} + GST each` : ''}
                </span>
                <span className="mt-1 block text-xs text-faint">needs {cols.join(', ')}</span>
                {c.status === 'DRAFT' && <span className="mt-1 block text-xs text-warning">Not tested yet: tests only</span>}
              </span>
            </label>
          );
        })}
        <label className={cardClass(chosen === MIXED)}>
          <input type="radio" name="newsend-campaign" className="mt-1" checked={chosen === MIXED} onChange={() => onChoose(MIXED)} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">Mixed: each row picks its campaign</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">My list has a <b>Template</b> column, like the old sheet. Each row names its campaign there.</span>
          </span>
        </label>
      </div>
      {chosenCampaign?.status === 'DRAFT' && (
        <div role="note" className="mt-3 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">
          <b className="text-warning">Real sends are locked until one test message is accepted.</b>{' '}
          <Link href={`/whatsapp/campaigns/${chosenCampaign.id}`} className="font-medium underline">Open the campaign to send a test</Link>.
        </div>
      )}
    </>
  );
}
