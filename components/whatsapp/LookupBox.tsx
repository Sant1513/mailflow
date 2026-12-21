'use client';

import { useState } from 'react';
import { Search } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { RecipientBadge, TestTag } from '@/components/whatsapp/Badges';
import { waFetch, istShort, plural } from '@/lib/whatsapp/client';
import type { lookupPhone } from '@/lib/whatsapp/sends';

type Lookup = Awaited<ReturnType<typeof lookupPhone>>;

const OPT_OUT_WORDS: Record<string, string> = {
  STOP_REPLY: 'They replied STOP.',
  PROVIDER: 'AiSensy reported that they do not want messages.',
  BLOCKED: 'They blocked the number.',
  MANUAL: 'Added to the list by hand.',
  IMPORTED: 'Came in with an imported list.',
};

/** "Look up a number": type a phone, see every WhatsApp message ever sent to it, from which send, and what happened. */
export function LookupBox() {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Lookup | null>(null);

  async function go(e?: React.FormEvent) {
    e?.preventDefault();
    const typed = phone.trim();
    if (!typed || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await waFetch<Lookup>(`/api/whatsapp/lookup?phone=${encodeURIComponent(typed)}`));
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : 'The look-up did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-4" aria-label="Look up a number">
      <h2 className="font-heading text-base font-semibold text-foreground">Look up a number</h2>
      <p className="mt-1 text-sm text-muted-foreground">Type a phone number to see every WhatsApp message MailFlow sent to it, from which send, and what happened.</p>
      <form onSubmit={go} className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={phone}
          onChange={(e) => { setPhone(e.target.value); if (!e.target.value.trim()) { setResult(null); setError(null); } }}
          placeholder="e.g. 9000000001"
          inputMode="tel"
          autoComplete="off"
          aria-label="Phone number to look up"
          className="w-full rounded border bg-background px-2 py-1.5 text-sm sm:w-64"
        />
        <button type="submit" className="btn-secondary !py-1.5 text-xs" disabled={busy || !phone.trim()}>
          <Search className="h-3.5 w-3.5" aria-hidden /> {busy ? 'Looking…' : 'Look up'}
        </button>
      </form>

      <div aria-live="polite">
        {error && <p className="mt-3 text-sm text-primary" role="alert">{error}</p>}
        {result && <LookupResult result={result} />}
      </div>
    </section>
  );
}

function LookupResult({ result }: { result: Lookup }) {
  const n = result.messages.length;
  return (
    <div className="mt-3 space-y-2">
      <div className="text-sm font-medium text-foreground">
        {result.phone}: {n === 0 ? 'no WhatsApp message has been sent to this number yet.' : `${plural(n, 'message')}${n >= 100 ? ' (the latest 100)' : ''}`}
      </div>
      {result.optedOut && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="status" style={{ color: 'hsl(var(--warning-text))' }}>
          <b>Opted out.</b> This number is on the opted-out list (since {istShort(result.optedOut.at)}). {OPT_OUT_WORDS[result.optedOut.reason] ?? ''} MailFlow skips it in every send.
        </div>
      )}
      {n > 0 && (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Send</th>
                <th className="px-3 py-2 font-medium">Campaign</th>
                <th className="px-3 py-2 font-medium">What happened</th>
                <th className="px-3 py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {result.messages.map((m, i) => (
                <tr key={`${m.sendId}-${i}`} className="border-t border-border-subtle align-top">
                  <td className="px-3 py-2">
                    <Link href={`/whatsapp/sends/${m.sendId}`} className="font-medium text-foreground hover:underline">{m.sendName}</Link>
                    {m.isTest && <> <TestTag /></>}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{m.campaign ?? 'Mixed sheet'}</td>
                  <td className="px-3 py-2">
                    <RecipientBadge status={m.status} />
                    {m.reason && <div className="mt-0.5 max-w-xs text-xs text-muted-foreground">{m.reason}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{istShort(m.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
