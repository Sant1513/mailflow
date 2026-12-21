'use client';

import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { inr, istShort, plural } from '@/lib/whatsapp/client';

/** "Send N messages as '<name>'?": the last look before anything goes out. The server's own refusals appear inside it. */
export function NewSendConfirm({ name, willSend, skipped, campaigns, costTotal, scheduledAt, submitting, error, canRetry = true, onCancel, onConfirm }: {
  name: string;
  willSend: number;
  skipped: number;
  campaigns: string[];
  costTotal: number;
  /** ISO time when the send is set for later, else null. */
  scheduledAt: string | null;
  submitting: boolean;
  error: string | null;
  /** False after a refusal that pressing the button again cannot change (the name was taken). */
  canRetry?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;
  const cancelFn = useRef(onCancel);
  cancelFn.current = onCancel;

  // Focus goes into the dialog, stays in it, and returns to the button that opened it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submittingRef.current) {
        e.preventDefault();
        cancelFn.current();
        return;
      }
      if (e.key !== 'Tab' || !boxRef.current) return;
      const items = Array.from(boxRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, select, textarea'));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, []);

  const title = `Send ${plural(willSend, 'message')} as '${name}'?`;
  const campaignText = campaigns.length === 1 ? 'Campaign' : 'Campaigns';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) onCancel(); }}
    >
      <div ref={boxRef} role="dialog" aria-modal="true" aria-labelledby="newsend-confirm-title" aria-describedby="newsend-confirm-body" className="w-full max-w-md rounded-lg border bg-card p-5 shadow-xl">
        <h2 id="newsend-confirm-title" className="font-heading text-lg font-bold text-foreground">{title}</h2>
        <div id="newsend-confirm-body" className="mt-3 space-y-2 text-sm text-muted-foreground">
          <p>
            {campaignText}: <span className="font-medium text-foreground">{campaigns.join(', ')}</span> · estimated cost at most{' '}
            <span className="font-medium text-foreground">{inr(costTotal, 2)}</span> (incl. GST).
            {skipped > 0 ? ` Messages that were skipped (${skipped.toLocaleString('en-IN')}) will not be sent.` : ''} This cannot be undone once sent.
          </p>
          {scheduledAt ? (
            <p className="rounded-lg bg-muted px-3 py-2 text-foreground">It will not go out now. It starts on <b>{istShort(scheduledAt)}</b> (India time), then goes one by one.</p>
          ) : (
            <p className="text-xs">Messages go out one by one. You can pause at any time.</p>
          )}
        </div>
        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-primary/40 bg-destructive/10 px-3 py-2 text-sm text-primary">{error}</div>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn-secondary" disabled={submitting} onClick={onCancel}>{error ? 'Close' : 'Cancel'}</button>
          {canRetry && (
            <button type="button" className="btn-primary" disabled={submitting} onClick={onConfirm}>
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {scheduledAt ? 'Schedule' : 'Send now'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
