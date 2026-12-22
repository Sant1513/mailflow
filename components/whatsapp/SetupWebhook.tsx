'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Check, Copy } from 'lucide-react';
import { ToneBadge } from '@/components/whatsapp/Badges';
import { ConfirmDialog } from '@/components/whatsapp/SendsConfirm';
import { waFetch, istShort, plural } from '@/lib/whatsapp/client';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';

/**
 * Setup 3: delivery results (the webhook). The address carries a secret, so it is shown once, right after it is made, and the server keeps only
 * a fingerprint of it. `onChanged` reloads the page's numbers (the address now exists).
 */
export function SetupWebhook({ provider, webhook, onChanged }: { provider: ProviderSummary; webhook: { count: number; lastAt: string | null; matched: number }; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);

  async function make() {
    setBusy(true);
    setError(null);
    try {
      const r = await waFetch<{ url: string }>('/api/whatsapp/setup/webhook', { method: 'POST' });
      setUrl(r.url);
      setCopied(false);
      setAsking(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The address could not be made.');
      setAsking(false);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success('Address copied.');
    } catch {
      // No clipboard permission: select the text so Ctrl+C works.
      box.current?.select();
      toast.message('Press Ctrl+C to copy the selected address.');
    }
  }

  return (
    <section className="panel p-4" aria-label="Delivery results">
      <h2 className="font-heading text-base font-semibold text-foreground">3. Delivery results</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        AiSensy can tell MailFlow when a message was delivered or read, by calling a private web address (a webhook) that only MailFlow and AiSensy know. Make that address here, then paste it into AiSensy&apos;s webhook settings.
        When AiSensy reports a message as delivered, read or failed, MailFlow moves that message on and the Delivered and Read numbers, the cost so far and the daily report follow. AiSensy has no page where MailFlow can look a status up, so this address is the only way.
        Until the first report arrives, a send shows only &quot;Handed to WhatsApp&quot;.
      </p>

      <dl className="mt-3 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Address</dt>
        <dd>{provider.webhookReady ? <ToneBadge tone="success">Made</ToneBadge> : <ToneBadge tone="warning">Not made yet</ToneBadge>}</dd>
        <dt className="text-muted-foreground">AiSensy has called</dt>
        <dd className="text-foreground">
          {webhook.count > 0 ? `${plural(webhook.count, 'time')}, the last ${istShort(webhook.lastAt)}` : <span className="text-muted-foreground">Not yet{provider.webhookReady ? ': paste the address into AiSensy and send a test' : ''}</span>}
        </dd>
        {webhook.count > 0 && (
          <>
            <dt className="text-muted-foreground">Tied to a message</dt>
            <dd className="text-foreground">
              {webhook.matched > 0 ? plural(webhook.matched, 'report') : <span className="text-muted-foreground">None yet</span>}
              {webhook.matched < webhook.count && <span className="text-muted-foreground"> ({webhook.count - webhook.matched} could not be tied to a message sent from MailFlow; they are kept)</span>}
            </dd>
          </>
        )}
      </dl>

      {url && (
        <div className="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3" role="status">
          <p className="text-sm font-medium text-foreground">Shown only now. Paste it into AiSensy&apos;s webhook settings. Making a new one stops the old one.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input ref={box} readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="The new address" className="min-w-0 flex-1 rounded border bg-background px-2 py-1.5 font-mono text-xs" />
            <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={() => void copy()}>
              {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />} {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <button type="button" className="mt-2 text-xs text-muted-foreground hover:underline" onClick={() => setUrl(null)}>I have pasted it: hide the address</button>
        </div>
      )}

      {error && <p className="mt-3 text-sm text-primary" role="alert">{error}</p>}
      <div className="mt-4">
        <button type="button" className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => (provider.webhookReady ? setAsking(true) : void make())}>
          {busy ? 'Making…' : provider.webhookReady ? 'Make a new address' : 'Make an address'}
        </button>
      </div>

      {asking && (
        <ConfirmDialog title="Make a new address?" confirmLabel="Make a new address" cancelLabel="Keep the old one" danger busy={busy} onConfirm={() => void make()} onClose={() => setAsking(false)}>
          <p>The old address stops working at once. AiSensy cannot report deliveries again until you paste the new address into its webhook settings.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
