'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Field, INPUT } from '@/components/whatsapp/SetupField';
import { waFetch, inr } from '@/lib/whatsapp/client';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';

interface Form {
  endpoint: string;
  defaultUserName: string;
  defaultSource: string;
  repeatDays: string;
  marketing: string;
  utility: string;
  authentication: string;
  gst: string;
}

const fromProvider = (p: ProviderSummary): Form => ({
  endpoint: p.endpoint,
  defaultUserName: p.defaultUserName,
  defaultSource: p.defaultSource ?? '',
  repeatDays: String(p.repeatDays),
  marketing: String(p.rates.MARKETING),
  utility: String(p.rates.UTILITY),
  authentication: String(p.rates.AUTHENTICATION),
  gst: String(p.gstPercent),
});

const toNumber = (s: string) => (s.trim() === '' ? NaN : Number(s));

/** What is wrong with the form, field by field, in plain words. An empty object means it can be saved. */
function problems(f: Form): Partial<Record<keyof Form, string>> {
  const out: Partial<Record<keyof Form, string>> = {};
  if (!/^https:\/\/\S+$/i.test(f.endpoint.trim())) out.endpoint = 'The address must start with https://';
  if (!f.defaultUserName.trim()) out.defaultUserName = 'Type the name people see.';
  else if (f.defaultUserName.trim().length > 60) out.defaultUserName = 'At most 60 characters.';
  if (f.defaultSource.trim().length > 80) out.defaultSource = 'At most 80 characters.';
  const days = toNumber(f.repeatDays);
  if (!Number.isInteger(days) || days < 0 || days > 90) out.repeatDays = 'A whole number from 0 to 90.';
  for (const k of ['marketing', 'utility', 'authentication'] as const) {
    const n = toNumber(f[k]);
    if (!Number.isFinite(n) || n < 0 || n > 1000) out[k] = 'A rupee amount from 0 to 1,000.';
  }
  const gst = toNumber(f.gst);
  if (!Number.isFinite(gst) || gst < 0 || gst > 50) out.gst = 'A percentage from 0 to 50.';
  return out;
}

/** Setup 2: defaults and costs. The rates only drive estimates (what a send costs "at most"); the AiSensy invoice is the truth. */
export function SetupDefaults({ provider, onProvider }: { provider: ProviderSummary; onProvider: (p: ProviderSummary) => void }) {
  const [form, setForm] = useState<Form>(() => fromProvider(provider));
  const [saved, setSaved] = useState<Form>(() => fromProvider(provider));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const bad = problems(form);
  const dirty = (Object.keys(form) as Array<keyof Form>).some((k) => form[k] !== saved[k]);
  const gstFactor = 1 + (Number.isFinite(toNumber(form.gst)) ? toNumber(form.gst) : 0) / 100;
  const withGst = (s: string) => (Number.isFinite(toNumber(s)) ? `${inr(toNumber(s) * gstFactor)} with GST` : '');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (Object.keys(bad).length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await waFetch<{ provider: ProviderSummary }>('/api/whatsapp/setup', {
        method: 'PUT',
        json: {
          endpoint: form.endpoint.trim(),
          defaultUserName: form.defaultUserName.trim(),
          defaultSource: form.defaultSource.trim() || null,
          repeatDays: toNumber(form.repeatDays),
          rates: { MARKETING: toNumber(form.marketing), UTILITY: toNumber(form.utility), AUTHENTICATION: toNumber(form.authentication) },
          gstPercent: toNumber(form.gst),
        },
      });
      const next = fromProvider(r.provider);
      setForm(next);
      setSaved(next);
      onProvider(r.provider);
      toast.success('Saved. New estimates use these rates.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The settings could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-4" aria-label="Defaults and costs">
      <h2 className="font-heading text-base font-semibold text-foreground">2. Defaults and costs</h2>
      <form onSubmit={save} className="mt-3 space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="AiSensy address" htmlFor="wa-endpoint" problem={bad.endpoint} hint="Leave it as it is unless AiSensy tells you to change it.">
              <input id="wa-endpoint" value={form.endpoint} onChange={set('endpoint')} inputMode="url" autoComplete="off" spellCheck={false} className={`${INPUT} font-mono text-xs`} />
            </Field>
          </div>
          <Field label="Name shown in WhatsApp" htmlFor="wa-user" problem={bad.defaultUserName} hint="A campaign can use its own name instead.">
            <input id="wa-user" value={form.defaultUserName} onChange={set('defaultUserName')} maxLength={60} className={INPUT} />
          </Field>
          <Field label="Source" htmlFor="wa-source" problem={bad.defaultSource} hint="Optional label AiSensy keeps with each message.">
            <input id="wa-source" value={form.defaultSource} onChange={set('defaultSource')} maxLength={80} className={INPUT} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Warn when the same campaign goes to a number again within (days)" htmlFor="wa-repeat" problem={bad.repeatDays} hint="0 switches the warning off. A row that would repeat is skipped unless you tick “Send again” on it.">
              <input id="wa-repeat" value={form.repeatDays} onChange={set('repeatDays')} inputMode="numeric" className={`${INPUT} sm:w-32`} />
            </Field>
          </div>
        </div>

        <div>
          <h3 className="text-sm font-medium text-foreground">Price of one delivered message</h3>
          <p className="mb-2 text-xs text-muted-foreground">In rupees, before GST. These only drive the “at most” estimates; the AiSensy invoice is the truth.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Marketing" htmlFor="wa-r-m" problem={bad.marketing} hint={withGst(form.marketing)}>
              <input id="wa-r-m" value={form.marketing} onChange={set('marketing')} inputMode="decimal" className={INPUT} />
            </Field>
            <Field label="Utility" htmlFor="wa-r-u" problem={bad.utility} hint={withGst(form.utility)}>
              <input id="wa-r-u" value={form.utility} onChange={set('utility')} inputMode="decimal" className={INPUT} />
            </Field>
            <Field label="Authentication" htmlFor="wa-r-a" problem={bad.authentication} hint={withGst(form.authentication)}>
              <input id="wa-r-a" value={form.authentication} onChange={set('authentication')} inputMode="decimal" className={INPUT} />
            </Field>
            <Field label="GST (%)" htmlFor="wa-gst" problem={bad.gst}>
              <input id="wa-gst" value={form.gst} onChange={set('gst')} inputMode="decimal" className={INPUT} />
            </Field>
          </div>
        </div>

        {error && <p className="text-sm text-primary" role="alert">{error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn-primary !py-1.5 text-xs" disabled={!dirty || busy || Object.keys(bad).length > 0}>{busy ? 'Saving…' : 'Save'}</button>
          {dirty && !busy && <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => { setForm(saved); setError(null); }}>Undo changes</button>}
        </div>
      </form>
    </section>
  );
}
