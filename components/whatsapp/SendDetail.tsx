'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Ban, CalendarClock, Download, Pause, Pencil, Play, RotateCcw } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { PageHeader } from '@/components/ui/PageHeader';
import { SendBadge, TestTag } from '@/components/whatsapp/Badges';
import { ConfirmDialog } from '@/components/whatsapp/SendsConfirm';
import { PeopleTable, REASON_WORDS, type PeopleFilter, type PersonRow } from '@/components/whatsapp/SendDetailPeople';
import { deliveredOf, doneOf, handedOf, waitingOf } from '@/components/whatsapp/SendsResultBar';
import { waFetch, WaFetchError, inr, istShort, plural } from '@/lib/whatsapp/client';
import type { sendDetail } from '@/lib/whatsapp/sends';

type Detail = NonNullable<Awaited<ReturnType<typeof sendDetail>>>;
type Action = 'pause' | 'resume' | 'cancel' | 'retry-failed' | 'send-again';
type Ask = { kind: 'cancel' } | { kind: 'again'; rowIds?: string[]; count: number; who?: string };

const num = (n: number) => n.toLocaleString('en-IN');
const pctOf = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

/** One send, live: the funnel, the money, why some did not go, the people, and every action. */
export function SendDetail({ id }: { id: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [bump, setBump] = useState(0);
  const [filter, setFilter] = useState<PeopleFilter>('all');
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const mounted = useRef(true);
  const seq = useRef(0);
  const pending = useRef(0);
  const hasDetail = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    pending.current++;
    try {
      const d = await waFetch<Detail>(`/api/whatsapp/sends/${id}`);
      if (!mounted.current || mine !== seq.current) return;
      hasDetail.current = true;
      setDetail(d);
      setLoadError(null);
      setPollError(null);
    } catch (err) {
      if (!mounted.current || mine !== seq.current) return;
      const msg = err instanceof Error ? err.message : 'The send could not be loaded.';
      if (!hasDetail.current || (err instanceof WaFetchError && err.status === 404)) setLoadError(msg);
      else setPollError(msg);
    } finally {
      pending.current--;
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  // Live: every 3 s while sending, every 15 s while paused or scheduled, and not at all once it is finished or cancelled. A hidden tab waits.
  const status = detail?.status;
  useEffect(() => {
    const every = status === 'SENDING' ? 3_000 : status === 'PAUSED' || status === 'SCHEDULED' ? 15_000 : 0;
    if (!every) return;
    const tick = () => { if (!document.hidden && pending.current === 0) void load(); };
    const t = setInterval(tick, every);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [status, load]);

  async function act(action: Action, rowIds?: string[]): Promise<boolean> {
    setBusy(action);
    try {
      const r = await waFetch<{ ok: boolean; rows?: number }>(`/api/whatsapp/sends/${id}/action`, { method: 'POST', json: { action, ...(rowIds?.length ? { rowIds } : {}) } });
      toast.success(
        action === 'pause' ? 'Paused. Nothing more goes out until you press Resume.'
        : action === 'resume' ? 'Sending again.'
        : action === 'cancel' ? 'The send was cancelled. Waiting messages will not be sent.'
        : action === 'retry-failed' ? `${plural(r.rows ?? 0, 'message')} will be tried again.`
        : `${plural(r.rows ?? 0, 'message')} will be sent again.`,
      );
      setBump((b) => b + 1);
      await load();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'That did not work. Try again.');
      return false;
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function confirmAsk() {
    if (!ask) return;
    const ok = ask.kind === 'cancel' ? await act('cancel') : await act('send-again', ask.rowIds);
    if (ok && mounted.current) setAsk(null);
  }

  function startRename() {
    if (!detail) return;
    setNameDraft(detail.name);
    setRenameError(null);
    setEditing(true);
  }

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    const v = nameDraft.trim();
    if (v === detail.name) { setEditing(false); return; }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const r = await waFetch<{ name: string }>(`/api/whatsapp/sends/${id}`, { method: 'PATCH', json: { name: v } });
      setDetail((d) => (d ? { ...d, name: r.name } : d));
      setEditing(false);
      toast.success('Renamed.');
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'The name could not be changed.');
    } finally {
      setRenameBusy(false);
    }
  }

  function goToPeople(f: PeopleFilter) {
    setFilter(f);
    document.getElementById('people')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  if (loadError && !detail) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <PageHeader eyebrow={<Link href="/whatsapp" className="hover:underline">WhatsApp Sends</Link>} title="This send could not be opened" description={loadError} actions={<Link href="/whatsapp" className="btn-secondary">Back to Sends</Link>} />
        <button type="button" className="btn-secondary" onClick={() => { setLoadError(null); void load(); }}>Try again</button>
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <PageHeader eyebrow="WhatsApp Sender" title="Loading the send…" />
        <div className="skeleton h-24" />
      </div>
    );
  }

  const c = detail.counts;
  const waiting = waitingOf(c);
  const handed = handedOf(c);
  const delivered = deliveredOf(c);
  const done = doneOf(c);
  const live = detail.status === 'SENDING' || detail.status === 'SCHEDULED' || detail.status === 'PAUSED';
  const retryable = detail.status === 'CANCELLED' ? 0 : (detail.reasons.PROVIDER ?? 0);
  const canAgain = c.UNCERTAIN > 0 && detail.status !== 'CANCELLED';
  const refreshKey = `${detail.status}|${Object.values(c).join(',')}|${bump}`;
  const gst = detail.cost.gstFactor;

  const campaignLink = detail.campaign
    ? <Link href={`/whatsapp/campaigns/${detail.campaign.id}`} className="underline hover:text-foreground">{detail.campaign.name}</Link>
    : <span>Mixed sheet</span>;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        eyebrow={<><Link href="/whatsapp" className="hover:underline">WhatsApp Sends</Link> / {detail.isTest ? 'Test' : 'Send'}</>}
        title={
          <>
            {detail.name}{' '}
            <button type="button" onClick={startRename} className="ml-1 inline-flex items-center gap-1 align-middle text-xs font-medium text-faint hover:text-foreground" aria-label="Rename this send">
              <Pencil className="h-3.5 w-3.5" aria-hidden /> Rename
            </button>
          </>
        }
        description={
          <>
            {detail.isTest && <><b className="text-foreground">Test send.</b> One real message to a number someone typed in the campaign&apos;s Test box. It does not count as “sent recently”.<br /></>}
            {campaignLink}
            {' · '}
            {detail.status === 'SCHEDULED' && detail.scheduledAt ? `scheduled for ${istShort(detail.scheduledAt)}` : `started ${istShort(detail.startedAt ?? detail.createdAt)}`}
            {detail.by ? ` by ${detail.by}` : ''}
            {' · '}
            {plural(detail.total, 'person', 'people')}
            {detail.fileName ? ` · from ${detail.fileName}` : detail.listLabel ? ` · ${detail.listLabel}` : ''}
            {detail.note ? ` · “${detail.note}”` : ''}
          </>
        }
        actions={
          <>
            <SendBadge status={detail.status} title={detail.banner ?? undefined} />
            {detail.isTest && <TestTag />}
            {(detail.status === 'SENDING' || detail.status === 'SCHEDULED') && (
              <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void act('pause')}>
                <Pause className="h-4 w-4" aria-hidden /> {busy === 'pause' ? 'Pausing…' : 'Pause'}
              </button>
            )}
            {live && (
              <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => setAsk({ kind: 'cancel' })}>
                <Ban className="h-4 w-4" aria-hidden /> Cancel send
              </button>
            )}
            <a href={`/api/whatsapp/sends/${id}/export`} className="btn-secondary" download>
              <Download className="h-4 w-4" aria-hidden /> Export CSV
            </a>
          </>
        }
      />

      {editing && (
        <form onSubmit={saveName} className="panel flex flex-wrap items-start gap-2 p-3" aria-label="Rename this send">
          <div className="min-w-0 flex-1">
            <input
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              maxLength={200}
              autoFocus
              aria-label="New name for this send"
              onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}
              className="w-full rounded border bg-background px-2 py-1.5 text-sm"
            />
            {renameError && <p className="mt-1 text-xs text-primary" role="alert">{renameError}</p>}
            <p className="mt-1 text-xs text-faint">A name is used once per company. The change is written to the audit trail.</p>
          </div>
          <button type="submit" className="btn-primary !py-1.5 text-xs" disabled={renameBusy || !nameDraft.trim()}>{renameBusy ? 'Saving…' : 'Save name'}</button>
          <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={() => setEditing(false)} disabled={renameBusy}>Cancel</button>
        </form>
      )}

      {pollError && <p className="text-xs text-faint" role="status">Could not refresh just now ({pollError}). Trying again.</p>}

      {detail.status === 'PAUSED' && <PausedBanner detail={detail} waiting={waiting} busy={busy !== null} resuming={busy === 'resume'} onResume={() => void act('resume')} />}
      {detail.status === 'SCHEDULED' && (
        <Note tone="info" icon={<CalendarClock className="h-4 w-4" aria-hidden />}>
          <b>Scheduled{detail.scheduledAt ? ` for ${istShort(detail.scheduledAt)}` : ''}.</b> It starts by itself then. You can pause or cancel it until it starts.
        </Note>
      )}
      {detail.status === 'CANCELLED' && (
        <Note tone="neutral">
          <b>This send was cancelled.</b> Messages that were still waiting were not sent. What had already gone stays as it is.
        </Note>
      )}
      {canAgain && (
        <Note tone="warning" icon={<AlertTriangle className="h-4 w-4" aria-hidden />}>
          <b>{plural(c.UNCERTAIN, 'message')} may or may not have gone.</b> The connection broke at the moment of sending, so MailFlow cannot tell. Look in the AiSensy report for those numbers first; only then use “Send again”.
        </Note>
      )}

      {/* Progress */}
      <section className="panel p-4" aria-label="Progress">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="font-medium text-foreground">{num(done)} of {num(detail.total)} done</span>
          <span className="tabular-nums text-muted-foreground">{pctOf(done, detail.total)}%</span>
        </div>
        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={detail.total} aria-valuenow={done} aria-label="Messages done">
          <div className="h-full rounded-full bg-ink transition-[width] duration-500" style={{ width: `${pctOf(done, detail.total)}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {detail.status === 'SENDING' ? `Sending one by one; ${plural(waiting, 'message')} still waiting. This page updates by itself.`
          : detail.status === 'PAUSED' ? `${plural(waiting, 'message')} waiting until you resume.`
          : detail.status === 'SCHEDULED' ? `${plural(waiting, 'message')} waiting for the start time.`
          : detail.status === 'COMPLETED' ? `Finished ${istShort(detail.completedAt)}.`
          : detail.status === 'CANCELLED' ? `Stopped ${istShort(detail.completedAt)}.`
          : ''}
        </p>
      </section>

      {/* The funnel */}
      <section aria-label="What happened to the messages">
        <div className={`grid grid-cols-2 gap-3 sm:grid-cols-4 ${detail.deliveryTracking ? 'lg:grid-cols-8' : 'lg:grid-cols-6'}`}>
          <Tile label="Total" value={detail.total} onClick={() => goToPeople('all')} />
          <Tile label="Waiting" value={waiting} total={detail.total} onClick={() => goToPeople('waiting')} />
          <Tile label="Handed to WhatsApp" value={handed} total={detail.total} hint="AiSensy accepted the message" onClick={() => goToPeople('handed')} />
          {detail.deliveryTracking && <Tile label="Delivered" value={delivered} total={detail.total} tone="success" />}
          {detail.deliveryTracking && <Tile label="Read" value={c.READ} total={detail.total} tone="success" />}
          <Tile label="Failed" value={c.FAILED} total={detail.total} tone={c.FAILED ? 'danger' : undefined} onClick={() => goToPeople('failed')} />
          <Tile label="Skipped" value={c.SKIPPED} total={detail.total} onClick={() => goToPeople('skipped')} />
          <Tile label="Check needed" value={c.UNCERTAIN} total={detail.total} tone={c.UNCERTAIN ? 'warning' : undefined} onClick={() => goToPeople('check')} />
        </div>
        {!detail.deliveryTracking && (
          <p className="mt-2 text-xs text-muted-foreground">Delivery results are not tracked yet: AiSensy confirms only that WhatsApp accepted the message.</p>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Cost */}
        <section className="panel p-4" aria-label="Cost">
          <h2 className="font-heading text-base font-semibold text-foreground">Cost</h2>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Estimated before sending (at most)</dt>
            <dd className="text-right font-medium tabular-nums text-foreground">{inr(detail.cost.estimateInr, 2)}</dd>
            <dt className="text-muted-foreground">Handed over so far, at most</dt>
            <dd className="text-right font-medium tabular-nums text-foreground">{inr(detail.cost.atMostInr * gst, 2)}</dd>
            <dt className="text-muted-foreground">Delivered so far</dt>
            <dd className="text-right font-medium tabular-nums text-foreground">{detail.deliveryTracking ? inr(detail.cost.deliveredInr * gst, 2) : <span className="font-normal text-faint">Not tracked yet</span>}</dd>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">All amounts include GST. You pay only for messages that are delivered, so “at most” is the ceiling. Worked out from the rates in Setup; the AiSensy invoice is the truth.</p>
        </section>

        {/* Why some did not go */}
        <section className="panel p-4" aria-label="Why some did not go">
          <h2 className="font-heading text-base font-semibold text-foreground">Why some did not go</h2>
          <Reasons reasons={detail.reasons} />
        </section>
      </div>

      <PeopleTable
        sendId={id}
        counts={c}
        total={detail.total}
        refreshKey={refreshKey}
        filter={filter}
        onFilter={setFilter}
        busy={busy !== null}
        onSendAgain={(row: PersonRow) => setAsk({ kind: 'again', rowIds: [row.id], count: 1, who: [row.name, row.phone].filter(Boolean).join(' · ') })}
        toolbar={
          <>
            {retryable > 0 && (
              <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={busy !== null} onClick={() => void act('retry-failed')}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden /> {busy === 'retry-failed' ? 'Retrying…' : `Retry failed (${num(retryable)})`}
              </button>
            )}
            {canAgain && (
              <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={busy !== null} onClick={() => setAsk({ kind: 'again', count: c.UNCERTAIN })}>
                <Play className="h-3.5 w-3.5" aria-hidden /> Send again to “Check needed”…
              </button>
            )}
          </>
        }
      />

      {ask?.kind === 'cancel' && (
        <ConfirmDialog title="Cancel this send?" confirmLabel="Cancel the send" cancelLabel="No, keep it" danger busy={busy === 'cancel'} onConfirm={() => void confirmAsk()} onClose={() => setAsk(null)}>
          <p>Stop for good; waiting messages will not be sent; what already went stays.</p>
          <p>{plural(waiting, 'message')} {waiting === 1 ? 'is' : 'are'} still waiting.</p>
        </ConfirmDialog>
      )}
      {ask?.kind === 'again' && (
        <ConfirmDialog
          title={ask.who ? `Send again to ${ask.who}?` : `Send again to ${plural(ask.count, 'number')}?`}
          confirmLabel="Send again"
          cancelLabel="No, go back"
          danger
          busy={busy === 'send-again'}
          onConfirm={() => void confirmAsk()}
          onClose={() => setAsk(null)}
        >
          <p className="font-medium text-foreground">First look in the AiSensy report for these numbers. Sending again may send a second message.</p>
          <p>
            {ask.count === 1 ? 'This is a “Check needed” message' : 'These are “Check needed” messages'}: MailFlow does not know if {ask.count === 1 ? 'it' : 'they'} went.
            If the first one did go, the person gets a second one and you pay for both.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---- pieces ---------------------------------------------------------------------------------------------------------------------------

function Tile({ label, value, total, hint, tone, onClick }: { label: string; value: number; total?: number; hint?: string; tone?: 'success' | 'danger' | 'warning'; onClick?: () => void }) {
  const color = tone === 'success' ? { color: 'hsl(var(--success-text))' } : tone === 'warning' ? { color: 'hsl(var(--warning-text))' } : undefined;
  const inner = (
    <>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 font-heading text-2xl font-bold tabular-nums ${tone === 'danger' ? 'text-primary' : 'text-foreground'}`} style={color}>{num(value)}</div>
      {total !== undefined && <div className="text-[11px] text-faint">{pctOf(value, total)}% of all</div>}
    </>
  );
  const cls = 'panel p-3 text-left';
  return onClick ? (
    <button type="button" onClick={onClick} title={hint ? `${hint}. Click to see the people.` : 'Click to see the people'} className={`${cls} transition hover:-translate-y-0.5`}>{inner}</button>
  ) : (
    <div className={cls} title={hint}>{inner}</div>
  );
}

function Note({ tone, icon, children }: { tone: 'info' | 'warning' | 'neutral'; icon?: ReactNode; children: ReactNode }) {
  const cls = tone === 'warning' ? 'border-warning/40 bg-warning/10' : tone === 'info' ? 'border-info/40 bg-info/10' : 'border-border bg-muted/50';
  return (
    <div className={`flex gap-2 rounded-lg border p-3 text-sm text-foreground ${cls}`} role="status">
      {icon && <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>}
      <div>{children}</div>
    </div>
  );
}

function Reasons({ reasons }: { reasons: Record<string, number> }) {
  const rows = Object.entries(reasons).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return <p className="mt-3 text-sm text-muted-foreground">Nothing has failed or been skipped so far.</p>;
  return (
    <ul className="mt-3 space-y-2 text-sm">
      {rows.map(([code, n]) => (
        <li key={code} className="flex items-baseline justify-between gap-3 border-b border-border-subtle pb-2 last:border-0 last:pb-0">
          <span className="text-foreground">{REASON_WORDS[code] ?? REASON_WORDS.OTHER}</span>
          <b className="tabular-nums text-foreground">{num(n)}</b>
        </li>
      ))}
    </ul>
  );
}

function PausedBanner({ detail, waiting, busy, resuming, onResume }: { detail: Detail; waiting: number; busy: boolean; resuming: boolean; onResume: () => void }) {
  const kind = detail.bannerKind;
  const todo: ReactNode =
    kind === 'KEY' ? <>Update the key in <Link href="/whatsapp/setup" className="font-medium underline">Setup</Link> (only a Super Admin can), then press Resume.</>
    : kind === 'WALLET' ? <>Top up the AiSensy wallet, then press Resume.</>
    : kind === 'CAMPAIGN' ? <>Check the campaign in AiSensy and in MailFlow, then press Resume. <Link href={detail.campaign ? `/whatsapp/campaigns/${detail.campaign.id}` : '/whatsapp/campaigns'} className="font-medium underline">Open the campaign</Link></>
    : kind === 'ACCOUNT' ? <>Check the AiSensy account (plan and WhatsApp number), then press Resume.</>
    : kind === 'PERSON' ? <>Press Resume when you are ready.</>
    : <>Press Resume when the cause is fixed.</>;
  return (
    <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm text-foreground" role="alert">
      <div className="flex gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">Sending is paused.</p>
          {detail.banner && <p>{detail.banner}</p>}
          <p className="text-muted-foreground">{todo}</p>
          <p className="text-xs text-muted-foreground">{plural(waiting, 'message')} {waiting === 1 ? 'is' : 'are'} waiting; nothing was lost.</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={onResume} disabled={busy}>
          <Play className="h-4 w-4" aria-hidden /> {resuming ? 'Resuming…' : 'Resume'}
        </button>
      </div>
    </div>
  );
}
