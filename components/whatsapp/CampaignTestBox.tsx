'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Send } from 'lucide-react';
import { WaFetchError, waFetch, inr, istShort } from '@/lib/whatsapp/client';
import { cleanPhone, formatPhone } from '@/lib/whatsapp/phone';
import type { CampaignView } from '@/lib/whatsapp/campaign';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';
import { Section, INPUT, errorText } from '@/components/whatsapp/CampaignShared';

interface TestAnswer {
  ok: boolean;
  status?: string;
  message: string;
}

/** What the test route answers; a refused test is a 422 whose body still carries the words to show. */
function answerOf(err: unknown): TestAnswer {
  if (err instanceof WaFetchError) {
    const body = err.body as { message?: unknown; error?: unknown } | null;
    if (body && typeof body.message === 'string' && body.message) return { ok: false, message: body.message };
  }
  return { ok: false, message: errorText(err) };
}

/**
 * "Test message": ONE real WhatsApp message to the number typed here, with the examples of the saved campaign. It costs the normal rate.
 * An accepted test is what turns "Not tested yet" into "Ready", so `onTested` makes the editor load the campaign again.
 */
export function CampaignTestBox({
  campaign,
  provider,
  unsaved,
  problems,
  readOnly,
  onTested,
}: {
  campaign: CampaignView | null;
  provider: ProviderSummary;
  /** There are changes on screen that are not saved (a test always uses the saved campaign). */
  unsaved: boolean;
  /** Plain-words problems of the saved campaign that stop it from sending. */
  problems: string[];
  readOnly: boolean;
  onTested: () => void;
}) {
  const [phone, setPhone] = useState('');
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<TestAnswer | null>(null);

  const cleaned = phone.trim() ? cleanPhone(phone) : null;
  const saveFirst = !campaign || unsaved;
  const reason = readOnly
    ? 'You are viewing as another user, so nothing can be sent from here.'
    : !campaign || unsaved
      ? 'Save first'
      : campaign.status === 'ARCHIVED'
        ? 'Restore this campaign first'
        : problems.length
          ? `Finish the campaign first: ${problems[0]}`
          : !cleaned
            ? 'Type a number to test with'
            : !cleaned.ok
              ? cleaned.error
              : null;

  const rate = provider.rates[campaign?.category ?? 'UTILITY'];
  const withGst = rate * (1 + provider.gstPercent / 100);

  async function send() {
    if (!campaign || !cleaned || !cleaned.ok || reason) return;
    const to = formatPhone(cleaned.e164);
    if (!window.confirm(`Send one real WhatsApp message to ${to}?\n\nIt is a real message at the normal rate (about ${inr(withGst)} with GST). Check the number is right.`)) return;
    setSending(true);
    setAnswer(null);
    try {
      const r = await waFetch<TestAnswer>(`/api/whatsapp/campaigns/${campaign.id}/test`, { method: 'POST', json: { phone: phone.trim() } });
      setAnswer({ ok: r.ok, status: r.status, message: r.message });
      if (r.ok) {
        toast.success('Test message handed to WhatsApp.');
        onTested();
      }
    } catch (e) {
      setAnswer(answerOf(e));
    } finally {
      setSending(false);
    }
  }

  return (
    <Section title="Test message">
      <p className="text-sm text-muted-foreground">
        A test is <b className="text-foreground">one real WhatsApp message</b> to the number you type, using the examples from step 3. It costs the normal rate (about {inr(withGst)} with GST) and shows in Sends marked Test.
        {campaign?.status === 'DRAFT' ? ' Until one test is accepted, this campaign can only send tests.' : ''}
      </p>
      {provider.mode === 'mock' ? <p className="mt-2 rounded border border-dashed px-2 py-1 text-xs text-muted-foreground">Preview mode: this server never sends a message to anyone, so a test only shows how the screen behaves.</p> : null}
      {campaign && campaign.keyMode === 'DEFAULT' && !provider.connected && provider.mode === 'live' ? <p className="mt-2 text-xs" style={{ color: 'hsl(var(--warning-text))' }}>No AiSensy key is saved yet. A Super Admin adds it under Setup first.</p> : null}

      <label htmlFor="campaign-test-phone" className="mb-1 mt-3 block text-xs font-medium text-foreground">Number to test with</label>
      <input
        id="campaign-test-phone"
        className={INPUT}
        inputMode="tel"
        autoComplete="off"
        value={phone}
        placeholder="e.g. 90000 00001 or +971 50 123 4567"
        disabled={readOnly}
        onChange={(e) => {
          setPhone(e.target.value);
          setAnswer(null);
        }}
      />
      {provider.testNumbers.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Used before:</span>
          {provider.testNumbers.map((n) => (
            <button
              key={n}
              type="button"
              disabled={readOnly}
              onClick={() => {
                setPhone(n);
                setAnswer(null);
              }}
              className="rounded-full border px-2 py-0.5 text-xs text-foreground hover:bg-elevated disabled:opacity-50"
            >
              {formatPhone(n)}
            </button>
          ))}
        </div>
      ) : null}
      <div className="mt-1 min-h-[1.25rem] text-xs" aria-live="polite">
        {cleaned ? (
          cleaned.ok ? (
            <span className="text-muted-foreground">Will go to <b className="text-foreground">{formatPhone(cleaned.e164)}</b>. Check it is right.</span>
          ) : (
            <span style={{ color: 'hsl(var(--warning-text))' }}>{cleaned.error}</span>
          )
        ) : null}
      </div>

      <button type="button" onClick={() => void send()} disabled={!!reason || sending} title={reason ?? undefined} className="btn-primary mt-2 !px-4 !py-1.5 text-sm">
        <Send size={14} aria-hidden /> {sending ? 'Sending…' : 'Send test message'}
      </button>
      {saveFirst && !readOnly ? <p className="mt-1.5 text-xs text-muted-foreground">Save first: a test uses the saved campaign, not what is on screen.</p> : reason && !sending && cleaned?.ok ? <p className="mt-1.5 text-xs text-muted-foreground">{reason}</p> : null}

      {answer ? (
        <div role="status" className={`mt-3 rounded-lg border px-3 py-2 text-sm text-foreground ${answer.ok ? 'border-success/50 bg-success/10' : 'border-destructive/40 bg-destructive/10'}`}>
          <b>{answer.ok ? 'Test accepted. ' : 'Test not sent. '}</b>
          {answer.message}
        </div>
      ) : null}
      {campaign?.testedAt ? <p className="mt-2 text-xs text-faint">Last accepted test: {istShort(campaign.testedAt)}.</p> : null}
    </Section>
  );
}
