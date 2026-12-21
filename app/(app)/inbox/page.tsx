'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from '@/components/ui/AppLink';
import { CheckCheck, MailOpen, SlidersHorizontal, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { toast } from 'sonner';
import { useAutoSync } from '@/components/inbox/useAutoSync';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { contextLine } from '@/lib/loading/pick';
import { fmtDate } from '@/lib/format';
import { advancedCount, cleanDay, type InboxAdvanced } from '@/lib/inbox/filters';

/** India's calendar day, n days back (YYYY-MM-DD), for the date presets. */
const istDay = (back = 0) => new Date(Date.now() + 330 * 60_000 - back * 86_400_000).toISOString().slice(0, 10);
const DATE_PRESETS: { label: string; from: () => string; to: () => string }[] = [
  { label: 'Today', from: () => istDay(0), to: () => istDay(0) },
  { label: 'Yesterday', from: () => istDay(1), to: () => istDay(1) },
  { label: 'Last 7 days', from: () => istDay(6), to: () => istDay(0) },
  { label: 'Last 30 days', from: () => istDay(29), to: () => istDay(0) },
];
const showDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const SOURCE_LABEL: Record<InboxAdvanced['source'], string> = { any: 'All conversations', recruiter: 'Recruiter sends only', other: 'Everything except recruiter sends' };

interface InboxRow {
  id: string;
  subject: string;
  status: string;
  unread: boolean;
  lastMessageAt: string | null;
  messageCount: number;
  contact: { id: string; name: string | null; primaryEmail: string } | null;
  recipientEmail: string;
  assignee: { id: string; name: string } | null;
  tags: { name: string; color: string | null }[];
  lastMessage: { snippet: string | null; direction: string; classification: string; senderName: string | null } | null;
  firstMessageDirection: string | null;
  slaBreached?: boolean;
  slaMinutesOverdue?: number;
  aiDraft?: boolean;
  /** Whose inbox it comes from, when it isn't mine (shared with me, or assigned from another inbox). */
  mailbox?: { emailAddress: string; displayName: string | null } | null;
}

const FILTERS: { key: string; label: string; countKey?: 'unread' | 'mine' | 'open' | 'waiting' }[] = [
  { key: 'unread', label: 'Unread', countKey: 'unread' },
  { key: 'mine', label: 'Assigned to me', countKey: 'mine' },
  { key: 'open', label: 'Open', countKey: 'open' },
  { key: 'waiting', label: 'Waiting for student', countKey: 'waiting' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'all', label: 'All' },
];

const PAGE_SIZE = 40;

function timeAgo(iso: string | null): string {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return fmtDate(iso);
}

/** One active filter as a removable chip. */
function Chip({ children, onClear }: { children: React.ReactNode; onClear: () => void }) {
  return (
    <span className="inline-flex max-w-[22rem] items-center gap-1 rounded-full border bg-muted px-2 py-0.5">
      <span className="truncate">{children}</span>
      <button type="button" onClick={onClear} aria-label="Remove this filter" className="rounded-full hover:bg-elevated"><X className="h-3 w-3" aria-hidden /></button>
    </span>
  );
}

/** §51/§109 Inbox: filter rail + conversation list with bulk actions. */
export default function InboxPage() {
  const [filter, setFilter] = useState('open');
  // "Shared with me" shows the inboxes teammates shared in Settings → Inbox sharing.
  // "Team replies" (admins): every reply in any mailbox of the organisation, optionally one mailbox owner.
  const [scope, setScope] = useState<'mine' | 'shared' | 'team'>('mine');
  const [hasShared, setHasShared] = useState(false);
  const [canSeeTeam, setCanSeeTeam] = useState(false);
  const [ownerId, setOwnerId] = useState('');
  const [owners, setOwners] = useState<{ id: string; name: string; count: number }[]>([]);
  // Team view: mailboxes whose replies are not being read (behind, or disconnected). Empty when all is well.
  const [replySync, setReplySync] = useState<{ lagging: { email: string; minutes: number | null }[]; unreadable: { email: string; status: string }[]; scanBehind?: { email: string; minutes: number | null }[] } | null>(null);
  const [q, setQ] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [tag, setTag] = useState('');
  // Advanced filters (lib/inbox/filters.ts): who the conversation is with, a date range (India days), where it came from.
  const [showFilters, setShowFilters] = useState(false);
  const [sender, setSender] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dateBy, setDateBy] = useState<InboxAdvanced['dateBy']>('last');
  const [source, setSource] = useState<InboxAdvanced['source']>('any');
  const [senderHints, setSenderHints] = useState<{ email: string; name: string | null; count: number }[]>([]);
  const advancedActive = advancedCount({ sender: sender.trim(), from: dateFrom, to: dateTo, dateBy, source });
  const clearAdvanced = () => { setSender(''); setDateFrom(''); setDateTo(''); setDateBy('last'); setSource('any'); };
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [gmail, setGmail] = useState<{ connected: boolean; pushConfigured: boolean; email?: string } | null>(null);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);

  // Bulk selection state
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [bulkTag, setBulkTag] = useState('');
  const tagInputRef = useRef<HTMLInputElement>(null);

  // Only the latest request may update the list (a slow older search can't overwrite a newer one).
  const loadSeq = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(async (p = page) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const params = new URLSearchParams({ filter, scope, page: String(p), pageSize: String(PAGE_SIZE) });
    if (q.trim()) params.set('q', q.trim());
    if (assigneeId) params.set('assigneeId', assigneeId);
    if (tag.trim()) params.set('tag', tag.trim());
    if (scope === 'team' && ownerId) params.set('ownerId', ownerId);
    if (sender.trim()) params.set('sender', sender.trim());
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    if (dateFrom || dateTo) params.set('dateBy', dateBy);
    if (source !== 'any') params.set('source', source);
    try {
      const res = await fetch(`/api/inbox?${params}`);
      const json = await res.json().catch(() => ({}));
      if (seq !== loadSeq.current) return;
      if (!res.ok) throw new Error(json.error ?? `The inbox could not be loaded (${res.status}).`);
      setLoadError(null);
      setRows(json.conversations ?? []);
      setCounts(json.counts ?? {});
      setTotal(json.total ?? 0);
      setHasShared(!!json.hasSharedInboxes);
      setCanSeeTeam(!!json.canSeeTeam);
      setOwners(json.owners ?? []);
      setReplySync(json.replySync ?? null);
      setSelected(new Set()); // clear selection on reload
    } catch (err) {
      if (seq === loadSeq.current) setLoadError(err instanceof Error && err.message !== 'Failed to fetch' ? err.message : 'The inbox could not be loaded. Check your connection and try again.');
    } finally {
      if (seq === loadSeq.current) { setLoading(false); setLoadedOnce(true); }
    }
  }, [filter, scope, q, page, assigneeId, tag, ownerId, sender, dateFrom, dateTo, dateBy, source]);

  // Links into the inbox (e.g. "Replied" on a Recruiter Bulk Send) can preset ?filter= and ?q=, and the advanced filters.
  useEffect(() => {
    const url = new URLSearchParams(window.location.search);
    const f = url.get('filter');
    if (f && ['unread', 'mine', 'open', 'waiting', 'resolved', 'all'].includes(f)) setFilter(f);
    const query = url.get('q');
    if (query) setQ(query);
    const s = url.get('sender');
    const from = cleanDay(url.get('from'));
    const to = cleanDay(url.get('to'));
    const src = url.get('source');
    if (s) setSender(s.slice(0, 120));
    if (from) setDateFrom(from);
    if (to) setDateTo(to);
    if (url.get('dateBy') === 'first') setDateBy('first');
    if (src === 'recruiter' || src === 'other') setSource(src);
    if (s || from || to || src === 'recruiter' || src === 'other') setShowFilters(true);
  }, []);

  // Sender suggestions for the filter box: who the conversations in view are with, most first (one small request per pause in typing).
  useEffect(() => {
    if (!showFilters) return;
    const t = setTimeout(() => {
      const p = new URLSearchParams({ scope });
      if (sender.trim()) p.set('q', sender.trim());
      if (scope === 'team' && ownerId) p.set('ownerId', ownerId);
      fetch(`/api/inbox/senders?${p}`).then((r) => r.json()).then((j) => setSenderHints(j.senders ?? [])).catch(() => undefined);
    }, 200);
    return () => clearTimeout(t);
  }, [showFilters, sender, scope, ownerId]);

  useEffect(() => {
    fetch('/api/members')
      .then((r) => r.json())
      .then((j) => setMembers(j.members ?? []))
      .catch(() => undefined);
  }, []);

  // The page the filter effect already loaded: a filter change resets to page 1 and loads it, so
  // the page effect must not load page 1 again (one /api/inbox call per change, not two).
  const loadedPage = useRef<number | null>(null);
  useEffect(() => {
    setPage(1);
    loadedPage.current = 1;
    const t = setTimeout(() => load(1), q || sender ? 250 : 0);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, scope, q, assigneeId, tag, ownerId, sender, dateFrom, dateTo, dateBy, source]);

  useEffect(() => {
    if (loadedPage.current === page) return;
    loadedPage.current = page;
    load(page);
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  useAutoSync(() => load(page));

  useEffect(() => {
    fetch('/api/gmail/sync')
      .then((r) => r.json())
      .then((j) =>
        setGmail({
          connected: j.account?.status === 'CONNECTED',
          pushConfigured: !!j.pushConfigured,
          email: j.account?.emailAddress,
        })
      )
      .catch(() => setGmail({ connected: false, pushConfigured: false }));
  }, []);

  async function syncNow() {
    setSyncing(true);
    try {
      const res = await fetch('/api/gmail/sync', { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error ?? 'Sync failed'); return; }
      toast.success(json.note ?? 'Synced');
      load(page);
    } catch {
      toast.error('Sync failed: check your connection and try again.');
    } finally {
      setSyncing(false);
    }
  }

  // ── Bulk selection ──────────────────────────────────────────────────────
  const allIds = rows.map((r) => r.id);
  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));
  const someSelected = selected.size > 0;

  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(allIds));
  }

  async function bulkAction(action: string, extra?: Record<string, string | null>) {
    if (!selected.size) return;
    setBulkBusy(true);
    const res = await fetch('/api/inbox/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...selected], action, ...extra }),
    }).catch(() => null);
    setBulkBusy(false);
    const json = await res?.json().catch(() => ({}));
    if (!res?.ok) { toast.error(json?.error ?? 'Action failed: check your connection and try again.'); return; }
    toast.success(`${json.updated} conversation${json.updated !== 1 ? 's' : ''} updated.`);
    setBulkAssignee('');
    setBulkTag('');
    load(page);
  }

  /** One conversation's quick action from the row (resolve / reopen / read / unread). */
  async function quickAction(id: string, action: string) {
    const res = await fetch('/api/inbox/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [id], action }) }).catch(() => null);
    if (!res?.ok) { const j = await res?.json().catch(() => ({})); toast.error(j?.error ?? 'That did not work: check your connection and try again.'); return; }
    load(page);
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="flex h-full min-h-[calc(100dvh-3.5rem)] lg:min-h-0">
      {/* LEFT: filters */}
      <aside className="w-56 shrink-0 border-r bg-card p-3">
        <div className="mb-3 flex items-center justify-between">
          <h1 className="text-sm font-semibold">Inbox</h1>
          <button
            onClick={syncNow}
            disabled={syncing || gmail?.connected === false}
            title={gmail?.connected === false ? 'Connect Gmail in Settings first' : 'Pull new replies from Gmail'}
            className="rounded border px-2 py-1 text-xs hover:bg-elevated disabled:opacity-50"
          >
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>

        {(hasShared || canSeeTeam || scope !== 'mine') && (
          <div className="mb-3 grid gap-1 rounded-md bg-muted p-0.5 text-xs" style={{ gridTemplateColumns: `repeat(${1 + (hasShared || scope === 'shared' ? 1 : 0) + (canSeeTeam ? 1 : 0)}, minmax(0, 1fr))` }} role="tablist" aria-label="Which inboxes">
            {([['mine', 'My inbox'], ...(hasShared || scope === 'shared' ? [['shared', 'Shared']] : []), ...(canSeeTeam ? [['team', 'Team replies']] : [])] as [string, string][]).map(([s, label]) => (
              <button
                key={s}
                role="tab"
                aria-selected={scope === s}
                data-scope={s}
                onClick={() => { setScope(s as 'mine' | 'shared' | 'team'); if (s !== 'team') setOwnerId(''); }}
                title={s === 'team' ? 'Every reply that landed in any mailbox of your organisation' : undefined}
                className={`rounded px-2 py-1 ${scope === s ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {scope === 'team' && owners.length > 0 && (
          <div className="mb-3">
            <div className="mb-1 text-[11px] font-semibold uppercase text-muted-foreground">Mailbox of</div>
            <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} aria-label="Mailbox owner" className="w-full rounded border bg-background px-2 py-1 text-xs">
              <option value="">Everyone ({owners.reduce((s, o) => s + o.count, 0).toLocaleString()})</option>
              {owners.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.count.toLocaleString()})</option>)}
            </select>
          </div>
        )}

        {scope === 'team' && replySync && (replySync.lagging.length > 0 || replySync.unreadable.length > 0 || (replySync.scanBehind?.length ?? 0) > 0) && (
          <div role="status" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] leading-snug text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
            <div className="font-semibold">Some replies may be missing</div>
            {replySync.unreadable.length > 0 && (
              <p className="mt-1" title={replySync.unreadable.map((m) => `${m.email} (${m.status.toLowerCase()})`).join('; ')}>
                {replySync.unreadable.length} mailbox{replySync.unreadable.length === 1 ? ' is' : 'es are'} disconnected, so replies sent to {replySync.unreadable.length === 1 ? 'it' : 'them'} cannot be read until {replySync.unreadable.length === 1 ? 'its owner reconnects' : 'their owners reconnect'} Gmail: {replySync.unreadable.slice(0, 3).map((m) => m.email).join(', ')}{replySync.unreadable.length > 3 ? ` and ${replySync.unreadable.length - 3} more` : ''}.
              </p>
            )}
            {replySync.lagging.length > 0 && (
              <p className="mt-1" title={replySync.lagging.map((m) => `${m.email} (${m.minutes === null ? 'never synced' : `${Math.round(m.minutes / 60)} h ago`})`).join('; ')}>
                {replySync.lagging.length} mailbox{replySync.lagging.length === 1 ? ' has' : 'es have'} not been read for over 3 hours; the next sync catches {replySync.lagging.length === 1 ? 'it' : 'them'} up.
              </p>
            )}
            {(replySync.scanBehind?.length ?? 0) > 0 && (
              <p className="mt-1" title={replySync.scanBehind!.map((m) => `${m.email} (${m.minutes === null ? 'never finished' : `${Math.round(m.minutes / 60)} h ago`})`).join('; ')}>
                {replySync.scanBehind!.length} mailbox{replySync.scanBehind!.length === 1 ? ' is' : 'es are'} still catching up on older replies. New replies keep arriving; an older one that was missed shows up once this finishes.
              </p>
            )}
          </div>
        )}

        <nav className="space-y-0.5">
          {FILTERS.map((f) => {
            const n = f.countKey ? counts[f.countKey] : undefined;
            return (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm ${
                  filter === f.key ? 'bg-primary text-primary-foreground' : 'hover:bg-elevated'
                }`}
              >
                <span>{f.label}</span>
                {n !== undefined && n > 0 && (
                  <span className={`rounded-full px-1.5 text-[11px] ${filter === f.key ? 'bg-card/20' : 'bg-muted'}`}>{n}</span>
                )}
              </button>
            );
          })}
        </nav>

        {members.length > 0 && (
          <div className="mt-4">
            <div className="mb-1 text-[11px] font-semibold uppercase text-muted-foreground">Assignee</div>
            <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} aria-label="Assignee" className="w-full rounded border bg-background px-2 py-1 text-xs">
              <option value="">All</option>
              <option value="none">Unassigned</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
        )}

        <div className="mt-3">
          <div className="mb-1 text-[11px] font-semibold uppercase text-muted-foreground">Tag</div>
          <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Filter by tag…"
            className="w-full rounded border bg-background px-2 py-1 text-xs" />
        </div>

        {(assigneeId || tag) && (
          <button onClick={() => { setAssigneeId(''); setTag(''); }}
            className="mt-2 w-full rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-elevated">
            Clear filters
          </button>
        )}

        {gmail && (
          <div className="mt-4 rounded-md border bg-muted/40 p-2 text-[11px] text-muted-foreground">
            {gmail.connected ? (
              <>
                <div className="truncate">Syncing {gmail.email}</div>
                <div className="mt-0.5">{gmail.pushConfigured ? 'Live push enabled' : 'Manual sync only.'}</div>
              </>
            ) : (
              <div>No Gmail connected. <Link href="/settings" className="underline">Connect</Link></div>
            )}
          </div>
        )}
        <div className="mt-4 rounded-md border bg-muted/40 p-2 text-[11px] text-muted-foreground">
          <p className="font-medium text-foreground">What shows here</p>
          <p className="mt-0.5">Replies to your campaigns, Quick Sends and recruiter sends, mail to your connected Gmail, and inboxes teammates share with you.</p>
        </div>
      </aside>

      {/* CENTER: list */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b bg-card px-4 py-2">
          <input value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, email, subject, message text, or thread id…"
            className="min-w-0 flex-1 btn-secondary" />
          <button type="button" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} aria-controls="inbox-advanced" data-testid="inbox-filters-button"
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-elevated ${advancedActive || showFilters ? 'border-primary text-primary' : ''}`}>
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            Filters
            {advancedActive > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground" aria-label={`${advancedActive} filter${advancedActive === 1 ? '' : 's'} on`}>{advancedActive}</span>}
          </button>
          {total > 0 && !loading && (
            <span className="shrink-0 text-xs text-muted-foreground">{total} conversation{total !== 1 ? 's' : ''}</span>
          )}
        </div>

        {/* Advanced filters: sender, date range, source */}
        {showFilters && (
          <div id="inbox-advanced" data-testid="inbox-advanced" className="border-b bg-card px-4 py-3">
            <div className="grid gap-4 md:grid-cols-3">
              <label className="block text-xs">
                <span className="mb-1 block text-[11px] font-semibold uppercase text-muted-foreground">Sender</span>
                <input value={sender} onChange={(e) => setSender(e.target.value)} list="inbox-senders" autoComplete="off" maxLength={120} aria-label="Sender"
                  placeholder="Pick, or type a name, email or company.com" className="w-full rounded border bg-background px-2 py-1.5 text-xs" />
                <datalist id="inbox-senders">
                  {senderHints.map((h) => <option key={h.email} value={h.email}>{`${h.name ? `${h.name} · ` : ''}${h.count} conversation${h.count === 1 ? '' : 's'}`}</option>)}
                </datalist>
                <span className="mt-1 block text-[11px] text-faint">Part of an address or name is enough; a company address ending lists everyone there.</span>
              </label>
              <div className="text-xs">
                <span className="mb-1 block text-[11px] font-semibold uppercase text-muted-foreground">Date</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input type="date" value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(cleanDay(e.target.value))} aria-label="From date" className="rounded border bg-background px-2 py-1 text-xs" />
                  <span className="text-muted-foreground">to</span>
                  <input type="date" value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(cleanDay(e.target.value))} aria-label="To date" className="rounded border bg-background px-2 py-1 text-xs" />
                  <select value={dateBy} onChange={(e) => setDateBy(e.target.value === 'first' ? 'first' : 'last')} aria-label="Which date" className="rounded border bg-background px-1.5 py-1 text-xs">
                    <option value="last">Last message</option>
                    <option value="first">First message</option>
                  </select>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {DATE_PRESETS.map((p) => (
                    <button key={p.label} type="button" onClick={() => { setDateFrom(p.from()); setDateTo(p.to()); }}
                      className={`rounded-full border px-2 py-0.5 text-[11px] hover:bg-elevated ${dateFrom === p.from() && dateTo === p.to() ? 'border-primary text-primary' : ''}`}>{p.label}</button>
                  ))}
                </div>
                <span className="mt-1 block text-[11px] text-faint">India days, both ends included.</span>
              </div>
              <label className="block text-xs">
                <span className="mb-1 block text-[11px] font-semibold uppercase text-muted-foreground">Came from</span>
                <select value={source} onChange={(e) => setSource(e.target.value === 'recruiter' || e.target.value === 'other' ? e.target.value : 'any')} aria-label="Came from" className="w-full rounded border bg-background px-2 py-1.5 text-xs">
                  {(Object.keys(SOURCE_LABEL) as InboxAdvanced['source'][]).map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
                </select>
              </label>
            </div>
            {advancedActive > 0 && (
              <button type="button" onClick={clearAdvanced} className="mt-3 text-xs text-muted-foreground underline hover:text-foreground">Clear these filters</button>
            )}
          </div>
        )}

        {/* What is filtered, visible even with the panel closed */}
        {advancedActive > 0 && !showFilters && (
          <div className="flex flex-wrap items-center gap-1.5 border-b bg-card px-4 py-1.5 text-xs" data-testid="inbox-filter-chips">
            {sender.trim() && <Chip onClear={() => setSender('')}>Sender: {sender.trim()}</Chip>}
            {(dateFrom || dateTo) && (
              <Chip onClear={() => { setDateFrom(''); setDateTo(''); }}>
                {dateBy === 'first' ? 'Started' : 'Last message'}: {dateFrom ? showDay(dateFrom) : 'any time'}{dateFrom && dateFrom === dateTo ? '' : ` – ${dateTo ? showDay(dateTo) : 'today'}`}
              </Chip>
            )}
            {source !== 'any' && <Chip onClear={() => setSource('any')}>{SOURCE_LABEL[source]}</Chip>}
            <button type="button" onClick={clearAdvanced} className="text-muted-foreground underline hover:text-foreground">Clear all</button>
          </div>
        )}

        {/* Bulk actions toolbar */}
        {someSelected && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-elevated/60 px-4 py-2">
            <span className="text-xs font-medium">{selected.size} selected</span>
            <button onClick={() => bulkAction('resolve')} disabled={bulkBusy}
              className="rounded border px-2 py-1 text-xs hover:bg-card">✓ Resolve</button>
            <button onClick={() => bulkAction('reopen')} disabled={bulkBusy}
              className="rounded border px-2 py-1 text-xs hover:bg-card">↩ Reopen</button>
            <button onClick={() => bulkAction('mark_read')} disabled={bulkBusy}
              className="rounded border px-2 py-1 text-xs hover:bg-card">Mark read</button>
            <button onClick={() => bulkAction('mark_unread')} disabled={bulkBusy}
              className="rounded border px-2 py-1 text-xs hover:bg-card">Mark unread</button>
            {members.length > 0 && (
              <div className="flex items-center gap-1">
                <select value={bulkAssignee} onChange={(e) => setBulkAssignee(e.target.value)} aria-label="Assign the selected conversations to"
                  className="rounded border bg-background px-1.5 py-1 text-xs">
                  <option value="">Assign to…</option>
                  <option value="__none">Unassign</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                {bulkAssignee && (
                  <button onClick={() => bulkAction('assign', { assigneeId: bulkAssignee === '__none' ? null : bulkAssignee })}
                    disabled={bulkBusy} className="rounded border px-2 py-1 text-xs hover:bg-card">Apply</button>
                )}
              </div>
            )}
            <div className="flex items-center gap-1">
              <input ref={tagInputRef} value={bulkTag} onChange={(e) => setBulkTag(e.target.value)}
                placeholder="Add tag…" className="w-20 rounded border bg-background px-1.5 py-1 text-xs" />
              {bulkTag && (
                <button onClick={() => bulkAction('tag', { tagName: bulkTag })} disabled={bulkBusy}
                  className="rounded border px-2 py-1 text-xs hover:bg-card">Tag</button>
              )}
            </div>
            <button onClick={() => setSelected(new Set())}
              className="ml-auto text-xs text-muted-foreground hover:text-foreground">✕ Clear</button>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto">
            {loadError ? (
              <div className="m-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{loadError} <button type="button" onClick={() => load(page)} className="ml-2 underline">Try again</button></div>
            ) : loading && rows.length === 0 ? (
              loadedOnce ? <div className="p-6 text-sm text-muted-foreground">Loading…</div> : <LoadingScreen context={[contextLine('Looking for “{}”…', q.trim()), contextLine('Narrowing it down to {}…', filter)].filter(Boolean)} />
            ) : rows.length === 0 ? (
              <div className="p-12 text-center text-sm text-muted-foreground">
                {advancedActive > 0 || q.trim() || tag.trim() || assigneeId ? (
                  <>
                    No conversations match these filters.{' '}
                    <button type="button" onClick={() => { clearAdvanced(); setQ(''); setTag(''); setAssigneeId(''); }} className="underline">Clear them</button>
                  </>
                ) : filter === 'unread' ? "You're all caught up." : 'No conversations yet.'}
              </div>
            ) : (
              <ul>
                {/* Select-all row */}
                <li className="flex items-center gap-2 border-b bg-muted/30 px-4 py-1.5">
                  <input type="checkbox" checked={allSelected} onChange={toggleAll}
                    className="h-3.5 w-3.5 rounded accent-primary" aria-label="Select all" />
                  <span className="text-[11px] text-muted-foreground">
                    {allSelected ? 'Deselect all' : `Select all ${rows.length} on this page`}
                  </span>
                </li>

                {rows.map((c) => {
                  const isColdInbound = c.firstMessageDirection === 'INBOUND';
                  const isChecked = selected.has(c.id);
                  const sender = c.contact?.name || c.recipientEmail;
                  const last = c.lastMessage;
                  return (
                    <li key={c.id} data-conversation={c.id} className={`group border-b ${isChecked ? 'bg-primary/10' : c.unread ? 'bg-card' : 'bg-muted/30'}`}>
                      <div className="flex items-center">
                        <div className="flex shrink-0 items-center px-3 py-2" onClick={(e) => { e.preventDefault(); toggleRow(c.id); }}>
                          <input type="checkbox" checked={isChecked} onChange={() => toggleRow(c.id)} aria-label={`Select ${sender}`}
                            className="h-3.5 w-3.5 rounded accent-primary" onClick={(e) => e.stopPropagation()} />
                        </div>
                        <Link href={`/inbox/${c.id}`} className="flex min-w-0 flex-1 items-center gap-3 py-2 pr-3 hover:shadow-[inset_0_0_0_9999px_hsl(var(--muted)/0.4)]">
                          <Avatar email={c.recipientEmail} name={c.contact?.name} size={28} />
                          <span className={`w-44 shrink-0 truncate text-sm ${c.unread ? 'font-semibold' : ''}`}>
                            {c.lastMessage?.direction === 'OUTBOUND' ? <span className="text-muted-foreground">To: </span> : null}{sender}
                            {c.messageCount > 1 && <span className="ml-1 text-xs font-normal text-muted-foreground">({c.messageCount})</span>}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm">
                            {c.unread && <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-primary align-middle" aria-label="Unread" />}
                            <span className={c.unread ? 'font-semibold' : ''}>{c.subject}</span>
                            <span className="font-normal text-muted-foreground"> – {last?.direction === 'OUTBOUND' ? 'You: ' : ''}{last?.snippet ?? ''}</span>
                          </span>
                          <span className="hidden shrink-0 items-center gap-1 md:flex">
                            {last?.classification && last.classification !== 'HUMAN_REPLY' && (
                              <span className="rounded bg-warning/15 px-1.5 text-[10px] text-warning">{last.classification.replace(/_/g, ' ').toLowerCase()}</span>
                            )}
                            {c.mailbox && (
                              <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground" title={c.mailbox.emailAddress}>{c.mailbox.displayName ?? c.mailbox.emailAddress}</span>
                            )}
                            {c.assignee && <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground" title="Assigned to">{c.assignee.name}</span>}
                            {isColdInbound && <span className="rounded border border-warning/40 bg-warning/10 px-1.5 text-[10px] text-warning">direct</span>}
                            {c.slaBreached && <span className="rounded border border-destructive/40 bg-destructive/10 px-1.5 text-[10px] font-medium text-destructive" title={`SLA breached — ${c.slaMinutesOverdue}m overdue`}>SLA</span>}
                            {c.aiDraft && <span className="rounded bg-primary/10 px-1.5 text-[10px] font-medium text-primary">AI draft</span>}
                            {c.status !== 'OPEN' && c.status !== 'IN_PROGRESS' && <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground">{c.status.replace(/_/g, ' ').toLowerCase()}</span>}
                            {c.tags.map((t) => (
                              <span key={t.name} className="rounded px-1.5 text-[10px]" style={{ background: t.color ? `${t.color}22` : undefined, color: t.color ?? undefined }}>{t.name}</span>
                            ))}
                          </span>
                        </Link>
                        {/* Date; on hover the same spot shows Gmail-style row actions */}
                        <div className="relative h-8 w-[4.75rem] shrink-0 pr-3">
                          <span className={`absolute inset-y-0 right-3 flex items-center text-xs group-hover:hidden ${c.unread ? 'font-semibold' : 'text-muted-foreground'}`}>{timeAgo(c.lastMessageAt)}</span>
                          <div className="absolute inset-y-0 right-1 hidden items-center group-hover:flex">
                            <button type="button" title={c.status === 'RESOLVED' ? 'Reopen' : 'Mark resolved'} aria-label={c.status === 'RESOLVED' ? 'Reopen' : 'Mark resolved'} data-quick-resolve
                              onClick={() => void quickAction(c.id, c.status === 'RESOLVED' ? 'reopen' : 'resolve')} className="rounded-full p-1.5 hover:bg-muted"><CheckCheck className="h-4 w-4" /></button>
                            <button type="button" title={c.unread ? 'Mark read' : 'Mark unread'} aria-label={c.unread ? 'Mark read' : 'Mark unread'}
                              onClick={() => void quickAction(c.id, c.unread ? 'mark_read' : 'mark_unread')} className="rounded-full p-1.5 hover:bg-muted"><MailOpen className="h-4 w-4" /></button>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t bg-card px-4 py-2 text-xs text-muted-foreground">
              <span>Page {page} of {totalPages}</span>
              <div className="flex gap-2">
                <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}
                  className="rounded border px-3 py-1 hover:bg-elevated disabled:opacity-40">← Prev</button>
                <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}
                  className="rounded border px-3 py-1 hover:bg-elevated disabled:opacity-40">Next →</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
