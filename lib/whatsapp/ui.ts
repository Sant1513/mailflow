/** Words and colours for statuses, in one place so pages, exports and the Slack report say the same thing (docs/whatsapp-sender/DESIGN.md, 8.2). */
export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export const RECIPIENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  QUEUED: { label: 'Waiting', tone: 'neutral' },
  SENDING: { label: 'Sending', tone: 'info' },
  ACCEPTED: { label: 'Handed to WhatsApp', tone: 'info' },
  DELIVERED: { label: 'Delivered', tone: 'success' },
  READ: { label: 'Read', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  SKIPPED: { label: 'Skipped', tone: 'warning' },
  UNCERTAIN: { label: 'Check needed', tone: 'warning' },
};

export const SEND_STATUS: Record<string, { label: string; tone: Tone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  SCHEDULED: { label: 'Scheduled', tone: 'info' },
  SENDING: { label: 'Sending', tone: 'info' },
  PAUSED: { label: 'Paused', tone: 'warning' },
  COMPLETED: { label: 'Completed', tone: 'success' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export const CAMPAIGN_STATUS: Record<string, { label: string; tone: Tone }> = {
  READY: { label: 'Ready', tone: 'success' },
  DRAFT: { label: 'Not tested yet', tone: 'warning' },
  ARCHIVED: { label: 'Archived', tone: 'neutral' },
};

export const statusLabel = (s: string) => RECIPIENT_STATUS[s]?.label ?? s;

/** A failed row can be tried again when AiSensy's own error (not the person's data) was the cause. */
export const RETRYABLE_REASONS = ['PROVIDER'];
