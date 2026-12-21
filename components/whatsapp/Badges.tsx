import { CAMPAIGN_STATUS, RECIPIENT_STATUS, SEND_STATUS, type Tone } from '@/lib/whatsapp/ui';

const TONE: Record<Tone, string> = {
  success: 'badge badge-success',
  warning: 'badge badge-warning',
  danger: 'badge badge-danger',
  info: 'badge badge-info',
  neutral: 'badge badge-neutral',
};

export function ToneBadge({ tone, children, title }: { tone: Tone; children: React.ReactNode; title?: string }) {
  return <span className={TONE[tone]} title={title}>{children}</span>;
}

const lookup = (map: Record<string, { label: string; tone: Tone }>, key: string) => map[key] ?? { label: key, tone: 'neutral' as Tone };

export function RecipientBadge({ status, title }: { status: string; title?: string }) {
  const s = lookup(RECIPIENT_STATUS, status);
  return <ToneBadge tone={s.tone} title={title}>{s.label}</ToneBadge>;
}
export function SendBadge({ status, title }: { status: string; title?: string }) {
  const s = lookup(SEND_STATUS, status);
  return <ToneBadge tone={s.tone} title={title}>{s.label}</ToneBadge>;
}
export function CampaignBadge({ status }: { status: string }) {
  const s = lookup(CAMPAIGN_STATUS, status);
  return <ToneBadge tone={s.tone}>{s.label}</ToneBadge>;
}
/** The "Test" tag on a send that was a test message. */
export function TestTag() {
  return <span className="badge badge-neutral">Test</span>;
}
