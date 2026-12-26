'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import Link from '@/components/ui/AppLink';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { STATUS_STYLE, roundLabel, stripRe } from '@/lib/recruiterSend/ui';
import { OPENS_EXPLAINED } from '@/lib/recruiterSend/opens';
import { MessageEditor, type MessageEditorHandle } from '@/components/editor/MessageEditor';
import { FollowUpAudience, FollowUpTypeChoice, MailboxDownChoice, OriginalEmail, type FollowUpContext } from '@/components/recruiter-send/FollowUpPanel';
import { Avatar } from '@/components/ui/Avatar';
import { LivePreview, Pager, SendSummary, WhoReceives, type MailboxShare, type PlannedBatch, type PlannedPerson } from '@/components/recruiter-send/RecruiterPreview';
import { VariablePicker, variableProblems } from '@/components/recruiter-send/Variables';
import { leftoverPlaceholders, placeholderMessage } from '@/lib/recruiterSend/placeholderGuard';
import { RecipientPanel } from '@/components/recruiter-send/RecipientPanel';
import { RecruiterListPreview } from '@/components/recruiter-send/RecruiterListPreview';
import { RecentNotice, RecentReview, RecentWindow, type RecentSummary } from '@/components/recruiter-send/RecentReview';
import { ExportMenu } from '@/components/ui/ExportMenu';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { DefinitionChanges } from '@/components/metrics/DefinitionChanges';
import { estimateRemaining, formatCountdown, formatDuration, formatIst, formatIstSeconds, type EtaBasis } from '@/lib/recruiterSend/eta';
import { fmtDateTime } from '@/lib/format';

type Mode = 'BCC' | 'INDIVIDUAL';
interface Video { mode: 'attach'; ref: string; fileName: string; size: number; contentType: string }
interface VideoLink { mode: 'link'; url: string; title: string }
interface Blast {
  id: string; name: string; mode: Mode; toAddress: string | null; subject: string; body: string; format: 'text' | 'html';
  includeSignature: boolean; fromName: string | null; replyTo: string | null; ccAddresses: string[]; accountIds: string[]; accountLimits: Record<string, number>;
  video: Video | VideoLink | null; attachmentDocumentIds: string[]; groupSize: number; gapSeconds: number; repeatWindowDays?: number; status: string;
  scheduledAt: string | null; note: string | null; startedAt: string | null; completedAt: string | null; html: string;
  columns: string[]; emailColumn: string | null; sendOrder: 'PARALLEL' | 'SEQUENTIAL';
  /** Where the messages go out from; runOnChangedAt is set when the cloud took over from a silent laptop. */
  runOn?: 'cloud' | 'laptop'; runOnChangedAt?: string | null;
  /** Follow-ups (Recruiter Follow-up tab): the send this follows up, its round, and what to do when the original mailbox is unavailable. */
  parentBlastId?: string | null; round?: number; onMailboxDown?: 'WAIT' | 'FALLBACK'; followUpMode?: 'THREAD' | 'NEW'; followUpAudience?: string | null;
}
interface LaptopStatus { laptopOnline: boolean; activeServer: 'cloud' | 'laptop' }
interface Mailbox { id: string; emailAddress: string; ownerName: string | null; status: string; own: boolean; sentLast24h: number; dailyLimit: number }
interface Group { id: string; seq: number; status: string; recipientCount: number; fromEmail: string | null; sentAt: string | null; openCount: number; firstOpenedAt: string | null; lastOpenedAt: string | null; error: string | null }
/** openCount / openedAt are the counted opens (lib/recruiterSend/opens.ts); opensIgnored are stored hits that do not count. */
interface RecipientRow { email: string; name: string | null; status: string; skipReason: string | null; sentAt: string | null; openedAt: string | null; openCount: number; opensIgnored?: number; repliedAt: string | null }
interface Detail { blast: Blast; counts: Record<string, number>; stats: { messagesSent: number; messagesTotal: number; opens: number; openedRecruiters: number }; recipients: RecipientRow[]; groups: Group[]; mailboxes: Mailbox[]; org?: { id: string; name: string; domains: string[] } | null; orgOptions?: { id: string; name: string }[]; hasSignature: boolean; previewHtml: string; previewSubject?: string; previewRecipient?: string | null; followUp?: FollowUpContext | null }
interface Check {
  total: number; eligible: number; skipped: { email: string; reason: string }[]; skippedByReason: Record<string, number>; messages: number; perMessage: number;
  capacity: { accountId: string; emailAddress: string; messagesLeft: number; peopleLeft: number }[]; messagesPossibleToday: number; estimatedMinutes: number; preview: string; previewSubject?: string; previewRecipient?: string | null;
  rounds?: number; sendOrder?: 'PARALLEL' | 'SEQUENTIAL';
  /** Repeat guard: recruiters skipped because they were emailed recently, and ones chosen to get it again. */
  recent?: RecentSummary;
  /** One page of each table (more pages come from …/check/people); counts and per-mailbox totals cover everyone. */
  batches: PlannedBatch[]; people: PlannedPerson[]; peopleTotal: number; peoplePage: number; peoplePages: number; peoplePageSize?: number;
  batchesTotal: number; batchPage: number; batchPages: number; batchFirst?: Record<string, string>;
  batchesLater: number; byMailbox: MailboxShare[];
  /** Follow-ups: emails that continue the earlier thread / start a new one, and earlier mailboxes that are not chosen. */
  followUp?: { replying: number; newThread: number; missingMailboxes: string[] } | null;
}

const FIELD = 'w-full rounded border bg-background px-2 py-1.5 text-sm';
const MAX_MAILBOXES = 50; // matches the PATCH schema (accountIds max 50)
const MAX_LIMIT = 100_000; // matches the PATCH schema (accountLimits 0..100000)
const LABEL = 'mb-1 block text-xs font-medium';
const SKIP_LABEL: Record<string, string> = {
  SUPPRESSED: 'unsubscribed or bounced before', NO_MAIL_SERVER: 'domain has no mail server', LIKELY_TYPO: 'looks like a typo',
  NO_REPLY_ADDRESS: 'no-reply address', DISPOSABLE: 'throwaway inbox', INVALID: 'not a valid address', MISSING_VALUE: 'empty value for a {{variable}}', RECENTLY_EMAILED: 'emailed recently', COOL_OFF: 'on a cool-off (do not contact until)',
};

/** Which steps are open. Every step folds to a one-line summary so the page stays short. */
const StepsContext = createContext<{ open: Set<number>; toggle: (n: number) => void }>({ open: new Set(), toggle: () => undefined });

function Section({ n, title, hint, summary, done, children }: { n: number; title: string; hint?: string; summary?: React.ReactNode; done?: boolean; children: React.ReactNode }) {
  const { open, toggle } = useContext(StepsContext);
  const isOpen = open.has(n);
  return (
    <section className="rounded-lg border bg-card">
      <button type="button" onClick={() => toggle(n)} aria-expanded={isOpen} className="flex w-full items-center gap-2 px-3 py-2.5 text-left">
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${done ? 'bg-green-600 text-white' : 'bg-muted text-muted-foreground'}`} aria-hidden>{done ? '✓' : n}</span>
        <span className="shrink-0 text-sm font-semibold">{title}</span>
        {!isOpen && summary ? <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{summary}</span> : <span className="flex-1" />}
        <span className={`shrink-0 text-xs text-muted-foreground transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden>▾</span>
      </button>
      {isOpen && (
        <div className="border-t px-3 pb-3 pt-2">
          {hint && <p className="mb-2 text-xs text-muted-foreground">{hint}</p>}
          {children}
        </div>
      )}
    </section>
  );
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

export default function RecruiterSendPage({ params }: { params: { id: string } }) {
  const router = useRouter();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Blast | null>(null);
  // 'error' = the last change didn't save: sending is blocked until a later save succeeds, so an
  // email never goes out without the edit the person just made.
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [recipientTab, setRecipientTab] = useState<'paste' | 'file' | 'data'>('paste');
  const [recentOpen, setRecentOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const [datasets, setDatasets] = useState<{ id: string; name: string; _count?: { records: number } }[]>([]);
  const [library, setLibrary] = useState<{ id: string; name: string; file?: { size: number } }[]>([]);
  const [videoTab, setVideoTab] = useState<'attach' | 'link'>('attach');
  const [videoLink, setVideoLink] = useState({ url: '', title: 'Watch the video' });
  const [scheduleAt, setScheduleAt] = useState('');
  // "Send from": the cloud (default) or this laptop (saves Vercel's monthly CPU).
  const [runOn, setRunOn] = useState<'cloud' | 'laptop'>('cloud');
  const [laptop, setLaptop] = useState<LaptopStatus | null>(null);
  const [preview, setPreview] = useState('');
  // The preview's subject and whose values fill its {{variables}} (individual copies).
  const [previewAs, setPreviewAs] = useState<{ subject: string | null; recipient: string | null }>({ subject: null, recipient: null });
  // The last list sent, so the email column can be chosen again without pasting again.
  const lastSource = useRef<Record<string, unknown> | null>(null);
  const subjectRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<MessageEditorHandle | null>(null);
  const lastField = useRef<'subject' | 'body'>('body');
  const [ccText, setCcText] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // "Limit for every mailbox": typed value, and the one last applied (used for mailboxes ticked later).
  const [limitAll, setLimitAll] = useState('');
  const [defaultLimit, setDefaultLimit] = useState<number | null>(null);
  // Once a list is in use, the paste/upload inputs fold to a one-line summary until "Change list".
  const [changingList, setChangingList] = useState(false);
  const [listPreviewOpen, setListPreviewOpen] = useState(false);

  const [recipientPage, setRecipientPage] = useState(1);
  const loadedOnce = useRef(false);
  const load = useCallback(async () => {
    const res = await fetch(`/api/recruiter-blasts/${params.id}?page=${recipientPage}`, { cache: 'no-store' }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    // A failed background refresh keeps what is on screen; only a first load shows the error.
    if (!res?.ok) {
      if (!loadedOnce.current) setError(j?.error ?? 'Could not load this send.');
      return;
    }
    loadedOnce.current = true;
    setError(null);
    setDetail(j);
    setPreview(j.previewHtml ?? '');
    setPreviewAs({ subject: j.previewSubject ?? null, recipient: j.previewRecipient ?? null });
    setCcText((t) => t ?? (j.blast.ccAddresses ?? []).join(', '));
    setForm((f) => (f && j.blast.status === 'DRAFT' ? { ...j.blast, ...pickEditable(f) } : j.blast));
    if (j.blast.video?.mode === 'link') {
      setVideoTab('link');
      setVideoLink({ url: j.blast.video.url, title: j.blast.video.title });
    }
  }, [params.id, recipientPage]);

  useEffect(() => {
    load();
  }, [load]);
  // The pickers' lists: once per page open, not on every recruiter page change.
  useEffect(() => {
    fetch('/api/datasets').then((r) => r.json()).then((j) => setDatasets(j.datasets ?? [])).catch(() => undefined);
    fetch('/api/documents').then((r) => r.json()).then((j) => setLibrary((j.documents ?? []).filter((d: { archived?: boolean }) => !d.archived))).catch(() => undefined);
  }, []);

  // Whether the laptop can take a send (drafts, and sends still to go out): on open, then every minute while visible.
  const isDraft = detail?.blast.status === 'DRAFT';
  const canMove = !!detail && ['SENDING', 'SCHEDULED', 'PAUSED'].includes(detail.blast.status);
  useEffect(() => {
    if (!isDraft && !canMove) return;
    let stopped = false;
    const look = async () => {
      if (stopped || document.hidden) return;
      const res = await fetch('/api/recruiter-blasts/laptop-status', { cache: 'no-store' }).catch(() => null);
      const j = res?.ok ? await res.json().catch(() => null) : null;
      if (stopped || !j) return;
      setLaptop({ laptopOnline: !!j.laptopOnline, activeServer: j.activeServer === 'laptop' ? 'laptop' : 'cloud' });
      // The laptop went offline (or MailFlow already runs there): back to the default.
      if (isDraft && (!j.laptopOnline || j.activeServer === 'laptop')) setRunOn('cloud');
    };
    look();
    const t = setInterval(look, 60_000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [isDraft, canMove]);

  // Live progress while sending: the small /progress response every 15 s (paused while the tab is
  // hidden, refreshed when it is shown); the full send is loaded again only when its status changes.
  // Time left for a running send: when it should finish, from its pace over the last 10 minutes.
  const [eta, setEta] = useState<{ at: number | null; basis: EtaBasis; rate: number | null } | null>(null);
  const live = detail && ['SENDING', 'SCHEDULED'].includes(detail.blast.status);
  const liveStatus = detail?.blast.status;
  useEffect(() => {
    if (!live) return;
    let stopped = false;
    const tick = async () => {
      if (stopped || document.hidden) return;
      const res = await fetch(`/api/recruiter-blasts/${params.id}/progress`, { cache: 'no-store' }).catch(() => null);
      if (stopped || !res?.ok) return;
      const p = await res.json().catch(() => null);
      if (!p?.blast) return;
      if (p.pace) {
        const e = estimateRemaining({ remaining: p.pace.remaining, sentLast10Min: p.pace.sentLast10Min, sentTotal: p.stats?.messagesSent ?? 0, startedAt: p.blast.startedAt });
        setEta({ at: e.ms === null ? null : Date.now() + e.ms, basis: e.basis, rate: e.ratePerMin });
      }
      if (p.blast.status !== liveStatus) {
        load();
        return;
      }
      setDetail((d) => (d ? {
        ...d,
        blast: { ...d.blast, ...p.blast },
        counts: p.counts,
        stats: p.stats,
        groups: p.groups,
      } : d));
    };
    const t = setInterval(tick, 15_000);
    void tick(); // the first reading right away, so the time left shows without waiting 15 s
    const onVisible = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [live, liveStatus, load, params.id]);

  // Auto-save draft edits.
  function edit(patch: Partial<Blast>) {
    if (!form) return;
    const next = { ...form, ...patch };
    setForm(next);
    // Batches depend on these; the plan refreshes by itself once the change is saved.
    const affectsPlan = (['accountIds', 'accountLimits', 'groupSize', 'mode', 'sendOrder', 'onMailboxDown', 'followUpMode', 'repeatWindowDays'] as const).some((k) => k in patch);
    // Variables decide who has every value they need, so the plan follows the text too.
    const affectsVariables = ('subject' in patch || 'body' in patch) && /\{\{/.test(`${patch.subject ?? ''}${patch.body ?? ''}${form.subject}${form.body}`);
    setSaving('saving');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const res = await fetch(`/api/recruiter-blasts/${params.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(pickEditable(next)),
      }).catch(() => null);
      const j = await res?.json().catch(() => ({}));
      if (res?.ok) {
        setSaving('saved');
        if (typeof j?.previewHtml === 'string') setPreview(j.previewHtml);
        if (j && 'previewRecipient' in j) setPreviewAs({ subject: j.previewSubject ?? null, recipient: j.previewRecipient ?? null });
        if (affectsPlan || affectsVariables) runCheck();
      }
      else {
        setSaving('error');
        toast.error(j?.error ?? 'Could not save.');
      }
    }, 700);
  }

  async function post(path: string, body?: unknown, label?: string) {
    setBusy(label ?? path);
    const res = await fetch(`/api/recruiter-blasts/${params.id}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    setBusy(null);
    if (!res?.ok) {
      toast.error(j?.error ?? (res
        ? `The server could not finish this (it answered ${res.status} instead of a normal reply, often a time-out on a big send). Reloading the page to check whether it went through; do not press the button again until you have looked.`
        : 'Could not reach the server (the connection dropped). Reloading the page to check whether it went through; do not press the button again until you have looked.'), { duration: 12_000 });
      // The change may have been made before the answer was lost: show what the server really has.
      if (!j?.error) load();
    }
    return res?.ok ? j : null;
  }

  async function setRecipients(body: Record<string, unknown>) {
    const j = await post('/recipients', body, 'recipients');
    if (j) {
      lastSource.current = body;
      const cols = (j.columns ?? []) as string[];
      toast.success(`${j.added.toLocaleString()} recruiter${j.added === 1 ? '' : 's'} from the ${j.source}.${cols.length ? ` ${cols.length} columns kept; email from “${j.emailColumn}”.` : ''}${j.unreadableCount ? ` ${j.unreadableCount} line(s) had no email address.` : ''}`);
      setPasted('');
      setChangingList(false);
      load();
      runCheck();
      setOpenSteps((prev) => new Set([...(prev ?? []), 6]));
    }
  }

  // The plan (batches, mailboxes, who gets it). Only the latest answer is kept.
  const checkSeq = useRef(0);
  async function runCheck() {
    const seq = ++checkSeq.current;
    setChecking(true);
    const res = await fetch(`/api/recruiter-blasts/${params.id}/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    if (seq !== checkSeq.current) return;
    setChecking(false);
    if (res?.ok) {
      setCheck(j);
      if (typeof j.preview === 'string') {
        setPreview(j.preview);
        setPreviewAs({ subject: j.previewSubject ?? null, recipient: j.previewRecipient ?? null });
      }
    }
    else toast.error(j?.error ?? 'Could not work out the batches.');
  }

  // Show the plan as soon as a draft with recruiters opens.
  const planned = useRef(false);
  useEffect(() => {
    if (planned.current || !detail || detail.blast.status !== 'DRAFT' || !(detail.counts.total ?? 0)) return;
    planned.current = true;
    runCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail]);

  // Steps start open only where something is still needed (plus the plan and send); the rest
  // fold to a one-line summary and open with a click.
  const [openSteps, setOpenSteps] = useState<Set<number> | null>(null);
  useEffect(() => {
    if (openSteps || !detail || !form || detail.blast.status !== 'DRAFT') return;
    const open = new Set<number>([7]);
    if (!(detail.counts.total ?? 0)) open.add(1);
    else open.add(6);
    if (form.mode === 'BCC' && !form.toAddress) open.add(2);
    if (!form.subject.trim() || !form.body.trim()) open.add(3);
    if (!form.accountIds.length) open.add(5);
    setOpenSteps(open);
  }, [detail, form, openSteps]);
  const toggleStep = useCallback((n: number) => setOpenSteps((prev) => {
    const next = new Set(prev ?? []);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    return next;
  }), []);

  async function uploadVideo(file: File) {
    setBusy('video');
    const start = await fetch(`/api/recruiter-blasts/${params.id}/video`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ step: 'start', fileName: file.name, size: file.size, contentType: file.type || 'video/mp4' }),
    }).catch(() => null);
    const s = await start?.json().catch(() => ({}));
    if (!start?.ok) { setBusy(null); return toast.error(s?.error ?? 'Could not start the upload.'); }
    const put = await fetch(s.uploadUrl, { method: 'PUT', headers: { 'content-type': file.type || 'video/mp4', 'x-upsert': 'true' }, body: file }).catch(() => null);
    if (!put?.ok) { setBusy(null); return toast.error('The video upload failed. Try again.'); }
    const done = await fetch(`/api/recruiter-blasts/${params.id}/video`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ step: 'done', ref: s.ref, fileName: file.name, size: file.size, contentType: file.type || 'video/mp4' }),
    }).catch(() => null);
    setBusy(null);
    if (done?.ok) { toast.success('Video attached.'); load(); } else toast.error('Could not attach the video.');
  }

  async function removeVideo() {
    const res = await fetch(`/api/recruiter-blasts/${params.id}/video`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) { setVideoLink({ url: '', title: 'Watch the video' }); load(); }
  }

  async function control(action: 'pause' | 'resume' | 'cancel' | 'to_laptop' | 'to_cloud') {
    if (action === 'cancel' && !confirm('Cancel this send? Emails already sent stay sent; the rest are not sent.')) return;
    if (action === 'to_cloud' && !confirm('Move this send to the cloud? It carries on from where it is; nothing is sent twice. (The cloud uses Vercel’s monthly free CPU.)')) return;
    const j = await post('/control', { action }, action);
    if (j) {
      if (action === 'to_laptop') toast.success('Moved to the laptop. It carries on from where it was.');
      if (action === 'to_cloud') toast.success('Moved to the cloud. It carries on from where it was.');
      load();
    }
  }

  async function copy() {
    const j = await post('/copy', {}, 'copy');
    if (j?.id) router.push(`/recruiter-send/${j.id}`);
  }

  async function start(scheduled: boolean) {
    if (!check) return toast.error('Run the check first.');
    // Never send without the latest edit: wait for the autosave, refuse if it failed.
    if (saving === 'saving') return toast.error('Still saving your last change. Try again in a moment.');
    if (saving === 'error') return toast.error('Your last change wasn’t saved. Edit it again or reload the page before sending.');
    const when = scheduled && scheduleAt ? new Date(scheduleAt).toISOString() : null;
    const fromLaptop = runOn === 'laptop' && laptop?.activeServer !== 'laptop';
    const msg = `${scheduled ? 'Schedule' : 'Send'} this to ${check.eligible.toLocaleString()} recruiter${check.eligible === 1 ? '' : 's'} in ${check.messages.toLocaleString()} email${check.messages === 1 ? '' : 's'}${fromLaptop ? ' from the laptop' : ''}?${fromLaptop ? '\n\nKeep the laptop on until the send finishes (if it goes offline for 10 minutes, the cloud carries on).' : ''}`;
    if (!confirm(msg)) return;
    // A blank copied from another template ("[Name]", "{company}", "Hi ,") would reach every recruiter as written: ask once more, by name.
    const blanks = leftoverPlaceholders(form?.subject, form?.body);
    if (blanks.length && !confirm(`${placeholderMessage(blanks)}\n\nSend it like this anyway?`)) return;
    const j = await post('/start', { scheduledAt: when, runOn: fromLaptop ? 'laptop' : 'cloud', ...(blanks.length ? { acceptPlaceholders: true } : {}) }, 'start');
    if (j) { toast.success(`${when ? 'Scheduled' : 'Sending has started'}${j.runOn === 'laptop' ? ' from the laptop' : ''}.`); load(); }
  }

  async function removeDraft() {
    if (!confirm('Delete this draft?')) return;
    const res = await fetch(`/api/recruiter-blasts/${params.id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) router.push(form?.parentBlastId ? '/recruiter-follow-up' : '/recruiter-send');
  }

  if (error) return <div className="p-6 text-sm text-red-600">{error}</div>;
  if (!detail || !form) return <LoadingScreen context={['Opening this send…']} />;
  const b = detail.blast;
  const draft = b.status === 'DRAFT';
  const isFollowUp = !!b.parentBlastId;
  const parentSubject = detail.followUp?.parent?.subject ?? '';
  const chosen = form.accountIds;
  const mailboxOrder = [...chosen.map((id) => detail.mailboxes.find((m) => m.id === id)).filter((m): m is Mailbox => !!m), ...detail.mailboxes.filter((m) => !chosen.includes(m.id))];
  const limits = form.accountLimits ?? {};
  const anyLimit = Object.values(limits).some((v) => v > 0);

  // Ticking a mailbox: it gets the "every mailbox" limit when one was applied and it has none yet.
  /** Send as another organisation (Super Admin): only that organisation's mailboxes stay chosen. */
  async function changeOrg(orgUnitId: string) {
    const res = await fetch(`/api/recruiter-blasts/${params.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgUnitId }) }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    if (!res?.ok) { toast.error(j?.error ?? 'Could not change the organisation.'); return; }
    toast.success('Now sending as another organisation: choose its mailboxes below.');
    await load();
  }

  function tick(ids: string[]) {
    const add = ids.filter((id) => !chosen.includes(id));
    if (!add.length) return;
    const nextIds = [...chosen, ...add].slice(0, MAX_MAILBOXES);
    if (nextIds.length < chosen.length + add.length) toast.message(`One send can use up to ${MAX_MAILBOXES} mailboxes.`);
    const nextLimits = { ...limits };
    let limitsChanged = false;
    if (defaultLimit) for (const id of nextIds) if (!chosen.includes(id) && !nextLimits[id]) { nextLimits[id] = defaultLimit; limitsChanged = true; }
    edit(limitsChanged ? { accountIds: nextIds, accountLimits: nextLimits } : { accountIds: nextIds });
  }
  const tickable = detail.mailboxes.filter((m) => m.status === 'CONNECTED' && !chosen.includes(m.id));
  function applyLimitToAll() {
    const v = Math.min(MAX_LIMIT, Math.floor(Number(limitAll)));
    if (!Number.isFinite(v) || v <= 0) return toast.error('Type a limit of 1 or more first.');
    setLimitAll(String(v));
    setDefaultLimit(v);
    const next = { ...limits };
    for (const id of chosen) next[id] = v;
    edit({ accountLimits: next });
    toast.success(chosen.length ? `Limit of ${v.toLocaleString()} recruiters set on ${chosen.length} mailbox${chosen.length === 1 ? '' : 'es'}; mailboxes you tick next get it too.` : `Mailboxes you tick get a limit of ${v.toLocaleString()} recruiters.`);
  }
  function resetLimits() {
    if (anyLimit && !confirm('Remove the limit from every mailbox? Each one goes back to no limit for this send.')) return;
    setDefaultLimit(null);
    setLimitAll('');
    if (Object.keys(limits).length) edit({ accountLimits: {} });
  }

  // One-line summaries shown on folded steps.
  const total = detail.counts.total ?? 0;
  const listCollapsed = total > 0 && !changingList;
  const ccList = splitEmails(ccText ?? '').valid;
  const attachedNames = [
    ...library.filter((d) => form.attachmentDocumentIds.includes(d.id)).map((d) => d.name),
    ...(b.video ? [b.video.mode === 'attach' ? `${b.video.fileName} (video)` : `${b.video.title} (video link)`] : []),
  ];
  const stepSummary: Record<number, string> = {
    1: total ? `${total.toLocaleString()} recruiter${total === 1 ? '' : 's'}${check?.recent?.flagged ? ` · ${check.recent.flagged.toLocaleString()} emailed recently, skipped` : ''}` : 'No recruiters yet',
    2: `${form.mode === 'BCC' ? `BCC groups of ${form.groupSize} · To ${form.toAddress || '— not set'}` : 'Individual copies'} · ${form.gapSeconds}s pause · ${form.sendOrder === 'SEQUENTIAL' ? 'one mailbox after another' : 'all mailboxes together'}`,
    3: form.subject.trim() ? `“${form.subject}”${ccList.length ? ` · CC ${ccList.length}` : ''}${form.replyTo ? ` · Reply-To ${form.replyTo}` : ''}` : 'No subject yet',
    4: attachedNames.length ? attachedNames.join(', ') : 'None (optional)',
    5: chosen.length ? chosen.map((id) => detail.mailboxes.find((m) => m.id === id)?.emailAddress ?? '').filter(Boolean).join(', ') : 'No mailbox chosen',
    6: check ? `${check.messages.toLocaleString()} batch${check.messages === 1 ? '' : 'es'} · ${check.eligible.toLocaleString()} will get it${check.total - check.eligible ? ` · ${(check.total - check.eligible).toLocaleString()} skipped` : ''}` : '',
    7: check ? 'Ready to send' : '',
  };
  const stepDone: Record<number, boolean> = {
    1: total > 0,
    2: form.mode === 'INDIVIDUAL' || !!form.toAddress,
    3: !!form.subject.trim() && !!form.body.trim(),
    4: attachedNames.length > 0,
    5: chosen.length > 0,
    6: !!check && check.eligible > 0,
    7: false,
  };
  const steps = { open: openSteps ?? new Set<number>(), toggle: toggleStep };

  return (
    <StepsContext.Provider value={steps}>
    <div className={`space-y-3 p-4 sm:p-6 ${draft ? 'max-w-[1800px]' : 'max-w-[1500px]'}`}>
      {isFollowUp
        ? <Link href="/recruiter-follow-up" className="text-sm text-muted-foreground hover:underline">← Recruiter Follow-up</Link>
        : <Link href="/recruiter-send" className="text-sm text-muted-foreground hover:underline">← Recruiter Bulk Send</Link>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          {draft ? (
            <input value={form.name} onChange={(e) => edit({ name: e.target.value })} className="w-full rounded border-transparent bg-transparent px-1 text-xl font-semibold hover:border-border focus:border-border" aria-label="Name of this send" maxLength={200} />
          ) : (
            <h1 className="font-heading text-2xl font-bold tracking-tight">{b.name}</h1>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className={`rounded px-1.5 py-0.5 ${STATUS_STYLE[b.status] ?? ''}`}>{b.status.toLowerCase()}</span>
            {isFollowUp && <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-900 dark:bg-sky-950 dark:text-sky-100">{roundLabel(b.round ?? 2)}</span>}
            <span>{b.mode === 'BCC' ? 'BCC groups' : 'Individual copies'}</span>
            {['SENDING', 'SCHEDULED', 'PAUSED'].includes(b.status) && (
              <span className={b.runOn === 'laptop' ? 'rounded bg-sky-100 px-1.5 py-0.5 text-sky-900 dark:bg-sky-950 dark:text-sky-100' : undefined}>
                {b.status === 'SENDING' ? 'Sending from' : 'Sends from'} {b.runOn === 'laptop' ? 'the laptop' : 'the cloud'}
              </span>
            )}
            {!draft && b.runOn !== 'laptop' && b.runOnChangedAt && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900 dark:bg-amber-950 dark:text-amber-100" title={`Moved ${fmtDateTime(b.runOnChangedAt)}`}>Moved to the cloud — the laptop went offline</span>
            )}
            {draft &&<span className={saving === 'error' ? 'text-red-600' : undefined}>{saving === 'saving' ? 'Saving…' : saving === 'saved' ? 'Saved' : saving === 'error' ? 'Not saved' : ''}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canMove && b.runOn !== 'laptop' && laptop?.laptopOnline && laptop.activeServer !== 'laptop' && <button type="button" onClick={() => control('to_laptop')} disabled={busy !== null} title="Send the rest from the laptop (saves Vercel CPU). Nothing is sent twice." className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">{busy === 'to_laptop' ? 'Moving…' : 'Move to laptop'}</button>}
          {canMove && b.runOn === 'laptop' && <button type="button" onClick={() => control('to_cloud')} disabled={busy !== null} title="Send the rest from the cloud. Nothing is sent twice." className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">{busy === 'to_cloud' ? 'Moving…' : 'Move to cloud'}</button>}
          {['SENDING', 'SCHEDULED'].includes(b.status) && <button type="button" onClick={() => control('pause')} disabled={busy !== null} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">{busy === 'pause' ? 'Pausing…' : 'Pause'}</button>}
          {b.status === 'PAUSED' && <button type="button" onClick={() => control('resume')} disabled={busy !== null} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">{busy === 'resume' ? 'Resuming…' : 'Resume'}</button>}
          {['SENDING', 'SCHEDULED', 'PAUSED'].includes(b.status) && <button type="button" onClick={() => control('cancel')} disabled={busy !== null} className="rounded border px-3 py-1.5 text-sm text-red-700 hover:bg-elevated disabled:opacity-50">{busy === 'cancel' ? 'Cancelling…' : 'Cancel'}</button>}
          {!draft && <ExportMenu href={`/api/recruiter-blasts/${b.id}/export`} perPerson={b.mode !== 'BCC'} />}
          {!isFollowUp && <button type="button" onClick={copy} disabled={busy === 'copy'} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">Copy</button>}
          {!draft && b.status === 'COMPLETED' && (
            <Link href="/recruiter-follow-up" className="rounded border px-3 py-1.5 text-sm hover:bg-elevated" title="Follow up the recruiters of this send">Follow up…</Link>
          )}
          {draft && <button type="button" onClick={removeDraft} className="rounded px-3 py-1.5 text-sm text-muted-foreground hover:bg-elevated">Delete draft</button>}
        </div>
      </div>

      {b.note && <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">{b.note}</p>}

      {!draft && isFollowUp && detail.followUp && <OriginalEmail context={detail.followUp} />}
      {!draft && <Progress detail={detail} page={recipientPage} onPage={setRecipientPage} eta={eta} />}
      {!draft && <DefinitionChanges page="recruiter" />}

      {draft && (
        <>
        <div className="flex items-center justify-end gap-3 text-xs">
          <button type="button" onClick={() => setOpenSteps(new Set([1, 2, 3, 4, 5, 6, 7]))} className="text-primary hover:underline">Open all steps</button>
          <button type="button" onClick={() => setOpenSteps(new Set([7]))} className="text-primary hover:underline">Close all</button>
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(360px,600px)]">
        <div className="min-w-0 space-y-3">
          {isFollowUp && detail.followUp && <OriginalEmail context={detail.followUp} />}
          {!isFollowUp && <RecentNotice summary={check?.recent ?? null} readOnly={false} onReview={() => setRecentOpen(true)} />}
          {recentOpen && <RecentReview blastId={b.id} open onClose={() => setRecentOpen(false)} onChanged={() => { runCheck(); load(); }} />}
          {isFollowUp ? (
          <Section n={1} title="Who gets it" summary={stepSummary[1]} done={stepDone[1]} hint="Everyone who was sent an earlier email in this chain. Pick an audience, then tick or untick recruiters, or add addresses. Each recruiter's email goes into their own earlier thread.">
            <FollowUpAudience blastId={b.id} editable={draft} onChanged={() => { load(); runCheck(); }} />
          </Section>
          ) : (
          <Section n={1} title="Recruiters" summary={stepSummary[1]} done={stepDone[1]} hint="Paste from Google Sheets/Excel with the header row (every column is kept for {{Column}} in the email, e.g. a UTM link per recruiter), paste plain addresses, upload a CSV/Excel file, or use saved data. Duplicates are removed (the same Gmail inbox written with dots or a +tag counts once); unsubscribed, bounced and bad addresses, recruiters emailed recently and people on a cool-off are skipped at the check.">
            {listCollapsed ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate" title={b.columns.length ? b.columns.join(', ') : undefined}>
                  <b>{total.toLocaleString()}</b> recruiter{total === 1 ? '' : 's'}
                  {b.columns.length > 0 && <span className="text-muted-foreground"> · {b.columns.length} column{b.columns.length === 1 ? '' : 's'}: {b.columns.slice(0, 3).join(', ')}{b.columns.length > 3 ? ', …' : ''}</span>}
                </span>
                <button type="button" onClick={() => setChangingList(true)} aria-expanded={false} className="rounded border bg-background px-2.5 py-1 text-xs hover:bg-elevated">Change list</button>
                <button type="button" onClick={() => setListPreviewOpen(true)} className="rounded border bg-background px-2.5 py-1 text-xs hover:bg-elevated">Preview list</button>
              </div>
            ) : (
            <>
            {total > 0 && (
              <div className="mb-2 flex justify-end">
                <button type="button" onClick={() => setChangingList(false)} aria-expanded className="text-xs text-primary hover:underline">Keep the current list ▴</button>
              </div>
            )}
            <div className="mb-2 flex gap-1 text-xs" role="tablist">
              {(['paste', 'file', 'data'] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={recipientTab === t} onClick={() => setRecipientTab(t)} className={`rounded px-2.5 py-1 ${recipientTab === t ? 'bg-primary text-primary-foreground' : 'border hover:bg-elevated'}`}>
                  {t === 'paste' ? 'Paste' : t === 'file' ? 'Upload file' : 'From Data'}
                </button>
              ))}
            </div>
            {recipientTab === 'paste' && (
              <div className="space-y-2">
                <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={6} className={`${FIELD} font-mono`} placeholder={'Paste from a sheet, header row first:\nName\tEmail\tCompany\tUTM link\nPriya\tpriya@company.com\tAcme\thttps://masai.link/?utm_source=acme\n\n…or just addresses:\npriya@company.com\nRahul Mehta <rahul@corp.in>'} />
                <button type="button" disabled={!pasted.trim() || busy === 'recipients'} onClick={() => setRecipients({ source: 'paste', text: pasted })} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">Use this list</button>
              </div>
            )}
            {recipientTab === 'file' && (
              <input type="file" accept=".csv,.xlsx,.xls,text/csv" disabled={busy === 'recipients'} onChange={async (e) => { const f = e.target.files?.[0]; if (f) setRecipients({ source: 'file', fileName: f.name, base64: await fileToBase64(f) }); e.target.value = ''; }} className="text-sm" />
            )}
            {recipientTab === 'data' && (
              <select defaultValue="" onChange={(e) => e.target.value && setRecipients({ source: 'dataset', datasetId: e.target.value })} className={`${FIELD} sm:w-96`}>
                <option value="">Choose saved data…</option>
                {datasets.map((d) => <option key={d.id} value={d.id}>{d.name}{d._count ? ` (${d._count.records})` : ''}</option>)}
              </select>
            )}
            {b.columns.length > 0 && (
              <div className="mt-3 space-y-2 rounded-md border bg-muted/30 p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">Email address column</span>
                  <select
                    value={b.emailColumn ?? ''}
                    disabled={!lastSource.current || busy === 'recipients'}
                    onChange={(e) => lastSource.current && setRecipients({ ...lastSource.current, emailColumn: e.target.value })}
                    className="rounded border bg-background px-2 py-1 text-xs"
                    title={lastSource.current ? 'Which column holds the address' : 'Add the list again to choose a different column'}
                  >
                    {b.columns.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  {!lastSource.current && <span className="text-muted-foreground">(add the list again to change it)</span>}
                </div>
                <div>
                  <span className="font-medium">Columns you can use in the email</span>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {b.columns.filter((c) => c !== b.emailColumn).map((c) => <code key={c} className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border">{`{{${c}}}`}</code>)}
                  </div>
                </div>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <p><b>{total.toLocaleString()}</b> recruiter{total === 1 ? '' : 's'} in this send{total ? ' (adding a list replaces it)' : ''}.</p>
              {total > 0 && <button type="button" onClick={() => setListPreviewOpen(true)} className="rounded border px-2.5 py-1 text-xs hover:bg-elevated">Preview list</button>}
            </div>
            </>
            )}
            {total > 0 && !isFollowUp && (
              <RecentWindow windowDays={form.repeatWindowDays ?? 10} readOnly={false} onWindow={(n) => edit({ repeatWindowDays: n })} />
            )}
            {listPreviewOpen && <RecruiterListPreview blastId={b.id} open onClose={() => setListPreviewOpen(false)} onChanged={() => void load()} />}
          </Section>
          )}

          <Section n={2} title="How it goes out" summary={stepSummary[2]} done={stepDone[2]}>
            <div className="grid gap-2 sm:grid-cols-2">
              {(['BCC', 'INDIVIDUAL'] as const).map((m) => (
                <label key={m} className={`cursor-pointer rounded-lg border p-3 text-sm ${form.mode === m ? 'border-primary ring-1 ring-primary' : ''}`}>
                  <span className="flex items-center gap-2 font-medium">
                    <input type="radio" name="mode" checked={form.mode === m} onChange={() => edit({ mode: m, gapSeconds: m === 'BCC' ? Math.max(30, form.gapSeconds) : 3 })} />
                    {m === 'BCC' ? 'BCC groups (up to 250 per email)' : 'Individual copies'}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {m === 'BCC'
                      ? 'Fastest; fewest Gmail messages. Recruiters see only the “To” address. Replies are tracked; opens are not (one email goes to many recruiters).'
                      : 'Each recruiter gets their own email (looks the same). You see exactly which recruiters opened. Uses more of the daily allowance.'}
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {form.mode === 'BCC' && (
                <>
                  <label><span className={LABEL}>Visible “To” address</span><input value={form.toAddress ?? ''} onChange={(e) => edit({ toAddress: e.target.value })} className={FIELD} placeholder="placements@masaischool.com" /></label>
                  <label><span className={LABEL}>Recruiters per email (max 250)</span><input type="number" min={1} max={250} value={form.groupSize} onChange={(e) => edit({ groupSize: Math.min(250, Math.max(1, Number(e.target.value) || 1)) })} className={FIELD} /></label>
                </>
              )}
              <label>
                <span className={LABEL}>Pause between emails from the same mailbox (seconds)</span>
                <input type="number" min={form.mode === 'BCC' ? 30 : 3} max={3600} value={form.gapSeconds} onChange={(e) => edit({ gapSeconds: Math.max(form.mode === 'BCC' ? 30 : 3, Number(e.target.value) || 0) })} className={FIELD} />
              </label>
            </div>
            <fieldset className="mt-3">
              <legend className={LABEL}>With more than one mailbox</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(['PARALLEL', 'SEQUENTIAL'] as const).map((o) => (
                  <label key={o} className={`cursor-pointer rounded-lg border p-2.5 text-sm ${(form.sendOrder ?? 'PARALLEL') === o ? 'border-primary ring-1 ring-primary' : ''}`}>
                    <span className="flex items-center gap-2 font-medium">
                      <input type="radio" name="sendOrder" checked={(form.sendOrder ?? 'PARALLEL') === o} onChange={() => edit({ sendOrder: o })} />
                      {o === 'PARALLEL' ? 'All mailboxes together (faster)' : 'One mailbox after another'}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {o === 'PARALLEL'
                        ? 'Batch 1 of every mailbox goes at once, then each mailbox waits its own pause before its next email. 10 mailboxes ≈ 10× faster.'
                        : 'The first mailbox sends until its limit, then the next takes over; the pause is between every email of the send.'}
                    </span>
                  </label>
                ))}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">The pause is always between two emails from the <b>same</b> mailbox, so each Gmail account sends at the pace you set.</p>
            </fieldset>
          </Section>

          <Section n={3} title="The email" summary={stepSummary[3]} done={stepDone[3]}>
            <div className="space-y-3">
              {isFollowUp && <FollowUpTypeChoice value={form.followUpMode ?? 'THREAD'} onChange={(v) => edit(v === 'THREAD' ? { followUpMode: v, subject: parentSubject } : { followUpMode: v })} />}
              <label className="block"><span className={LABEL}>Subject</span><input ref={subjectRef} onFocus={() => (lastField.current = 'subject')} value={form.subject} onChange={(e) => edit({ subject: e.target.value })} readOnly={isFollowUp && (form.followUpMode ?? 'THREAD') === 'THREAD'} className={FIELD} maxLength={300} />
                {isFollowUp && (
                  (form.followUpMode ?? 'THREAD') === 'THREAD'
                    ? <span className="mt-0.5 block text-xs text-muted-foreground">Kept the same as the original, so Gmail puts it in the original thread. Choose “Individual new email” above to change it.</span>
                    : <span className="mt-0.5 block text-xs text-muted-foreground">An individual new email: it starts its own conversation, so the subject can be anything.</span>
                )}
              </label>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-xs font-medium">Message</span>
                </div>
                <MessageEditor
                  ref={bodyRef}
                  value={form.body}
                  format={form.format}
                  onChange={(v) => edit({ body: v })}
                  onFormatChange={(f) => edit({ format: f })}
                  onFocus={() => (lastField.current = 'body')}
                  rows={10}
                  placeholderText={'Dear Hiring Team,\n\n…'}
                  placeholderHtml="Paste your HTML email…"
                />
                <p className="mt-1 text-xs text-muted-foreground">Links are sent exactly as written (no click tracking). An unsubscribe line is added at the bottom.</p>
                <VariablePicker
                  columns={b.columns}
                  emailColumn={b.emailColumn}
                  format={form.format}
                  mode={form.mode}
                  subject={form.subject}
                  body={form.body}
                  onInsert={(token) => {
                    if (lastField.current !== 'subject') return bodyRef.current?.insertText(token);
                    const el = subjectRef.current;
                    const text = form.subject;
                    const at = el?.selectionStart ?? text.length;
                    const end = el?.selectionEnd ?? at;
                    edit({ subject: text.slice(0, at) + token + text.slice(end) });
                    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length, at + token.length); });
                  }}
                  onIndividual={() => edit({ mode: 'INDIVIDUAL', gapSeconds: 3 })}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label><span className={LABEL}>From name</span><input value={form.fromName ?? ''} onChange={(e) => edit({ fromName: e.target.value })} className={FIELD} placeholder="Masai Placements" /></label>
                <label className="sm:col-span-2">
                  <span className={LABEL}>CC (optional, up to 10)</span>
                  <input value={ccText ?? ''} onChange={(e) => { setCcText(e.target.value); edit({ ccAddresses: splitEmails(e.target.value).valid }); }} className={FIELD} placeholder="manager@masaischool.com, team@masaischool.com" />
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {splitEmails(ccText ?? '').invalid.length ? <span className="text-red-600">Not an email address: {splitEmails(ccText ?? '').invalid.join(', ')}. </span> : null}
                    {form.mode === 'BCC' ? 'Copied on every email; recruiters can see CC addresses.' : 'Each CC address gets one copy per recruiter, so CC works with up to 50 recruiters in individual mode.'}
                  </span>
                </label>
                <label><span className={LABEL}>Reply-To (optional)</span><input value={form.replyTo ?? ''} onChange={(e) => edit({ replyTo: e.target.value })} className={FIELD} placeholder="e.g. hr@masaischool.com" /><span className="mt-0.5 block text-xs text-muted-foreground">Replies go to this address <b>and</b> the sending mailbox, so MailFlow still tracks every reply.</span></label>
              </div>
              {detail.hasSignature && (
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.includeSignature} onChange={(e) => edit({ includeSignature: e.target.checked })} />Add my email signature</label>
              )}
            </div>
          </Section>

          <Section n={4} title="Attachments and video" summary={stepSummary[4]} done={stepDone[4]} hint="PDFs from the PDF Library, and optionally a video. Keep attachments under 22 MB in total.">
            <div className="space-y-4">
              <div>
                <span className={LABEL}>PDFs (up to 5)</span>
                {library.length === 0 ? <p className="text-xs text-muted-foreground">No PDFs in the library yet.</p> : (
                  <div className="flex max-h-40 flex-col gap-1 overflow-auto text-sm">
                    {library.map((d) => {
                      const on = form.attachmentDocumentIds.includes(d.id);
                      return (
                        <label key={d.id} className="flex items-center gap-2">
                          <input type="checkbox" checked={on} disabled={!on && form.attachmentDocumentIds.length >= 5} onChange={() => edit({ attachmentDocumentIds: on ? form.attachmentDocumentIds.filter((x) => x !== d.id) : [...form.attachmentDocumentIds, d.id] })} />
                          {d.name}{d.file?.size ? <span className="text-xs text-muted-foreground">({(d.file.size / 1048576).toFixed(1)} MB)</span> : null}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
              <div>
                <span className={LABEL}>Video</span>
                {b.video ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {b.video.mode === 'attach' ? <>🎬 {b.video.fileName} <span className="text-xs text-muted-foreground">({(b.video.size / 1048576).toFixed(1)} MB, attached)</span></> : <>▶ {b.video.title} <span className="truncate text-xs text-muted-foreground">({b.video.url})</span></>}
                    <button type="button" onClick={removeVideo} className="rounded px-2 py-0.5 text-xs text-red-700 hover:bg-elevated">Remove</button>
                  </div>
                ) : (
                  <>
                    <div className="mb-2 flex gap-1 text-xs">
                      <button type="button" onClick={() => setVideoTab('attach')} className={`rounded px-2 py-0.5 ${videoTab === 'attach' ? 'bg-primary text-primary-foreground' : 'border'}`}>Attach a file (≤ 20 MB)</button>
                      <button type="button" onClick={() => setVideoTab('link')} className={`rounded px-2 py-0.5 ${videoTab === 'link' ? 'bg-primary text-primary-foreground' : 'border'}`}>Share a link (any size)</button>
                    </div>
                    {videoTab === 'attach' ? (
                      <>
                        <input type="file" accept="video/mp4,video/quicktime,video/webm,video/x-msvideo,video/x-matroska,video/mpeg" disabled={busy === 'video'} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadVideo(f); e.target.value = ''; }} className="text-sm" />
                        <p className="mt-1 text-xs text-muted-foreground">{busy === 'video' ? 'Uploading…' : 'Best for short clips. With individual copies an attached video can go to at most 50 recruiters — share a link for more.'}</p>
                      </>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-[1fr_14rem_auto]">
                        <input value={videoLink.url} onChange={(e) => setVideoLink({ ...videoLink, url: e.target.value })} className={FIELD} placeholder="https://drive.google.com/… or https://youtu.be/…" />
                        <input value={videoLink.title} onChange={(e) => setVideoLink({ ...videoLink, title: e.target.value })} className={FIELD} maxLength={120} aria-label="Button text" />
                        <button type="button" disabled={!videoLink.url.trim()} onClick={async () => {
                          const res = await fetch(`/api/recruiter-blasts/${params.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ videoLink }) }).catch(() => null);
                          const j = await res?.json().catch(() => ({}));
                          if (res?.ok) { toast.success('Video button added to the email.'); load(); } else toast.error(j?.error ?? 'Could not add the video link.');
                        }} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">Add</button>
                        <p className="text-xs text-muted-foreground sm:col-span-3">Shows a “▶ Watch the video” button (with the thumbnail for YouTube). Make sure the Drive file is shared “Anyone with the link”.</p>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </Section>

          <Section n={5} title="Send from" summary={stepSummary[5]} done={stepDone[5]} hint={form.sendOrder === 'SEQUENTIAL' ? "Tick the mailboxes to use, in order. MailFlow moves to the next one when a mailbox reaches its limit for this send, Google's daily limit, or is paused by Gmail. Leave a limit empty for no extra limit." : "Tick the mailboxes to use. They all send together, each with its own pause; if one reaches its limit for this send or Google's daily limit, or Gmail pauses it, its batches move to the others. Leave a limit empty for no extra limit."}>
            {detail.org && (
              <div className="mb-3 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs" data-send-org>
                <label className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">Send as organisation</span>
                  {(detail.orgOptions?.length ?? 0) > 1 && draft ? (
                    <select className="input !w-auto !py-0.5 text-xs" value={detail.org.id} onChange={(e) => void changeOrg(e.target.value)} aria-label="Send as organisation">
                      {detail.orgOptions!.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  ) : (
                    <b>{detail.org.name}</b>
                  )}
                </label>
                <p className="mt-1 text-muted-foreground">
                  Only {detail.org.name}’s mailboxes can send this{detail.org.domains.length ? ` (${detail.org.domains.map((d) => '@' + d).join(', ')} addresses)` : ''}: another team’s or brand’s mailboxes are never offered.
                </p>
              </div>
            )}
            {detail.mailboxes.length === 0 ? <p className="text-sm text-muted-foreground">{detail.org ? `No connected mailbox of ${detail.org.name} is available: connect your Gmail in Settings, or ask a teammate in ${detail.org.name} to share theirs as a backup.` : 'Connect your Gmail in Settings first.'}</p> : (
              <>
              <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-muted/30 p-2 text-xs">
                <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); applyLimitToAll(); }}>
                  <label className="flex items-center gap-1">Limit for every mailbox
                    <input type="number" min={1} max={MAX_LIMIT} value={limitAll} onChange={(e) => setLimitAll(e.target.value)} className="w-24 rounded border bg-background px-1 py-0.5" placeholder="e.g. 400" aria-label="Limit for every mailbox, in recruiters" />
                    recruiters
                  </label>
                  <button type="submit" disabled={!limitAll || Number(limitAll) <= 0} className="rounded border bg-background px-2 py-0.5 hover:bg-elevated disabled:opacity-50">Apply to all</button>
                  <button type="button" onClick={resetLimits} disabled={!anyLimit && defaultLimit === null && !limitAll} className="rounded px-2 py-0.5 text-muted-foreground hover:bg-elevated disabled:opacity-50">Reset limits</button>
                </form>
                <span className="flex-1" />
                <span className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">{chosen.length} of {detail.mailboxes.length} ticked</span>
                  <button type="button" onClick={() => tick(tickable.map((m) => m.id))} disabled={!tickable.length || chosen.length >= MAX_MAILBOXES} className="rounded px-1.5 py-0.5 text-primary hover:bg-elevated disabled:opacity-50">Select all</button>
                  <button type="button" onClick={() => edit({ accountIds: [] })} disabled={!chosen.length} className="rounded px-1.5 py-0.5 text-primary hover:bg-elevated disabled:opacity-50">Clear</button>
                </span>
                {defaultLimit !== null && <p className="w-full text-muted-foreground">Mailboxes you tick from now on get a limit of {defaultLimit.toLocaleString()} recruiters (change it on each one below).</p>}
              </div>
              <ul className="space-y-2">
                {mailboxOrder.map((m) => {
                  const on = chosen.includes(m.id);
                  const idx = chosen.indexOf(m.id);
                  return (
                    <li key={m.id} className={`flex flex-wrap items-center gap-3 rounded border p-2 text-sm ${on ? '' : 'opacity-70'}`}>
                      <input type="checkbox" checked={on} disabled={m.status !== 'CONNECTED' && !on} onChange={() => (on ? edit({ accountIds: chosen.filter((x) => x !== m.id) }) : tick([m.id]))} aria-label={`Send from ${m.emailAddress}`} />
                      <span className="min-w-0 flex-1">
                        {on && <span className="mr-1 text-xs text-muted-foreground">{idx + 1}.</span>}
                        {m.emailAddress} <span className="text-xs text-muted-foreground">{m.own ? '(you)' : m.ownerName ? `(${m.ownerName})` : ''}</span>
                        {m.status !== 'CONNECTED' && <span className="ml-1 text-xs text-red-600">{m.status.toLowerCase()}</span>}
                        <span className="block text-xs text-muted-foreground">Sent today: {m.sentLast24h.toLocaleString()} / {m.dailyLimit.toLocaleString()} emails</span>
                      </span>
                      {on && (
                        <>
                          <label className="flex items-center gap-1 text-xs">Limit for this send
                            <input type="number" min={0} value={form.accountLimits?.[m.id] ?? ''} onChange={(e) => {
                              const v = Number(e.target.value);
                              const limits = { ...(form.accountLimits ?? {}) };
                              if (!e.target.value || v <= 0) delete limits[m.id]; else limits[m.id] = Math.min(MAX_LIMIT, Math.floor(v));
                              edit({ accountLimits: limits });
                            }} className="w-24 rounded border bg-background px-1 py-0.5" placeholder="no limit" aria-label={`Most recruiters from ${m.emailAddress}`} />
                            recruiters
                          </label>
                          <button type="button" disabled={idx === 0} onClick={() => { const a = [...chosen]; [a[idx - 1], a[idx]] = [a[idx]!, a[idx - 1]!]; edit({ accountIds: a }); }} className="rounded px-1.5 text-xs hover:bg-elevated disabled:opacity-30" aria-label="Move up">↑</button>
                          <button type="button" disabled={idx === chosen.length - 1} onClick={() => { const a = [...chosen]; [a[idx + 1], a[idx]] = [a[idx]!, a[idx + 1]!]; edit({ accountIds: a }); }} className="rounded px-1.5 text-xs hover:bg-elevated disabled:opacity-30" aria-label="Move down">↓</button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
              </>
            )}
            {form.mode === 'BCC' && <p className="mt-2 text-xs text-muted-foreground">Limits count whole groups: with groups of {form.groupSize}, a limit of 400 lets that mailbox send {Math.floor(400 / Math.max(1, form.groupSize))} group{Math.floor(400 / Math.max(1, form.groupSize)) === 1 ? '' : 's'} ({(Math.floor(400 / Math.max(1, form.groupSize)) * form.groupSize).toLocaleString()} recruiters).</p>}
          </Section>

        </div>
        <aside className="min-w-0 lg:sticky lg:top-4 lg:h-[calc(100dvh-2rem)]">
          <LivePreview
            html={preview}
            envelope={{
              mode: form.mode,
              fromName: form.fromName,
              fromEmail: detail.mailboxes.find((m) => m.id === form.accountIds[0])?.emailAddress ?? null,
              toAddress: form.toAddress,
              ccAddresses: splitEmails(ccText ?? '').valid,
              replyTo: form.replyTo,
              subject: previewAs.recipient && previewAs.subject !== null && form.mode === 'INDIVIDUAL' ? previewAs.subject : form.subject,
              previewAs: form.mode === 'INDIVIDUAL' ? previewAs.recipient : null,
              perEmail: form.groupSize,
              attachments: [
                ...library.filter((d) => form.attachmentDocumentIds.includes(d.id)).map((d) => d.name),
                ...(b.video?.mode === 'attach' ? [`${b.video.fileName} (video)`] : []),
              ],
            }}
          />
        </aside>
        </div>

          <Section n={6} title="Batches and who receives it" summary={stepSummary[6]} done={stepDone[6]} hint="Worked out from the recruiters, batch size, mailboxes and limits above, and updated as you change them. Each batch is one email; it goes from the mailbox shown.">
            {!(detail.counts.total ?? 0) ? (
              <p className="text-sm text-muted-foreground">Add recruiters in step 1 to see the batches.</p>
            ) : !form.accountIds.length ? (
              <p className="text-sm text-muted-foreground">Choose at least one mailbox in step 5 to see which account sends each batch.</p>
            ) : !check ? (
              <p className="text-sm text-muted-foreground">{checking ? 'Working out the batches…' : 'Batches will appear here.'}</p>
            ) : (
              <div className={`space-y-3 ${checking ? 'opacity-60 transition-opacity' : ''}`}>
                <SendSummary items={summaryItems(form, check, detail, library, splitEmails(ccText ?? '').valid)} warnings={summaryWarnings(form, check)} />
                <WhoReceives
                  plan={check}
                  byMailbox={check.byMailbox ?? []}
                  total={check.total}
                  html={preview}
                  subject={form.subject}
                  mode={form.mode}
                  parallel={(check.sendOrder ?? form.sendOrder) !== 'SEQUENTIAL'}
                  blastId={b.id}
                  version={`${form.mode}|${form.subject}|${preview.length}|${hashText(preview)}`}
                  envelope={{ mode: form.mode, fromName: form.fromName, toAddress: form.toAddress, ccAddresses: splitEmails(ccText ?? '').valid, replyTo: form.replyTo }}
                />
              </div>
            )}
          </Section>

          <Section n={7} title="Check and send" summary={stepSummary[7]} done={stepDone[7]}>
            {isFollowUp && <FollowUpTypeChoice value={form.followUpMode ?? 'THREAD'} onChange={(v) => edit(v === 'THREAD' ? { followUpMode: v, subject: parentSubject } : { followUpMode: v })} />}
            {isFollowUp && (form.followUpMode ?? 'THREAD') === 'THREAD' && <MailboxDownChoice value={form.onMailboxDown ?? 'WAIT'} onChange={(v) => edit({ onMailboxDown: v })} />}
            {isFollowUp && (form.followUpMode ?? 'THREAD') === 'THREAD' && check?.followUp && (
              <p className="mb-3 rounded border bg-muted/30 p-2 text-sm">
                <b>{check.followUp.replying.toLocaleString()}</b> email{check.followUp.replying === 1 ? '' : 's'} continue{check.followUp.replying === 1 ? 's' : ''} the original Gmail thread
                {check.followUp.newThread > 0 && <> · <b>{check.followUp.newThread.toLocaleString()}</b> start{check.followUp.newThread === 1 ? 's' : ''} a new thread (new addresses, or sent from another mailbox)</>}.
                {check.followUp.missingMailboxes.length > 0 && (form.onMailboxDown ?? 'WAIT') === 'WAIT' && (
                  <span className="mt-1 block text-red-700 dark:text-red-400">The original email went out from a mailbox that is not ticked in “Send from”. Tick it, or choose “Use another chosen mailbox”, before sending.</span>
                )}
              </p>
            )}
            <fieldset className="mb-4 space-y-1 rounded border p-3">
              <legend className="sr-only">Send from</legend>
              <p className="text-xs font-medium">Send from</p>
              {laptop?.activeServer === 'laptop' ? (
                <p className="text-xs text-muted-foreground">
                  <span className="mr-1 rounded bg-sky-100 px-1.5 py-0.5 text-sky-900 dark:bg-sky-950 dark:text-sky-100">Already running on the laptop</span>
                  MailFlow runs on the laptop server right now, so this send goes out from there.
                </p>
              ) : (
                <>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="runOn" value="cloud" checked={runOn === 'cloud'} onChange={() => setRunOn('cloud')} />
                    Cloud <span className="text-xs text-muted-foreground">(default)</span>
                  </label>
                  <label className={`flex items-start gap-2 ${laptop?.laptopOnline ? '' : 'opacity-60'}`} title={laptop?.laptopOnline ? undefined : 'Laptop is offline'}>
                    <input type="radio" name="runOn" value="laptop" className="mt-1" checked={runOn === 'laptop'} disabled={!laptop?.laptopOnline} onChange={() => setRunOn('laptop')} />
                    <span>
                      This laptop <span className="text-xs text-muted-foreground">— saves Vercel’s monthly CPU; needs the laptop on until the send finishes</span>
                      {!laptop?.laptopOnline && <span className="block text-xs text-red-700 dark:text-red-400">{laptop ? 'Laptop is offline' : 'Checking the laptop…'}</span>}
                    </span>
                  </label>
                </>
              )}
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={runCheck} disabled={checking || saving === 'saving'} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">{checking ? 'Checking…' : 'Check again'}</button>
              <button type="button" onClick={async () => { const j = await post('/test', {}, 'test'); if (j) toast.success(`Test sent to ${j.to} from ${j.from}.`); }} disabled={busy === 'test' || saving === 'saving'} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">{busy === 'test' ? 'Sending test…' : 'Send a test to me'}</button>
            </div>
            {check && (
              <div className="mt-4 space-y-3 text-sm">
                <p>
                  <b>{check.eligible.toLocaleString()}</b> of {check.total.toLocaleString()} recruiters will get it, in <b>{check.messages.toLocaleString()}</b> email{check.messages === 1 ? '' : 's'}
                  {form.mode === 'BCC' ? ` (up to ${check.perMessage} each)` : ''}. At least {check.estimatedMinutes} minute{check.estimatedMinutes === 1 ? '' : 's'} (just the pause you set); once it is sending, this page counts down the real time left.
                </p>
                {check.messagesPossibleToday < check.messages && (
                  <p className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
                    The chosen mailboxes can send about {check.messagesPossibleToday} of these {check.messages} emails today; the rest go out automatically as their daily limits free up. Tick more mailboxes to finish sooner.
                  </p>
                )}
                {Object.keys(check.skippedByReason).length > 0 && (
                  <details>
                    <summary className="cursor-pointer">{Object.values(check.skippedByReason).reduce((a, b2) => a + b2, 0)} skipped: {Object.entries(check.skippedByReason).map(([k, v]) => `${v} ${SKIP_LABEL[k] ?? k}`).join(', ')}</summary>
                    <ul className="mt-1 max-h-40 overflow-auto text-xs text-muted-foreground">{check.skipped.map((s) => <li key={s.email}>{s.email} — {s.reason}</li>)}</ul>
                  </details>
                )}
                <div className="flex flex-wrap items-end gap-2 border-t pt-3">
                  <button type="button" onClick={() => start(false)} disabled={busy === 'start' || check.eligible === 0 || saving === 'saving' || saving === 'error'} title={saving === 'saving' ? 'Saving your last change…' : saving === 'error' ? 'Your last change wasn’t saved' : undefined} className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{busy === 'start' ? 'Starting…' : 'Send now'}</button>
                  <label className="text-xs">or schedule for <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className="ml-1 rounded border bg-background px-1 py-0.5" /></label>
                  <button type="button" onClick={() => start(true)} disabled={!scheduleAt || busy === 'start' || check.eligible === 0 || saving === 'saving' || saving === 'error'} className="rounded border px-3 py-1.5 text-sm hover:bg-elevated disabled:opacity-50">Schedule</button>
                </div>
              </div>
            )}
          </Section>

        </>
      )}
    </div>
    </StepsContext.Provider>
  );
}

/** The settings of a send, as the "Review before sending" card lists them. */
function summaryItems(form: Blast, check: Check, detail: Detail, library: { id: string; name: string }[], cc: string[]): [string, string][] {
  const mailboxes = form.accountIds
    .map((id) => detail.mailboxes.find((m) => m.id === id))
    .filter((m): m is Mailbox => !!m)
    .map((m, i) => `${i + 1}. ${m.emailAddress}${form.accountLimits?.[m.id] ? ` (limit ${form.accountLimits[m.id]})` : ''}`)
    .join(', ');
  const skipped = check.total - check.eligible;
  const docs = library.filter((d) => form.attachmentDocumentIds.includes(d.id)).map((d) => d.name);
  const video = detail.blast.video ? (detail.blast.video.mode === 'attach' ? `${detail.blast.video.fileName} (attached)` : `${detail.blast.video.title} (link)`) : '';
  return [
    ['Send as', form.mode === 'BCC' ? `BCC groups of up to ${check.perMessage}` : 'Individual copies (one email per recruiter)'],
    ['Recruiters', `${check.eligible.toLocaleString()} will get it${skipped ? ` · ${skipped.toLocaleString()} skipped` : ''} (of ${check.total.toLocaleString()})`],
    ['Batches', `${check.messages.toLocaleString()} email${check.messages === 1 ? '' : 's'}${check.sendOrder !== 'SEQUENTIAL' && check.rounds ? ` in ${check.rounds.toLocaleString()} round${check.rounds === 1 ? '' : 's'} (all mailboxes together)` : ''}`],
    ['Pause', `${form.gapSeconds}s between emails from the same mailbox · at least ${check.estimatedMinutes} min (the real time left shows once it is sending)`],
    ['From name', form.fromName ?? ''],
    [form.sendOrder === 'SEQUENTIAL' ? 'Sending accounts (in order)' : 'Sending accounts (together)', mailboxes],
    ['To', form.mode === 'BCC' ? form.toAddress ?? '' : 'each recruiter'],
    ['CC', cc.join(', ')],
    ['BCC', form.mode === 'BCC' ? 'the recruiters of each batch' : ''],
    ['Reply-To', form.replyTo ? `${form.replyTo} + the sending account (so replies are tracked)` : 'the sending account'],
    ['Subject', form.subject],
    ['Attachments', [...docs, ...(video ? [video] : [])].join(', ')],
    ['Tracking', form.mode === 'INDIVIDUAL' ? 'opens and replies (links are sent as written)' : 'replies (opens only for individual copies; links are sent as written)'],
  ];
}

function summaryWarnings(form: Blast, check: Check): string[] {
  const w: string[] = [];
  if (!form.subject.trim()) w.push('Add a subject.');
  w.push(...variableProblems({ columns: form.columns ?? [], mode: form.mode, subject: form.subject, body: form.body }));
  const blanks = placeholderMessage(leftoverPlaceholders(form.subject, form.body));
  if (blanks) w.push(blanks);
  if (check.skippedByReason.RECENTLY_EMAILED) w.push(`${check.skippedByReason.RECENTLY_EMAILED.toLocaleString()} recruiter(s) were emailed in the last ${check.recent?.windowDays ?? 10} days and will be skipped. Open “Recruiters” and press “Review and choose” to send to any of them again.`);
  if (check.skippedByReason.MISSING_VALUE) w.push(`${check.skippedByReason.MISSING_VALUE} recruiter(s) have an empty value for a {{variable}} and will be skipped; fill the list in, or give it a fallback like {{Name | there}}.`);
  if (form.mode === 'BCC' && !form.toAddress) w.push('BCC sends need a visible “To” address.');
  if (check.messagesPossibleToday < check.messages) w.push(`The chosen accounts can send about ${check.messagesPossibleToday} of these ${check.messages} emails today; the rest go out as their daily limits free up.`);
  if (check.batchesLater > 0) w.push('Some batches have no account with room today (see “later” below): raise a limit or tick another account to send them today.');
  return w;
}

/** Comma / space / newline separated addresses: the valid ones (lower-cased, unique) and the rest. */
function splitEmails(text: string): { valid: string[]; invalid: string[] } {
  const parts = text.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
  const ok = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  return { valid: [...new Set(parts.filter(ok).map((p) => p.toLowerCase()))].slice(0, 10), invalid: parts.filter((p) => !ok(p)) };
}

function pickEditable(b: Blast) {
  return {
    name: b.name, mode: b.mode, toAddress: b.toAddress, subject: b.subject, body: b.body, format: b.format, includeSignature: b.includeSignature,
    fromName: b.fromName, replyTo: b.replyTo, ccAddresses: b.ccAddresses ?? [], accountIds: b.accountIds, accountLimits: b.accountLimits ?? {}, attachmentDocumentIds: b.attachmentDocumentIds,
    groupSize: b.groupSize, gapSeconds: b.gapSeconds, sendOrder: b.sendOrder ?? 'PARALLEL', repeatWindowDays: b.repeatWindowDays ?? 10,
    ...(b.parentBlastId ? { onMailboxDown: b.onMailboxDown ?? 'WAIT', followUpMode: b.followUpMode ?? 'THREAD' } : {}),
  };
}

const RECIPIENTS_PER_PAGE = 200; // matches app/api/recruiter-blasts/[id]/route.ts

/** Start, end (expected while it is sending), how long it has run, and a live time-left countdown. */
/** "13 emails", "1.2 emails", "1 email": the pace in words. */
function perMinute(rate: number): string {
  const n = rate >= 10 ? String(Math.round(rate)) : rate.toFixed(1).replace(/\.0$/, '');
  return `${n} email${n === '1' ? '' : 's'}`;
}

function SendTimes({ blast, eta }: { blast: Blast; eta: { at: number | null; basis: EtaBasis; rate: number | null } | null }) {
  const sending = blast.status === 'SENDING';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sending) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sending]);
  const started = blast.startedAt ? new Date(blast.startedAt).getTime() : null;
  const ended = blast.completedAt ? new Date(blast.completedAt).getTime() : null;
  const elapsed = started ? (ended ?? now) - started : null;
  const left = eta?.at != null ? Math.max(0, eta.at - now) : null;
  const wait = (blast.note ?? '').replace(/^Waiting:\s*/i, '').trim();
  const cell = 'min-w-0';
  const label = 'text-xs text-muted-foreground';
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-3 sm:grid-cols-4" aria-label="Send times">
      <div className={cell}>
        <div className={label}>{started ? 'Started' : 'Scheduled for'}</div>
        <div className="text-sm font-semibold">{formatIst(started ?? blast.scheduledAt)}</div>
      </div>
      <div className={cell}>
        <div className={label}>{ended ? 'Ended' : sending && eta?.at != null ? 'Expected end' : 'Ended'}</div>
        <div className="text-sm font-semibold">{ended ? formatIst(ended) : sending && eta?.at != null ? formatIst(eta.at) : '—'}</div>
      </div>
      <div className={cell}>
        <div className={label}>Time taken so far</div>
        <div className="text-sm font-semibold tabular-nums">{elapsed !== null ? formatDuration(elapsed) : '—'}</div>
      </div>
      <div className={cell}>
        <div className={label}>{ended ? 'Finished' : 'Time left'}</div>
        {ended ? (
          <div className="text-sm font-semibold">Done in {elapsed !== null ? formatDuration(elapsed) : '—'}</div>
        ) : sending ? (
          <>
            <div className="text-xl font-semibold tabular-nums" aria-live="off">
              {left !== null ? (left > 0 ? formatCountdown(left) : 'finishing…') : eta?.basis === 'waiting' ? 'waiting' : '…'}
            </div>
            <div className="text-xs text-muted-foreground">
              {eta?.basis === 'waiting'
                ? wait || 'Nothing sent for 10 minutes: waiting for a mailbox (its limit or a pause). It carries on by itself.'
                : eta?.rate
                  ? `about ${perMinute(eta.rate)} a minute; worked out again as it sends`
                  : 'working it out from the first emails…'}
            </div>
          </>
        ) : blast.status === 'PAUSED' ? (
          <div className="text-sm font-semibold">Paused</div>
        ) : (
          <div className="text-sm font-semibold">—</div>
        )}
      </div>
    </div>
  );
}

function Progress({ detail, page, onPage, eta }: { detail: Detail; page: number; onPage: (p: number) => void; eta: { at: number | null; basis: EtaBasis; rate: number | null } | null }) {
  const b = detail.blast;
  const [open, setOpen] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const openIndex = open ? detail.recipients.findIndex((r) => r.email === open) : -1;
  const { messagesSent: sentMessages, messagesTotal: totalMessages, openedRecruiters } = detail.stats;
  // Open counts only where they name a recruiter: a BCC email is one message for many people.
  const showOpens = b.mode === 'INDIVIDUAL';
  const share = totalMessages ? sentMessages / totalMessages : 0;
  // Every number opens the recruiters / emails it counted (components/drill/Drill.tsx → /api/drill).
  const rd = (kind: string, title: string, view?: string): DrillSpec => ({ kind, title: `${b.name} · ${title}`, params: { blastId: b.id, view } });
  const num = (n: number, spec: DrillSpec, text?: string) => (n > 0 ? <Drill spec={spec}>{text ?? n.toLocaleString()}</Drill> : (text ?? n.toLocaleString()));
  const sentRecruiters = detail.counts.SENT ?? 0;
  const problems = (detail.counts.SKIPPED ?? 0) + (detail.counts.FAILED ?? 0) + (detail.counts.BOUNCED ?? 0);
  return (
    <div className="space-y-4">
      <section className="rounded-lg border bg-card p-4">
        <div className={`grid grid-cols-2 gap-3 ${showOpens ? 'sm:grid-cols-5' : 'sm:grid-cols-4'}`}>
          <div><div className="text-xs text-muted-foreground" title="Gmail took the email for these recruiters (delivered so far, plus those whose address bounced afterwards)">Recruiters accepted</div><div className="text-xl font-semibold">{num(detail.counts.ACCEPTED ?? 0, rd('recruiter-recipients', 'Recruiters accepted by Gmail', 'accepted'))} / {((detail.counts.total ?? 0) - (detail.counts.SKIPPED ?? 0)).toLocaleString()}</div><div className="text-xs text-muted-foreground" title="Accepted and not bounced (yet): a bounce can still arrive for a few days">{num(sentRecruiters, rd('recruiter-recipients', 'Recruiters delivered so far', 'delivered'))} delivered so far</div></div>
          <div><div className="text-xs text-muted-foreground">Emails sent</div><div className="text-xl font-semibold">{num(sentMessages, rd('recruiter-messages', 'Emails sent', 'sent'), String(sentMessages))} / {totalMessages}</div></div>
          {showOpens && <div><div className="text-xs text-muted-foreground">Recruiters who opened</div><div className="text-xl font-semibold">{num(openedRecruiters, rd('recruiter-recipients', 'Recruiters who opened', 'opened'), String(openedRecruiters))}</div></div>}
          <div><div className="text-xs text-muted-foreground" title="Delivered recruiters who wrote back from the address that was emailed. A reply from a colleague or an alias is not counted here (it is in the Inbox).">Recruiters who replied</div><div className="text-xl font-semibold">{num(detail.counts.REPLIED ?? 0, { ...rd('recruiter-recipients', 'Recruiters who replied', 'replied'), openHref: `/inbox?filter=all&q=${encodeURIComponent(b.subject.trim())}` })}</div></div>
          <div><div className="text-xs text-muted-foreground">Skipped / failed / bounced</div><div className="text-xl font-semibold">{num(problems, rd('recruiter-recipients', 'Skipped, failed or bounced', 'problems'), String(problems))}{(detail.counts.BOUNCED ?? 0) > 0 && <span className="ml-1 text-xs font-normal text-muted-foreground">(<Drill spec={rd('recruiter-recipients', 'Bounced recruiters', 'bounced')}>{detail.counts.BOUNCED} bounced</Drill>)</span>}</div></div>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={sentMessages} aria-valuemax={totalMessages} aria-label="Emails sent">
          <div className="h-full bg-primary" style={{ width: `${share * 100}%` }} />
        </div>
        <SendTimes blast={b} eta={eta} />
        {b.mode === 'BCC' && <p className="mt-2 text-xs text-muted-foreground">Replies show who engaged. Opens aren&apos;t tracked for BCC sends (one email goes to many recruiters, so it can&apos;t say who opened); use individual copies to see opens.</p>}
      </section>

      <section className="rounded-lg border bg-card p-4">
        <h2 className="mb-2 text-sm font-semibold">{b.mode === 'BCC' ? 'Groups' : 'Emails'}</h2>
        <div className="max-h-96 overflow-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
              <tr><th className="py-1 pr-2 font-medium">#</th><th className="py-1 pr-2 font-medium">Recruiters</th><th className="py-1 pr-2 font-medium">From</th><th className="py-1 pr-2 font-medium">Sent</th>{showOpens && <th className="py-1 pr-2 font-medium">Opens</th>}<th className="py-1 font-medium">Status</th></tr>
            </thead>
            <tbody>
              {detail.groups.map((g) => (
                <tr key={g.id} className="border-t border-border-subtle align-top">
                  <td className="py-1 pr-2">{g.seq}</td>
                  <td className="py-1 pr-2">{g.recipientCount}</td>
                  <td className="py-1 pr-2 text-xs">{g.fromEmail ?? '—'}</td>
                  <td className="whitespace-nowrap py-1 pr-2 text-xs">{g.sentAt && g.status === 'SENT' ? formatIstSeconds(g.sentAt) : '—'}</td>
                  {showOpens && <td className="py-1 pr-2">{g.openCount}{g.firstOpenedAt && <span className="block text-xs text-muted-foreground">at {formatIstSeconds(g.firstOpenedAt)}</span>}</td>}
                  <td className="py-1 text-xs">{g.status.toLowerCase()}{g.error && g.status !== 'SENT' && <span className="block text-red-600">{g.error}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border bg-card p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Recruiters</h2>
          {(detail.counts.total ?? 0) > 0 && <button type="button" onClick={() => setListOpen(true)} className="rounded border px-2.5 py-1 text-xs hover:bg-elevated">Preview list</button>}
        </div>
        {listOpen && <RecruiterListPreview blastId={b.id} open onClose={() => setListOpen(false)} />}
        <div className="max-h-96 overflow-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
              <tr><th className="py-1 pr-2 font-medium">Recruiter</th><th className="py-1 pr-2 font-medium">Status</th>{b.mode === 'INDIVIDUAL' && <th className="py-1 pr-2 font-medium">Opened</th>}<th className="py-1 font-medium">Replied</th></tr>
            </thead>
            <tbody>
              {detail.recipients.map((r) => (
                <tr key={r.email} onClick={() => setOpen(r.email)} title="Show the email this recruiter got" className={`cursor-pointer border-t border-border-subtle align-top hover:bg-elevated ${open === r.email ? 'bg-primary/10' : ''}`}>
                  <td className="py-1 pr-2"><span className="flex items-center gap-2"><Avatar email={r.email} name={r.name} size={24} /><span className="min-w-0">{r.name ? <>{r.name} <span className="text-xs text-muted-foreground">{r.email}</span></> : r.email}</span></span></td>
                  <td className="py-1 pr-2 text-xs">{r.status.toLowerCase()}{r.skipReason && <span className="block text-muted-foreground">{r.skipReason}</span>}</td>
                  {b.mode === 'INDIVIDUAL' && (
                    <td className="py-1 pr-2 text-xs" title={r.openCount === 0 && (r.opensIgnored ?? 0) > 0 ? `${r.opensIgnored} automatic ${r.opensIgnored === 1 ? 'hit' : 'hits'} ignored (${r.status === 'SENT' ? 'a mail-security scanner, not a reader' : 'the email did not reach this recruiter'})` : undefined}>
                      {r.openCount > 0 ? `✓ ${r.openCount}× · ${r.openedAt ? formatIstSeconds(r.openedAt) : ''}` : '—'}
                    </td>
                  )}
                  <td className="py-1 text-xs">{r.repliedAt ? <a onClick={(ev) => ev.stopPropagation()} className="text-primary hover:underline" href={`/inbox?filter=all&q=${encodeURIComponent(r.email)}`}>✓ {fmtDateTime(r.repliedAt)}</a> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-2 space-y-1">
          <Pager page={page} pages={Math.max(1, Math.ceil((detail.counts.total ?? 0) / RECIPIENTS_PER_PAGE))} onPage={onPage} label="Recruiter pages" />
          <p className="text-center text-xs text-muted-foreground">{(detail.counts.total ?? 0).toLocaleString()} recruiters · replied first{detail.blast.mode === 'INDIVIDUAL' ? ', then most opened' : ''}. Click one to see the email they got.</p>
          {showOpens && <p className="mx-auto max-w-3xl text-center text-xs text-muted-foreground">{OPENS_EXPLAINED}</p>}
        </div>
      </section>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setOpen(null)} role="dialog" aria-label="The email this recruiter got">
          <div className="h-full w-full max-w-2xl overflow-auto bg-background p-3 shadow-2xl" onClick={(ev) => ev.stopPropagation()}>
            <RecipientPanel
              blastId={b.id}
              email={open}
              version={b.status}
              envelope={{ mode: b.mode, fromName: b.fromName, toAddress: b.toAddress, ccAddresses: b.ccAddresses ?? [], replyTo: b.replyTo }}
              position={openIndex >= 0 ? { index: openIndex, total: detail.recipients.length } : undefined}
              onStep={(d) => { const next = detail.recipients[openIndex + d]; if (next) setOpen(next.email); }}
              onClose={() => setOpen(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** A short fingerprint of the email, so a recruiter's cached preview is refreshed when it changes. */
function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
