'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from '@/components/ui/AppLink';
import { toast } from 'sonner';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { fmtDateTime } from '@/lib/format';
import { INTENT_WORDS, HIGH_STAKES, UNSURE_BELOW, intentWord, type AccuracyRow } from '@/lib/ai/intentFix';
import { REPLY_INTENTS } from '@/lib/ai/types';

interface Check {
  id: string; conversationId: string; senderEmail: string; subject: string | null; snippet: string;
  aiIntent: string | null; aiIntentConfidence: number | null; createdAt: string;
}
interface Data { days: number; rows: AccuracyRow[]; check: Check[] }

/** Insights → how often the AI's reply labels are right, from the checks people made, and a short list of replies worth a look. */
export default function ReplyLabelsPage() {
  const [days, setDays] = useState(90);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/reply-labels?days=${days}`, { cache: 'no-store' }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    if (res?.status === 403) return setError('Only admins can see this page.');
    if (!res?.ok) return setError(j?.error ?? 'Could not load the reply labels.');
    setError(null);
    setData(j);
  }, [days]);
  useEffect(() => { void load(); }, [load]);

  async function mark(m: Check, intent: string) {
    setBusy(m.id);
    const res = await fetch(`/api/conversations/${m.conversationId}/intent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId: m.id, intent }) }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    setBusy(null);
    if (!res?.ok) return toast.error(j?.error ?? 'Could not save that.');
    toast.success(intent === m.aiIntent ? 'Thanks, noted as right.' : 'Thanks, the label is corrected.');
    void load();
  }

  const checkedTotal = data?.rows.reduce((n, r) => n + r.reviewed, 0) ?? 0;
  const wrongTotal = data?.rows.reduce((n, r) => n + r.wrong, 0) ?? 0;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-heading text-2xl font-bold tracking-tight">Reply labels</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          The AI labels every reply (asks a question, not interested, out of office…). It is wrong sometimes, and the label decides what the team looks at first.
          Anyone can check a label on the conversation page (Right or Wrong); this page counts how often each label was wrong among those checked.
          A check only fixes the record: nothing is reopened, reassigned or answered.
        </p>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {!data && !error && <LoadingScreen />}

      {data && (
        <>
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-heading text-sm font-semibold">
                How often each label was wrong
                <span className="ml-2 font-normal text-muted-foreground">{checkedTotal.toLocaleString()} checked, {wrongTotal.toLocaleString()} wrong</span>
              </h2>
              <label className="flex items-center gap-1 text-xs text-muted-foreground">
                Replies from the last
                <select value={days} onChange={(e) => { setData(null); setDays(Number(e.target.value)); }} className="rounded border bg-background px-1.5 py-1 text-sm text-foreground">
                  {[30, 90, 180, 365].map((d) => (<option key={d} value={d}>{d} days</option>))}
                </select>
              </label>
            </div>
            {data.rows.length === 0 ? (
              <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">No labelled replies in this period.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Label</th>
                      <th className="px-3 py-2 font-medium">Replies</th>
                      <th className="px-3 py-2 font-medium">Checked</th>
                      <th className="px-3 py-2 font-medium">Wrong</th>
                      <th className="px-3 py-2 font-medium" title={`The AI was under ${Math.round(UNSURE_BELOW * 100)}% sure and nobody has checked it`}>Unsure</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.label} className="border-t border-border-subtle">
                        <td className="px-3 py-2">
                          <span className="font-medium">{intentWord(r.label)}</span>
                          {(HIGH_STAKES as string[]).includes(r.label) && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100" title="A wrong label here costs the most, so a sample is listed below">worth checking</span>}
                        </td>
                        <td className="px-3 py-2">{r.total.toLocaleString()}</td>
                        <td className="px-3 py-2">{r.reviewed.toLocaleString()}</td>
                        <td className="px-3 py-2">
                          {r.wrongPct === null ? <span className="text-muted-foreground">not checked yet</span> : <span className={r.wrongPct >= 20 ? 'font-medium text-red-700 dark:text-red-400' : ''}>{r.wrong.toLocaleString()} ({r.wrongPct}%)</span>}
                        </td>
                        <td className="px-3 py-2">{r.unsure ? r.unsure.toLocaleString() : <span className="text-muted-foreground">0</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h2 className="font-heading text-sm font-semibold">Worth a look</h2>
            <p className="max-w-3xl text-xs text-muted-foreground">
              The newest replies with a label where a mistake costs the most (interested, not interested, complaint, needs action) or that the AI was unsure about, and that nobody has checked yet.
            </p>
            {data.check.length === 0 ? (
              <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">Nothing waiting to be checked.</p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {data.check.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-start gap-3 p-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/inbox/${m.conversationId}`} className="font-medium hover:underline">{m.subject || '(no subject)'}</Link>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{intentWord(m.aiIntent)}{m.aiIntentConfidence !== null ? ` · ${Math.round(m.aiIntentConfidence * 100)}%` : ''}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">{m.senderEmail} · {fmtDateTime(m.createdAt)}</div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{m.snippet}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button type="button" disabled={busy === m.id} onClick={() => m.aiIntent && mark(m, m.aiIntent)} className="rounded border px-2.5 py-1 text-xs hover:bg-elevated disabled:opacity-50">Right</button>
                      <select
                        aria-label="It is really"
                        defaultValue=""
                        disabled={busy === m.id}
                        onChange={(e) => e.target.value && mark(m, e.target.value)}
                        className="rounded border bg-background px-1.5 py-1 text-xs"
                      >
                        <option value="" disabled>Wrong: it is…</option>
                        {REPLY_INTENTS.filter((k) => k !== m.aiIntent).map((k) => (<option key={k} value={k}>{INTENT_WORDS[k]}</option>))}
                      </select>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
