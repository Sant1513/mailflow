'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A small "are you sure" window for the WhatsApp Sender pages (cancel a send, send again, remove an opted-out number, make a new webhook address).
 * Esc or a click outside closes it; the safe button has the focus when it opens.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Not yet',
  danger = false,
  busy = false,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** The action cannot be undone: the confirm button is drawn as a warning. */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const safe = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    safe.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-lg border bg-card p-5 shadow-xl">
        <h2 className="font-heading text-lg font-bold text-foreground">{title}</h2>
        <div className="mt-2 space-y-2 text-sm text-muted-foreground">{children}</div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={safe} type="button" className="btn-secondary" onClick={onClose} disabled={busy}>{cancelLabel}</button>
          <button
            type="button"
            className={danger ? 'inline-flex items-center justify-center gap-2 rounded-full bg-destructive px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50' : 'btn-primary'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
