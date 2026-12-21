'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { KeyRound } from 'lucide-react';
import { ToneBadge } from '@/components/whatsapp/Badges';
import { Field, INPUT } from '@/components/whatsapp/SetupField';
import { waFetch, istShort } from '@/lib/whatsapp/client';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';

interface KeyCheck {
  ok: boolean | null;
  message: string;
}

/**
 * Setup 1: the AiSensy connection. The key is write-only: it is typed here, sent once, and the field is cleared; nothing on this page (or any
 * other) ever shows it, only "connected, ends in ####".
 */
export function SetupConnection({ provider, onProvider }: { provider: ProviderSummary; onProvider: (p: ProviderSummary) => void }) {
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<KeyCheck | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!key.trim() || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const r = await waFetch<{ provider: ProviderSummary }>('/api/whatsapp/setup/key', { method: 'POST', json: { key } });
      setKey('');
      setCheck(null);
      onProvider(r.provider);
      toast.success('Key saved. It is stored encrypted and will not be shown again.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'The key could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  async function checkKey() {
    setChecking(true);
    setCheck(null);
    try {
      setCheck(await waFetch<KeyCheck>('/api/whatsapp/setup/check-key', { method: 'POST' }));
    } catch (err) {
      setCheck({ ok: false, message: err instanceof Error ? err.message : 'The check did not work. Try again.' });
    } finally {
      setChecking(false);
    }
  }

  return (
    <section className="panel p-4" aria-label="Connection">
      <h2 className="font-heading text-base font-semibold text-foreground">1. Connection to AiSensy</h2>

      <dl className="mt-3 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Status</dt>
        <dd>
          {provider.connected ? (
            <>
              <ToneBadge tone="success">Connected</ToneBadge>{' '}
              <span className="text-foreground">key ends in <code className="rounded bg-muted px-1 py-0.5 text-xs">{provider.last4 ?? '••••'}</code></span>
              <span className="text-muted-foreground"> · {provider.keySource === 'env' ? 'from the server settings' : 'saved here'}</span>
            </>
          ) : (
            <><ToneBadge tone="warning">Not connected</ToneBadge> <span className="text-muted-foreground">no key is saved yet</span></>
          )}
        </dd>
        <dt className="text-muted-foreground">Last good send</dt>
        <dd className="text-foreground">{provider.lastOkAt ? istShort(provider.lastOkAt) : <span className="text-muted-foreground">None yet</span>}</dd>
        <dt className="text-muted-foreground">Last problem</dt>
        <dd className={provider.lastError ? 'break-words text-primary' : 'text-muted-foreground'}>{provider.lastError || 'None'}</dd>
      </dl>
      {provider.keySource === 'env' && (
        <p className="mt-2 text-xs text-muted-foreground">The key now in use comes from the server&apos;s own settings file. A key saved here takes over from it.</p>
      )}

      <form onSubmit={save} className="mt-4 space-y-2" autoComplete="off">
        <Field label={provider.connected ? 'Replace the key' : 'AiSensy key'} htmlFor="wa-key" problem={saveError} hint="Copy the key from AiSensy → Manage → API key. It is stored encrypted and never shown again.">
          <input
            id="wa-key"
            name="aisensy-key"
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Paste the key here"
            autoComplete="new-password"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            className={`${INPUT} font-mono`}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary !py-1.5 text-xs" disabled={!key.trim() || saving}>
            <KeyRound className="h-3.5 w-3.5" aria-hidden /> {saving ? 'Saving…' : 'Save key'}
          </button>
          <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={() => void checkKey()} disabled={checking || !provider.connected}>
            {checking ? 'Checking…' : 'Check key (sends nothing)'}
          </button>
        </div>
      </form>

      <div aria-live="polite">
        {check && (
          <p
            className={`mt-3 rounded-md border px-3 py-2 text-sm ${check.ok === true ? 'border-success/40 bg-success/10' : check.ok === false ? 'border-destructive/40 bg-destructive/10' : 'border-warning/40 bg-warning/10'} text-foreground`}
            role="status"
          >
            <b>{check.ok === true ? 'The key works. ' : check.ok === false ? 'The key did not pass. ' : 'Could not tell. '}</b>
            {check.message}
          </p>
        )}
      </div>

      <p className="mt-3 text-xs text-faint">If the key was ever pasted in a chat or a script, make a new one in AiSensy after go-live and save it here.</p>
    </section>
  );
}
