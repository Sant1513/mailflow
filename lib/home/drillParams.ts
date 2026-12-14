import type { Channel } from '@/lib/home/filters';

/** Pure (no database): the parameters of the Home drill lists, so a tile and its list are built from one place and client code can import this. */
export const HOME_METRICS = ['sent', 'people', 'delivered', 'bounced', 'unsub'] as const;
export type HomeMetric = (typeof HOME_METRICS)[number];

export function homeDrillParams(o: { metric: HomeMetric; channel: Channel; from: Date; to: Date; scopeOrg?: boolean; accountId?: string; category?: string }): Record<string, string | boolean | undefined> {
  return {
    metric: o.metric,
    channel: o.channel,
    since: o.from.toISOString(),
    until: o.to.toISOString(),
    scope: o.scopeOrg ? 'org' : undefined,
    accountId: o.accountId,
    category: o.category,
  };
}
