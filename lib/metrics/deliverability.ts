import type { MetricScope, MetricWindow, Rated } from '@/lib/metrics/types';

/**
 * Bounce and unsubscribe rate per channel, same cohort (INS-01, INS-02, INS-06).
 * SKELETON: signatures are stable; bodies arrive in the next commits.
 */
export interface ChannelDeliverability {
  channel: 'campaign' | 'recruiter';
  sent: number;
  delivered: number;
  bounced: number;
  unsubscribed: number;
  bounceRate: Rated;
  unsubscribeRate: Rated;
  /** Opened and clicked as defined in lib/metrics/engagement.ts (recruiter: counted opens, individual copies). */
  opened: Rated;
}

export interface DeliverabilityByChannel {
  channels: ChannelDeliverability[];
  /** Both channels in one cohort (emails added up, not averaged). */
  total: { sent: number; delivered: number; bounced: number; unsubscribed: number; bounceRate: Rated; unsubscribeRate: Rated };
}

export function deliverabilityByChannel(_scope: MetricScope, _win: MetricWindow, _opts?: { includeRecruiter?: boolean }): Promise<DeliverabilityByChannel> {
  throw new Error('metrics.deliverabilityByChannel: not implemented yet');
}
