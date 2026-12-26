'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DateInput } from '@/components/ui/DateInput';
import { LoadError, loadErrorMessage } from '@/components/ui/LoadError';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, CheckCheck, ChevronsUpDown, Download, GitMerge, RotateCcw } from 'lucide-react';
import { ThreadMessage } from '@/components/inbox/ThreadMessage';
import Link from '@/components/ui/AppLink';
import { Avatar } from '@/components/ui/Avatar';
import { toast } from 'sonner';
import { AiSummaryCard } from '@/components/ai/ReplyAssistant';
import { MessageBody } from '@/components/inbox/MessageBody';
import { ReplyComposer, type ComposerPayload } from '@/components/inbox/ReplyComposer';
import { useAutoSync } from '@/components/inbox/useAutoSync';
import { AiDraftCard } from '@/components/inbox/AiDraftCard';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { fmtDate, fmtDateTime } from '@/lib/format';

const STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_STUDENT', 'RESOLVED', 'CLOSED'];

/** §110 conversation view: header, messages + notes timeline, reply composer. */
export default function ConversationPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<any>(null);
  // Gmail-style thread: the latest message (and anything unread) is open, older ones are one-line rows; click to open.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const initialised = useRef<string | null>(null);
  const [showAllOlder, setShowAllOlder] = useState(false);
  // The reply box opens from Reply / the r key; once opened it stays mounted so a half-written reply is not lost.
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerEver, setComposerEver] = useState(false);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const dataRef = useRef<any>(null);
  dataRef.current = data;
  const openComposer = useCallback(() => {
    setComposerOpen(true);
    setComposerEver(true);
    setTimeout(() => {
      composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus();
    }, 60);
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [inject, setInject] = useState<{ text: string; key: number } | null>(null);

  const [note, setNote] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [followUpNote, setFollowUpNote] = useState('');

  // §merge: state for the merge-conversations modal
  const [showMerge, setShowMerge] = useState(false);
  const [mergeQ, setMergeQ] = useState('');
  const [mergeResults, setMergeResults] = useState<any[]>([]);
  const [mergeSelected, setMergeSelected] = useState<any | null>(null);
  const [mergeBusy, setMergeBusy] = useState(false);
  const mergeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const res = await fetch(`/api/conversations/${params.id}`).catch(() => null);
    if (!res?.ok) {
      const message = await loadErrorMessage(res, 'conversation');
      setLoadError(message);
      toast.error(message);
      return;
    }
    setLoadError(null);
    const json = await res.json();
    setData(json);
    // Opening it marks it read (§52).
    if (json.conversation?.unread) {
      fetch(`/api/conversations/${params.id}/read`, { method: 'POST' }).catch(() => undefined);
    }
  }, [params.id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const msgs: any[] = data?.conversation?.messages ?? [];
    if (!msgs.length || initialised.current === params.id) return;
    initialised.current = params.id;
    const next = new Set<string>([msgs[msgs.length - 1].id]);
    for (const m of msgs) if (m.direction === 'INBOUND' && m.isRead === false) next.add(m.id);
    setOpen(next);
  }, [data, params.id]);

  // Gmail keys (not while typing): r reply, e resolve / reopen, u back to the inbox.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const conv = dataRef.current?.conversation;
      if (!conv) return;
      if (e.key === 'r' && conv.access !== 'VIEW') { e.preventDefault(); openComposer(); }
      else if (e.key === 'u') { e.preventDefault(); router.push('/inbox'); }
      else if (e.key === 'e' && conv.access !== 'VIEW') {
        e.preventDefault();
        document.querySelector<HTMLButtonElement>('[data-resolve-toggle]')?.click();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [openComposer, router]);

  // §104: pull the mailbox on open (student replies + our own Gmail replies), then refresh.
  useAutoSync(() => load());

  async function patch(body: Record<string, unknown>, label: string) {
    setBusy(label);
    const res = await fetch(`/api/conversations/${params.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    setBusy(null);
    const json = await res.json();
    if (!res.ok) {
      toast.error(json.error ?? `Failed to ${label}`);
      return;
    }
    // §57/§87: say what was notified (email + Slack) so nobody wonders whether it went out.
    const n = json.notify?.assignment ?? json.notify?.resolution;
    if (n) {
      const part = (k: string, v: string) => `${k}: ${String(v).startsWith('SENT') ? 'sent' : String(v).replace(/^SKIPPED: |^FAILED: /, '')}`;
      toast.success(`${label === 'change status' ? 'Status updated' : 'Assigned'} · ${part('email', n.email)} · ${part('Slack', n.slack)}`, { duration: 8000 });
    }
    load();
  }

  async function sendReply(payload: ComposerPayload): Promise<boolean> {
    if (!confirm(payload.newThread ? 'Send as a NEW email thread?' : 'Send this reply in the existing thread?')) return false;
    setBusy('reply');
    const res = await fetch(`/api/conversations/${params.id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    setBusy(null);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(json.error ?? 'Failed to send');
      return false;
    }
    toast.success(payload.newThread ? 'New email sent' : 'Reply sent in the same thread');
    if (json.newThread && json.conversationId !== params.id) {
      window.location.href = `/inbox/${json.conversationId}`;
      return true;
    }
    load();
    return true;
  }

  async function deleteNote(noteId: string) {
    if (!confirm('Delete this note? This cannot be undone.')) return;
    const res = await fetch(`/api/conversations/${params.id}/notes/${noteId}`, { method: 'DELETE' });
    if (!res.ok) {
      toast.error('Failed to delete note');
      return;
    }
    load();
  }

  async function addNote() {
    if (!note.trim()) return;
    setBusy('note');
    const res = await fetch(`/api/conversations/${params.id}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: note }),
    });
    setBusy(null);
    if (!res.ok) {
      toast.error('Failed to add note');
      return;
    }
    setNote('');
    load();
  }

  async function addTag() {
    const name = tagInput.trim();
    if (!name) return;
    const res = await fetch(`/api/conversations/${params.id}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      toast.error('Failed to add tag');
      return;
    }
    setTagInput('');
    load();
  }

  async function removeTag(name: string) {
    await fetch(`/api/conversations/${params.id}/tags`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    load();
  }

  async function addFollowUp() {
    if (!followUpDate) return;
    const res = await fetch(`/api/conversations/${params.id}/follow-up`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dueDate: new Date(followUpDate).toISOString(), note: followUpNote || undefined }),
    });
    if (!res.ok) {
      toast.error('Failed to set follow-up');
      return;
    }
    toast.success('Follow-up set');
    setFollowUpDate('');
    setFollowUpNote('');
    load();
  }

  async function completeFollowUp(id: string, completed: boolean) {
    await fetch(`/api/conversations/${params.id}/follow-up`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ followUpId: id, completed }),
    });
    load();
  }

  function handleMergeSearch(q: string) {
    setMergeQ(q);
    setMergeResults([]);
    setMergeSelected(null);
    if (mergeTimerRef.current) clearTimeout(mergeTimerRef.current);
    if (!q.trim()) return;
    mergeTimerRef.current = setTimeout(async () => {
      const res = await fetch(`/api/inbox?q=${encodeURIComponent(q)}&filter=all&pageSize=10`);
      if (!res.ok) return;
      const json = await res.json();
      // Exclude the current conversation from results.
      setMergeResults((json.conversations ?? []).filter((c: any) => c.id !== params.id));
    }, 300);
  }

  function openMerge() {
    setShowMerge(true);
    setMergeQ('');
    setMergeResults([]);
    setMergeSelected(null);
  }

  function closeMerge() {
    if (mergeTimerRef.current) clearTimeout(mergeTimerRef.current);
    setShowMerge(false);
    setMergeQ('');
    setMergeResults([]);
    setMergeSelected(null);
  }

  async function confirmMerge() {
    if (!mergeSelected) return;
    setMergeBusy(true);
    const res = await fetch(`/api/conversations/${mergeSelected.id}/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetId: params.id }),
    });
    setMergeBusy(false);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(json.error ?? 'Merge failed');
      return;
    }
    toast.success('Conversations merged');
    closeMerge();
    load();
  }

  function exportConversation() {
    const conv = data.conversation;
    const messages: any[] = conv.messages ?? [];

    const messageCards = messages
      .map((m: any) => {
        const ts = fmtDateTime(m.sentAt ?? m.receivedAt ?? m.createdAt);
        const sender = m.direction === 'OUTBOUND'
          ? `You (${m.senderEmail})`
          : `${m.senderName ?? ''} &lt;${m.senderEmail}&gt;`.trim();
        const body = m.htmlBody ?? m.bodyMain ?? `<p><em>(no content)</em></p>`;
        return `
          <div class="message ${m.direction === 'OUTBOUND' ? 'outbound' : 'inbound'}">
            <div class="message-meta">
              <strong>${sender}</strong>
              <span class="ts">${ts}</span>
              ${m.direction === 'INBOUND' ? '' : '<span class="dir-badge">sent</span>'}
            </div>
            <div class="message-body">${body}</div>
          </div>`;
      })
      .join('');

    const printHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${conv.subject.replace(/</g, '&lt;')}</title>
  <style>
    body { font-family: Georgia, serif; font-size: 13px; color: #111; background: #fff; margin: 0; padding: 24px 32px; }
    .conv-header { border-bottom: 2px solid #333; padding-bottom: 12px; margin-bottom: 20px; }
    .conv-header h1 { font-size: 18px; margin: 0 0 6px; }
    .conv-header p { margin: 2px 0; color: #555; font-size: 12px; }
    .message { border: 1px solid #ddd; border-radius: 6px; padding: 12px 16px; margin-bottom: 14px; page-break-inside: avoid; }
    .message.outbound { margin-left: 48px; background: #f0f4ff; }
    .message.inbound { margin-right: 48px; background: #fafafa; }
    .message-meta { display: flex; justify-content: space-between; align-items: baseline; font-size: 11px; color: #555; margin-bottom: 8px; border-bottom: 1px solid #e5e5e5; padding-bottom: 6px; }
    .message-meta strong { color: #222; font-size: 12px; }
    .dir-badge { background: #dbe8ff; color: #1a4eb5; border-radius: 3px; padding: 1px 5px; font-size: 10px; font-weight: 600; }
    .message-body { font-size: 13px; line-height: 1.6; }
    .message-body img { max-width: 100%; }
    @media print { body { margin: 0; padding: 16px; } }
  </style>
</head>
<body>
  <div class="conv-header">
    <h1>${conv.subject.replace(/</g, '&lt;')}</h1>
    <p>Contact: ${(conv.contact?.name || conv.recipientEmail).replace(/</g, '&lt;')} · ${conv.recipientEmail}</p>
    <p>Mailbox: ${conv.account.emailAddress} · ${messages.length} message${messages.length === 1 ? '' : 's'}</p>
  </div>
  ${messageCards}
</body>
</html>`;

    const win = window.open('', '_blank');
    if (!win) { toast.error('Pop-up blocked — allow pop-ups and try again.'); return; }
    win.document.write(printHtml);
    win.document.close();
    win.focus();
    win.print();
    win.onafterprint = () => win.close();
  }

  if (!data) return loadError ? <LoadError message={loadError} onRetry={load} backHref="/inbox" backLabel="Back to the inbox" /> : <LoadingScreen context={['Opening this conversation…']} />;
  const c = data.conversation;

  // §80: the most recent inbound message's AI intent, if ingest or the user classified it.
  const latestInbound = [...c.messages].reverse().find((m: any) => m.direction === 'INBOUND' && m.aiIntent);
  const latestIntent = latestInbound
    ? { intent: latestInbound.aiIntent as string, confidence: latestInbound.aiIntentConfidence ?? 0, reason: latestInbound.aiIntentReason ?? '' }
    : null;

  // Merge messages and notes into one chronological timeline (§50/§58).
  const timeline = [
    ...c.messages.map((m: any) => ({ kind: 'message' as const, at: m.sentAt ?? m.receivedAt ?? m.createdAt, item: m })),
    ...c.notes.map((n: any) => ({ kind: 'note' as const, at: n.createdAt, item: n })),
  ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

  return (
    <div className="flex h-full min-h-[calc(100dvh-3.5rem)] lg:min-h-0 flex-col">
      {/* Header: Gmail-style toolbar, then the subject with its labels */}
      <div className="border-b bg-card px-4 pb-3 pt-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Link href="/inbox" className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-muted" title="Back to the inbox (u)" aria-label="Back to the inbox"><ArrowLeft className="h-4 w-4" /></Link>
          {c.status !== 'RESOLVED' ? (
            <button data-resolve-toggle onClick={() => patch({ status: 'RESOLVED' }, 'resolve')} disabled={!!busy} className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" title="Mark resolved (e)"><CheckCheck className="h-3.5 w-3.5" /> Mark resolved</button>
          ) : (
            <button data-resolve-toggle onClick={() => patch({ status: 'OPEN' }, 'reopen')} disabled={!!busy} className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" title="Reopen (e)"><RotateCcw className="h-3.5 w-3.5" /> Reopen</button>
          )}
          <button onClick={openMerge} className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" title="Merge another conversation into this one"><GitMerge className="h-3.5 w-3.5" /> Merge</button>
          <button onClick={exportConversation} className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" title="Print / export conversation"><Download className="h-3.5 w-3.5" /> Export</button>
          <button onClick={() => setOpen((cur) => (cur.size >= c.messages.length ? new Set([c.messages[c.messages.length - 1]?.id].filter(Boolean)) : new Set(c.messages.map((m: any) => m.id))))} className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 hover:bg-muted" title="Expand or collapse every message" data-expand-all><ChevronsUpDown className="h-3.5 w-3.5" /> {open.size >= c.messages.length ? 'Collapse all' : 'Expand all'}</button>
          <span className="flex-1" />
          <label className="flex items-center gap-1">
            <span className="text-muted-foreground">Status</span>
            <select value={c.status} onChange={(e) => patch({ status: e.target.value }, 'change status')} disabled={!!busy} className="rounded-md border bg-background px-1.5 py-1">
              {STATUSES.map((s) => (<option key={s} value={s}>{s.replace(/_/g, ' ').toLowerCase()}</option>))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span className="text-muted-foreground">Assigned</span>
            <select value={c.assigneeId ?? ''} onChange={(e) => patch({ assigneeId: e.target.value || null }, 'assign')} disabled={!!busy} className="rounded-md border bg-background px-1.5 py-1">
              <option value="">— unassigned —</option>
              {data.members.map((m: any) => (<option key={m.id} value={m.id}>{m.name}</option>))}
            </select>
          </label>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-normal leading-tight" data-thread-subject>{c.subject}</h1>
          {c.tags.map((t: any) => (
            <span key={t.tag.id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[11px]">
              {t.tag.name}
              <button onClick={() => removeTag(t.tag.name)} className="text-muted-foreground hover:text-destructive" title="Remove tag" aria-label={`Remove tag ${t.tag.name}`}>✕</button>
            </span>
          ))}
          <input value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addTag()} placeholder="+ tag" className="w-20 rounded-md border bg-background px-1.5 py-0.5 text-[11px]" />
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          <Link href={`/contacts/${c.contact.id}`} className="font-medium text-foreground hover:underline">{c.contact.name || c.recipientEmail}</Link>{' '}
          · {c.recipientEmail} · {c.messageCount} message{c.messageCount === 1 ? '' : 's'} · via {c.account.emailAddress} <span className="text-faint">· shortcuts: r reply, e resolve, u inbox</span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Timeline */}
        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-muted/30 p-4">
          {/* shrink-0: this card clips its own corners (overflow-hidden), which lets a flex item shrink below its content. Without it a long message opened in full was squeezed to the screen height and clipped, and the page had nothing to scroll. */}
          <div className="mx-auto w-full max-w-4xl shrink-0 divide-y overflow-hidden rounded-lg border bg-card" data-thread>
            {(() => {
              // Long threads: first message, a "N more messages" pill, then the latest three.
              const msgCount = timeline.filter((t) => t.kind === 'message').length;
              const hideFrom = 1, hideTo = timeline.length - 3;
              const collapseMiddle = !showAllOlder && msgCount > 5 && hideTo > hideFrom;
              return timeline.map(({ kind, item }, idx) => {
                if (collapseMiddle && idx >= hideFrom && idx < hideTo) {
                  return idx === hideFrom ? (
                    <button key="older" type="button" data-older onClick={() => setShowAllOlder(true)} className="flex w-full items-center gap-2 bg-muted/40 px-4 py-2 text-xs text-muted-foreground hover:bg-muted">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full border bg-card font-semibold">{hideTo - hideFrom}</span> older messages in between: click to show
                    </button>
                  ) : null;
                }
                return kind === 'note' ? (
                  <div key={`n-${item.id}`} className="bg-warning/10 px-4 py-2.5 text-sm">
                    <div className="mb-1 flex items-center justify-between text-xs text-warning">
                      <span><strong>INTERNAL NOTE</strong> · {item.author.name}</span>
                      <div className="flex items-center gap-2">
                        <span>{fmtDateTime(item.createdAt)}</span>
                        <button onClick={() => deleteNote(item.id)} className="text-warning/60 hover:text-warning" title="Delete note">✕</button>
                      </div>
                    </div>
                    <div className="whitespace-pre-wrap text-warning">{item.body}</div>
                    <div className="mt-1 text-[10px] text-warning">Never sent to the recipient.</div>
                  </div>
                ) : (
                  <ThreadMessage
                    key={`m-${item.id}`}
                    m={item}
                    mailbox={c.account.emailAddress}
                    expanded={open.has(item.id)}
                    onToggle={() => setOpen((cur) => { const n = new Set(cur); n.has(item.id) ? n.delete(item.id) : n.add(item.id); return n; })}
                    onReply={openComposer}
                    canReply={c.access !== 'VIEW'}
                  />
                );
              });
            })()}
            {timeline.length === 0 && <div className="px-4 py-3 text-sm text-muted-foreground">No messages yet.</div>}
          </div>

          {/* Reply composer (§53/§54): rich text / HTML / preview, attachments, snippets.
              What the viewer may do depends on their access (lib/conversations/access.ts). */}
          {c.access === 'VIEW' ? (
            <div className="border-t bg-muted/40 p-3 text-sm text-muted-foreground">
              {c.account.displayName ?? c.account.emailAddress} shared this inbox with you as <b>view only</b>. Ask them for
              &ldquo;Can view and reply&rdquo; in Settings → Inbox sharing if you need to answer.
            </div>
          ) : (
            <>
              {c.access === 'REPLY' && (
                <div className="border-t bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
                  Shared inbox: your reply goes from <b>{c.account.emailAddress}</b>, in this thread, as {c.account.displayName ?? 'its owner'} allowed.
                  It is recorded under your name.
                </div>
              )}
              {c.access === 'WORK' && (
                <div className="border-t bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  Assigned to you from {c.account.emailAddress}. Replies go from your own mailbox as a new email; ask the owner to
                  share their inbox with &ldquo;Can view and reply&rdquo; to answer in this thread.
                </div>
              )}
              <AiDraftCard
                conversationId={c.id}
                refreshKey={data}
                canWrite={c.access !== 'WORK'}
                onSent={load}
                onEdit={(text) => { setInject({ text, key: Date.now() }); openComposer(); }}
              />
              {!composerOpen && (
                <div className="mx-auto mt-3 flex w-full max-w-4xl gap-2">
                  <button type="button" data-open-reply onClick={openComposer} className="inline-flex items-center gap-2 rounded-full border bg-card px-5 py-2 text-sm hover:bg-muted"><span aria-hidden>↩</span> Reply <kbd className="rounded border px-1 text-[10px] text-muted-foreground">r</kbd></button>
                </div>
              )}
              <div ref={composerRef} className={composerOpen ? 'mx-auto mt-3 w-full max-w-4xl' : 'hidden'} data-composer>
              {composerEver && (<ReplyComposer
                inject={inject}
                conversationId={c.id}
                recipientEmail={c.recipientEmail}
                fromEmail={c.access === 'WORK' ? 'your mailbox' : c.account.emailAddress}
                fromName={c.account.displayName ?? ''}
                subject={c.subject}
                busy={busy === 'reply'}
                onSend={sendReply}
              />)}
              </div>
            </>
          )}
        </div>

        {/* RIGHT: notes + follow-ups */}
        <aside className="w-full shrink-0 overflow-y-auto border-t bg-card p-3 lg:w-72 lg:border-l lg:border-t-0">
          <AiSummaryCard
            conversationId={c.id}
            currentStatus={c.status}
            onApplyStatus={(status) => patch({ status }, 'change status')}
            latestIntent={latestIntent}
            latestMessageId={latestInbound?.id ?? null}
            checkedIntent={latestInbound?.aiIntentFixed ?? null}
            canCheck={c.access !== 'VIEW'}
          />

          <h2 className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Internal note</h2>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="Visible to your team only…"
            className="w-full rounded border px-2 py-1 text-xs"
          />
          <button onClick={addNote} disabled={busy === 'note' || !note.trim()} className="mt-1 w-full rounded border px-2 py-1 text-xs hover:bg-elevated disabled:opacity-50">
            Add note
          </button>

          <h2 className="mb-2 mt-5 text-xs font-semibold uppercase text-muted-foreground">Follow-up</h2>
          {c.followUps.map((f: any) => (
            <label key={f.id} className={`mb-1 flex items-start gap-2 rounded border p-2 text-xs ${f.completed ? 'opacity-60' : ''}`}>
              <input type="checkbox" checked={f.completed} onChange={(e) => completeFollowUp(f.id, e.target.checked)} />
              <span>
                <div className={f.completed ? 'line-through' : new Date(f.dueDate) < new Date() ? 'font-semibold text-primary' : 'font-semibold'}>
                  {fmtDate(f.dueDate)}
                </div>
                {f.note && <div className="text-muted-foreground">{f.note}</div>}
              </span>
            </label>
          ))}
          <DateInput value={followUpDate} onChange={(e) => setFollowUpDate(e.target.value)} className="mt-1 w-full rounded border px-2 py-1 text-xs" />
          <input value={followUpNote} onChange={(e) => setFollowUpNote(e.target.value)} placeholder="What to check" className="mt-1 w-full rounded border px-2 py-1 text-xs" />
          <button onClick={addFollowUp} disabled={!followUpDate} className="mt-1 w-full rounded border px-2 py-1 text-xs hover:bg-elevated disabled:opacity-50">
            Set follow-up
          </button>

          <h2 className="mb-2 mt-5 text-xs font-semibold uppercase text-muted-foreground">Thread</h2>
          <dl className="space-y-1 text-[11px] text-muted-foreground">
            <div><dt className="inline">Gmail thread: </dt><dd className="inline break-all font-mono">{c.gmailThreadId ?? '—'}</dd></div>
            <div><dt className="inline">Mailbox: </dt><dd className="inline">{c.account.emailAddress}</dd></div>
            <div><dt className="inline">First message: </dt><dd className="inline">{c.firstMessageAt ? fmtDateTime(c.firstMessageAt) : '—'}</dd></div>
          </dl>
        </aside>
      </div>

      {/* Merge conversations modal */}
      {showMerge && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          onClick={(e) => { if (e.target === e.currentTarget) closeMerge(); }}
        >
          <div className="w-full max-w-lg rounded-lg border bg-card p-5 shadow-xl">
            <h2 className="mb-1 text-sm font-semibold">Merge conversation</h2>
            <p className="mb-3 text-xs text-muted-foreground">
              Search for another conversation to merge into <strong>{c.subject}</strong>.
              All messages, notes, and follow-ups will move here; the other conversation will be deleted.
            </p>

            <input
              autoFocus
              type="search"
              value={mergeQ}
              onChange={(e) => handleMergeSearch(e.target.value)}
              placeholder="Search by subject, email or name…"
              className="w-full rounded border px-2 py-1.5 text-sm"
            />

            {mergeResults.length > 0 && (
              <ul className="mt-2 max-h-52 overflow-y-auto rounded border text-xs divide-y">
                {mergeResults.map((r) => (
                  <li
                    key={r.id}
                    onClick={() => setMergeSelected(r)}
                    className={`cursor-pointer px-3 py-2 hover:bg-muted/60 ${mergeSelected?.id === r.id ? 'bg-muted' : ''}`}
                  >
                    <div className="font-medium truncate">{r.subject}</div>
                    <div className="text-muted-foreground truncate">
                      {r.contact?.name || r.recipientEmail} · {r.recipientEmail} · {r.status.replace(/_/g, ' ').toLowerCase()}
                      {r.lastMessageAt ? ` · ${fmtDate(r.lastMessageAt)}` : ''}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {mergeQ.trim() && mergeResults.length === 0 && (
              <p className="mt-2 text-xs text-muted-foreground">No matching conversations found.</p>
            )}

            {mergeSelected && (
              <div className="mt-3 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <strong>Warning — cannot be undone.</strong> All messages from{' '}
                <em>&ldquo;{mergeSelected.subject}&rdquo;</em> will move into{' '}
                <em>&ldquo;{c.subject}&rdquo;</em> and the other conversation will be permanently deleted.
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button onClick={closeMerge} className="rounded border px-3 py-1.5 text-xs hover:bg-elevated">
                Cancel
              </button>
              <button
                onClick={confirmMerge}
                disabled={!mergeSelected || mergeBusy}
                className="rounded bg-destructive px-3 py-1.5 text-xs text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
              >
                {mergeBusy ? 'Merging…' : 'Merge into this conversation'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
