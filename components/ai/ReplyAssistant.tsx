'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import Link from '@/components/ui/AppLink';
import { callAi, useAiStatus, UsageLine } from '@/components/ai/useAi';
import { INTENT_WORDS, intentWord, isUnsure } from '@/lib/ai/intentFix';
import { REPLY_INTENTS } from '@/lib/ai/types';

interface Summary {
  summary: string;
  suggestedNextAction: string;
  suggestedStatus: 'OPEN' | 'IN_PROGRESS' | 'WAITING_FOR_STUDENT' | 'RESOLVED' | null;
}

interface Intent {
  intent: string;
  confidence: number;
  reason: string;
}

/**
 * §79 summary card for the conversation sidebar. The suggested status is
 * shown as a button the human presses — it is never applied by itself.
 */
export function AiSummaryCard({
  conversationId,
  currentStatus,
  onApplyStatus,
  latestIntent,
  latestMessageId = null,
  checkedIntent = null,
  canCheck = false,
}: {
  conversationId: string;
  currentStatus: string;
  onApplyStatus: (status: string) => void;
  latestIntent: Intent | null;
  /** The reply the label is about, and the label a person already chose for it (right or wrong). */
  latestMessageId?: string | null;
  checkedIntent?: string | null;
  canCheck?: boolean;
}) {
  const { status, bump } = useAiStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [intent, setIntent] = useState<Intent | null>(latestIntent);
  const [notice, setNotice] = useState<string | null>(null);
  const [checked, setChecked] = useState<string | null>(checkedIntent);
  const [correcting, setCorrecting] = useState(false);

  /** "Right" (the AI's own label) or "wrong, it is …" (another one); null takes the check back. */
  async function check(next: string | null) {
    if (!latestMessageId) return;
    setBusy('check');
    const res = await fetch(`/api/conversations/${conversationId}/intent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId: latestMessageId, intent: next }) }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    setBusy(null);
    if (!res?.ok) return toast.error(j?.error ?? 'Could not save that.');
    setChecked(next);
    setCorrecting(false);
    toast.success(next === null ? 'Check taken back.' : next === intent?.intent ? 'Thanks, noted as right.' : 'Thanks, the label is corrected.');
  }

  async function summarize() {
    setBusy('summary');
    setNotice(null);
    const r = await callAi<Summary>({ action: 'summarize_conversation', conversationId });
    setBusy(null);
    if (!r.ok) return setNotice(r.message);
    bump(r.usage.userToday);
    setSummary(r.data);
  }

  async function classify() {
    setBusy('classify');
    setNotice(null);
    const r = await callAi<Intent>({ action: 'classify_reply', conversationId });
    setBusy(null);
    if (!r.ok) return setNotice(r.message);
    bump(r.usage.userToday);
    setIntent(r.data);
  }

  if (status && !status.enabled) return null;

  return (
    <div className="mb-5 rounded-md border border-border-subtle bg-elevated/30 p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase text-muted-foreground">AI summary</h2>
        <UsageLine status={status} />
      </div>

      {summary ? (
        <div className="text-xs">
          <p>{summary.summary}</p>
          <div className="mt-2 rounded-md border border-border bg-card p-2">
            <div className="text-[11px] font-medium text-muted-foreground">Suggested next action</div>
            <div className="mt-0.5">{summary.suggestedNextAction}</div>
            {summary.suggestedStatus && summary.suggestedStatus !== currentStatus && (
              <button
                onClick={() => {
                  onApplyStatus(summary.suggestedStatus as string);
                  toast.success(`Status set to ${summary.suggestedStatus?.replace(/_/g, ' ').toLowerCase()}`);
                }}
                className="btn-secondary mt-2 !py-1 text-[11px]"
              >
                Mark as {summary.suggestedStatus.replace(/_/g, ' ').toLowerCase()}
              </button>
            )}
          </div>
          <button onClick={summarize} disabled={!!busy} className="mt-2 text-[11px] text-muted-foreground hover:text-foreground">
            {busy === 'summary' ? 'Summarising…' : 'Refresh summary'}
          </button>
        </div>
      ) : (
        <button onClick={summarize} disabled={!!busy} className="btn-secondary w-full !py-1.5 text-xs">
          {busy === 'summary' ? 'Summarising…' : 'Summarise conversation'}
        </button>
      )}

      <div className="mt-3 border-t border-border-subtle pt-2 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-muted-foreground">Latest reply intent</span>
          <button onClick={classify} disabled={!!busy} className="text-[11px] text-muted-foreground hover:text-foreground">
            {busy === 'classify' ? 'Classifying…' : intent ? 'Re-classify' : 'Classify'}
          </button>
        </div>
        {intent ? (
          <div className="mt-1">
            <span className={`badge ${checked ? 'badge-info' : isUnsure({ aiIntent: intent.intent, aiIntentConfidence: intent.confidence }) ? 'badge-warning' : 'badge-info'}`}>{intentWord(checked ?? intent.intent).toLowerCase()}</span>
            {checked ? (
              <span className="ml-2 text-faint">{checked === intent.intent ? 'checked by a person: right' : `corrected by a person (the AI said ${intentWord(intent.intent).toLowerCase()})`}</span>
            ) : (
              <span className="ml-2 text-faint">
                {isUnsure({ aiIntent: intent.intent, aiIntentConfidence: intent.confidence }) ? 'unsure, please check · ' : ''}{Math.round(intent.confidence * 100)}% · {intent.reason}
              </span>
            )}
            {canCheck && latestMessageId && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {!checked && !correcting && (
                  <>
                    <span className="text-[11px] text-muted-foreground">Is this label right?</span>
                    <button onClick={() => check(intent.intent)} disabled={!!busy} className="btn-secondary !py-0.5 text-[11px]">Right</button>
                    <button onClick={() => setCorrecting(true)} disabled={!!busy} className="btn-secondary !py-0.5 text-[11px]">Wrong</button>
                  </>
                )}
                {checked && !correcting && (
                  <>
                    <button onClick={() => setCorrecting(true)} disabled={!!busy} className="text-[11px] text-muted-foreground hover:text-foreground">Change</button>
                    <button onClick={() => check(null)} disabled={!!busy} className="text-[11px] text-muted-foreground hover:text-foreground">Take back</button>
                  </>
                )}
                {correcting && (
                  <>
                    <label className="text-[11px] text-muted-foreground" htmlFor="intent-fix">It is really:</label>
                    <select id="intent-fix" defaultValue="" onChange={(e) => e.target.value && check(e.target.value)} disabled={!!busy} className="rounded-md border bg-background px-1.5 py-0.5 text-[11px]">
                      <option value="" disabled>Choose…</option>
                      {REPLY_INTENTS.map((k) => (<option key={k} value={k}>{INTENT_WORDS[k]}</option>))}
                    </select>
                    <button onClick={() => setCorrecting(false)} className="text-[11px] text-muted-foreground hover:text-foreground">Cancel</button>
                  </>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-1 text-faint">Not classified yet.</div>
        )}
      </div>

      {notice && <p className="mt-2 text-xs text-warning">{notice}</p>}
      <p className="mt-2 text-[11px] text-faint">Suggestions only — you decide what to apply. <Link href="/reply-labels" className="underline hover:text-foreground">How accurate are the labels?</Link></p>
    </div>
  );
}

/**
 * §78 "[ AI Suggest Reply ]" — sits above the composer. The draft goes into
 * the textarea only on Insert; sending stays the same human-only button.
 */
export function ReplyAssistant({
  conversationId,
  onInsert,
}: {
  conversationId: string;
  onInsert: (text: string) => void;
}) {
  const { status, bump } = useAiStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function suggest(style: 'default' | 'shorter' | 'formal') {
    setBusy(style);
    setNotice(null);
    const r = await callAi<{ text: string }>({ action: 'suggest_reply', conversationId, style });
    setBusy(null);
    if (!r.ok) return setNotice(r.message);
    bump(r.usage.userToday);
    setDraft(r.data.text);
  }

  if (status && !status.enabled) return null;

  return (
    <div className="mb-2">
      {draft === null ? (
        <div className="flex items-center gap-2">
          <button onClick={() => suggest('default')} disabled={!!busy} className="btn-secondary !py-1 text-[11px]">
            {busy ? 'Drafting…' : 'AI suggest reply'}
          </button>
          {notice && <span className="text-[11px] text-warning">{notice}</span>}
        </div>
      ) : (
        <div className="rounded-md border border-border-subtle bg-elevated/30 p-2 text-xs">
          <div className="mb-1 text-[11px] font-medium text-muted-foreground">AI draft — review before inserting</div>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-sans">{draft}</pre>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              onClick={() => {
                onInsert(draft);
                setDraft(null);
              }}
              className="btn-primary !py-1 text-[11px]"
            >
              Insert reply
            </button>
            <button onClick={() => suggest('default')} disabled={!!busy} className="btn-secondary !py-1 text-[11px]">
              {busy === 'default' ? '…' : 'Regenerate'}
            </button>
            <button onClick={() => suggest('shorter')} disabled={!!busy} className="btn-secondary !py-1 text-[11px]">
              {busy === 'shorter' ? '…' : 'Make shorter'}
            </button>
            <button onClick={() => suggest('formal')} disabled={!!busy} className="btn-secondary !py-1 text-[11px]">
              {busy === 'formal' ? '…' : 'More formal'}
            </button>
            <button onClick={() => setDraft(null)} className="text-[11px] text-muted-foreground hover:text-foreground">
              Discard
            </button>
          </div>
          {notice && <p className="mt-1 text-[11px] text-warning">{notice}</p>}
        </div>
      )}
    </div>
  );
}
