'use client';

import { useCallback, useEffect, useState } from 'react';
import { DateInput } from '@/components/ui/DateInput';
import Link from '@/components/ui/AppLink';
import { Avatar } from '@/components/ui/Avatar';
import { toast } from 'sonner';
import { EditSigningRequestModal } from '@/components/documents/EditSigningRequestModal';
import { LoadGate } from '@/components/loading/LoadingScreen';

const PAGE_SIZE = 20;

type SigningStatus = 'DRAFT' | 'SENT' | 'VIEWED' | 'SIGNED' | 'EXPIRED' | 'VOIDED';
type DocumentStatus = SigningStatus | 'IN_PROGRESS';

interface DocumentSigner {
  id: string;
  recipientName: string;
  recipientEmail: string;
  signerRole: string | null;
  signerOrder: number;
  status: SigningStatus;
  signedAt: string | null;
}

/** One document: a single request, or a multi-signer group led by its first signer. */
interface SigningRequest {
  id: string;
  title: string;
  recipientName: string;
  recipientEmail: string;
  status: SigningStatus;
  documentStatus: DocumentStatus;
  sentAt: string | null;
  signedAt: string | null;
  createdAt: string;
  sentBy: { name: string; email: string } | null;
  signers: DocumentSigner[] | null;
  totalSigners?: number;
  signedCount?: number;
}

const SIGNER_STATUS_LABEL: Record<SigningStatus, string> = {
  DRAFT: 'Waiting for turn',
  SENT: 'Sent',
  VIEWED: 'Viewed',
  SIGNED: 'Signed',
  EXPIRED: 'Expired',
  VOIDED: 'Voided',
};

interface ESignDetail {
  id: string;
  title: string;
  token: string;
  signedPdfData: string | null;
}

const STATUS_BADGE: Record<DocumentStatus, string> = {
  SIGNED: 'badge-success',
  SENT: 'badge-info',
  VIEWED: 'badge-warning',
  EXPIRED: 'badge',
  VOIDED: 'badge-destructive',
  DRAFT: 'badge',
  IN_PROGRESS: 'badge-warning',
};

const SIGNER_DOT: Record<SigningStatus, string> = {
  SIGNED: 'bg-emerald-500',
  VIEWED: 'bg-amber-400',
  SENT: 'bg-primary',
  DRAFT: 'bg-gray-300',
  EXPIRED: 'bg-gray-400',
  VOIDED: 'bg-red-400',
};

function DocumentActions({
  doc,
  onView,
  onEdit,
  onRestart,
  onVoid,
  onResend,
  busy = false,
}: {
  doc: SigningRequest;
  onView: (format: 'html' | 'pdf') => void;
  onEdit: () => void;
  onRestart: () => void;
  onVoid: () => void;
  onResend: () => void;
  /** An action on this row is running: its emailing buttons are off until it finishes. */
  busy?: boolean;
}) {
  const status = doc.documentStatus;
  const multi = !!doc.signers;
  const open = status === 'IN_PROGRESS' || status === 'DRAFT' || status === 'SENT' || status === 'VIEWED';
  const someoneWaiting = multi
    ? doc.signers!.some((s) => s.status === 'SENT' || s.status === 'VIEWED')
    : status === 'SENT' || status === 'VIEWED';
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      {status === 'SIGNED' && (
        <>
          {/* A finished multi-signer document is the combined PDF with every signature. */}
          {!multi && (
            <button onClick={() => onView('html')} className="text-primary hover:underline">
              View Document
            </button>
          )}
          <button onClick={() => onView('pdf')} className="text-primary hover:underline">
            {multi ? 'View PDF' : 'PDF'}
          </button>
        </>
      )}
      {open ? (
        <button onClick={onEdit} className="text-primary hover:underline">
          Preview / Edit
        </button>
      ) : (
        status !== 'SIGNED' && (
          <button onClick={onEdit} className="text-muted-foreground hover:text-foreground">
            Preview
          </button>
        )
      )}
      {!multi && (status === 'SIGNED' || status === 'VOIDED' || status === 'EXPIRED') && (
        <button onClick={onRestart} disabled={busy} className="text-muted-foreground hover:text-foreground disabled:opacity-50">
          Re-request
        </button>
      )}
      {open && (
        <button onClick={onVoid} disabled={busy} className="text-muted-foreground hover:text-primary disabled:opacity-50">
          Void
        </button>
      )}
      {open && someoneWaiting && (
        <button onClick={onResend} disabled={busy} className="text-muted-foreground hover:text-foreground disabled:opacity-50" title="Remind whoever needs to sign next">
          {busy ? 'Sending…' : 'Resend'}
        </button>
      )}
    </div>
  );
}

export default function ESignDocumentsPage() {
  const [requests, setRequests] = useState<SigningRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [page, setPage] = useState(1);

  // Filters
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(
    async (pg: number) => {
      setLoading(true);
      const p = new URLSearchParams({ page: String(pg) });
      if (search) p.set('search', search);
      if (status) p.set('status', status);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      const res = await fetch(`/api/e-sign?${p}`);
      setLoading(false);
      setLoadedOnce(true);
      if (!res.ok) return;
      const json = (await res.json()) as { requests: SigningRequest[]; total: number; page: number };
      setRequests(json.requests ?? []);
      setTotal(json.total ?? 0);
    },
    [search, status, from, to],
  );

  useEffect(() => {
    load(page);
  }, [load, page]);

  function reset() {
    setSearch('');
    setStatus('');
    setFrom('');
    setTo('');
    setPage(1);
    setSelectedIds([]);
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleSelectAll() {
    setSelectedIds((prev) => (prev.length === requests.length ? [] : requests.map((r) => r.id)));
  }

  // One row action at a time per row, and the bulk bar locked while it runs: every click on
  // Resend emails the signers, so a double-click must not send twice.
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  async function rowAction(id: string, run: () => Promise<void>) {
    if (busyId) return;
    setBusyId(id);
    try {
      await run();
    } finally {
      setBusyId(null);
    }
  }

  /** Runs one action on every selected request and reports how many really worked. */
  async function bulkAction(action: 'void' | 'resend') {
    if (bulkBusy) return;
    const n = selectedIds.length;
    const verb = action === 'void' ? 'Void' : 'Resend';
    if (!confirm(`${verb} ${n} selected request${n > 1 ? 's' : ''}?`)) return;
    setBulkBusy(true);
    const results = await Promise.all(
      selectedIds.map((id) =>
        fetch(`/api/e-sign/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        })
          .then(async (res) => (res.ok ? null : ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`))
          .catch(() => 'network error'),
      ),
    );
    const failed = results.filter((r) => r !== null);
    const done = n - failed.length;
    const past = action === 'void' ? 'Voided' : 'Resent';
    if (failed.length === 0) toast.success(`${past} ${done} request${done !== 1 ? 's' : ''}`);
    else toast.error(`${past} ${done} of ${n}; ${failed.length} failed (${failed[0]})`);
    setBulkBusy(false);
    setSelectedIds([]);
    load(page);
  }

  const bulkVoid = () => bulkAction('void');
  const bulkResend = () => bulkAction('resend');

  async function viewPdf(id: string, format: 'html' | 'pdf' = 'html') {
    // Open synchronously so pop-up blockers allow the tab, then point it at the document.
    const win = window.open('', '_blank');
    const res = await fetch(`/api/e-sign/${id}`);
    if (!res.ok) {
      win?.close();
      toast.error('Could not fetch document');
      return;
    }
    const json = (await res.json()) as { request: ESignDetail };
    const token = json.request?.token;
    if (!token) {
      win?.close();
      toast.error('Document not available');
      return;
    }
    const url = `/api/sign/${token}/download${format === 'pdf' ? '?format=pdf' : ''}`;
    if (win) win.location.href = url;
    else window.open(url, '_blank');
  }

  async function voidRequest(doc: SigningRequest) {
    const message = doc.signers
      ? `Void "${doc.title}" for all ${doc.signers.length} signers? Anyone who hasn't signed will no longer be able to.`
      : 'Void this signing request?';
    if (!confirm(message)) return;
    const res = await fetch(`/api/e-sign/${doc.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'void' }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      toast.error(json.error ?? 'Could not void the document');
      return;
    }
    toast.success('Document voided');
    load(page);
  }

  async function restartRequest(id: string) {
    if (!confirm('Create a fresh signing request for the same document and recipient?')) return;
    const res = await fetch(`/api/e-sign/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restart' }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      toast.error(json.error ?? 'Could not restart request');
      return;
    }
    toast.success('New signing request sent');
    load(page);
  }

  async function resendRequest(id: string) {
    const res = await fetch(`/api/e-sign/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'resend' }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; recipients?: string[] };
    if (!res.ok) {
      toast.error(json.error ?? 'Could not resend request');
      return;
    }
    toast.success(json.recipients?.length ? `Reminder sent to ${json.recipients.join(', ')}` : 'Reminder sent');
  }

  const totalPages = Math.ceil(total / PAGE_SIZE);
  const fmt = (d: string | null) =>
    d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

  return (
    <LoadGate loading={!loadedOnce}>
    <div className="p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Documents</h1>
          <p className="text-sm text-muted-foreground">E-signature requests sent to recipients.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {loading && <span className="text-xs text-muted-foreground">Loading…</span>}
          <Link href="/documents/templates" className="btn-secondary">
            Templates
          </Link>
          <Link href="/documents/bulk/new" className="btn-secondary">
            Bulk Send
          </Link>
          <Link href="/documents/new" className="btn-primary">
            New Request
          </Link>
        </div>
      </div>

      {/* Filter bar */}
      <div className="mb-5 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Search</label>
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Title or recipient…"
              className="!py-1 text-sm w-48"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Status</label>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="!py-1 text-sm min-w-[140px]"
            >
              <option value="">All</option>
              <option value="IN_PROGRESS">In progress (multi-signer)</option>
              <option value="SENT">Sent</option>
              <option value="VIEWED">Viewed</option>
              <option value="SIGNED">Signed</option>
              <option value="EXPIRED">Expired</option>
              <option value="VOIDED">Voided</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">From</label>
            <DateInput
                            value={from}
              max={to || undefined}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
              className="!py-1 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">To</label>
            <DateInput
                            value={to}
              min={from || undefined}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
              className="!py-1 text-sm"
            />
          </div>
          <button onClick={reset} className="btn-secondary !px-3 !py-1 text-xs">
            Reset
          </button>
        </div>
        <div className="mt-2 text-xs text-muted-foreground">
          {total.toLocaleString()} document{total !== 1 ? 's' : ''}
        </div>
      </div>

      {/* Bulk action toolbar */}
      {selectedIds.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-4 py-2">
          <span className="text-sm font-medium text-foreground">
            {selectedIds.length} selected
          </span>
          <button onClick={bulkVoid} disabled={bulkBusy} className="btn-secondary !px-3 !py-1 text-xs disabled:opacity-50">
            Void Selected
          </button>
          <button onClick={bulkResend} disabled={bulkBusy} className="btn-secondary !px-3 !py-1 text-xs disabled:opacity-50">
            {bulkBusy ? 'Working…' : 'Resend Selected'}
          </button>
          <button
            onClick={() => setSelectedIds([])}
            className="ml-auto text-xs text-muted-foreground hover:text-foreground"
          >
            Clear selection
          </button>
        </div>
      )}

      {/* Table */}
      {requests.length === 0 && !loading ? (
        <div className="mt-16 text-center text-sm text-muted-foreground">
          No documents yet. Send your first signing request.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto overflow-hidden rounded-lg border bg-card">
            <table className="w-full min-w-[800px] text-sm">
              <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="w-8 px-4 py-2">
                    <input
                      type="checkbox"
                      checked={selectedIds.length === requests.length && requests.length > 0}
                      onChange={toggleSelectAll}
                      className="h-4 w-4 accent-gray-900"
                      aria-label="Select all"
                    />
                  </th>
                  <th className="px-4 py-2">Title</th>
                  <th className="px-4 py-2">Recipient</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 whitespace-nowrap">Sent</th>
                  <th className="px-4 py-2 whitespace-nowrap">Signed</th>
                  <th className="px-4 py-2 whitespace-nowrap">Sent by</th>
                  <th className="px-4 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((req, i) => (
                  <tr key={req.id} className={`border-t border-border-subtle ${i % 2 === 1 ? 'bg-muted/30' : ''}`}>
                    <td className="w-8 px-4 py-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(req.id)}
                        onChange={() => toggleSelect(req.id)}
                        className="h-4 w-4 accent-gray-900"
                        aria-label="Select row"
                      />
                    </td>
                    <td className="px-4 py-2 font-medium align-top">
                      {req.title}
                      {req.signers && (
                        <div className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                          {req.signers.length} signers
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2 align-top">
                      {req.signers ? (
                        <ol className="space-y-1">
                          {req.signers.map((s) => (
                            <li key={s.id} className="flex items-start gap-1.5">
                              <span
                                className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${SIGNER_DOT[s.status]}`}
                                title={SIGNER_STATUS_LABEL[s.status]}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                  <Avatar email={s.recipientEmail} name={s.recipientName} size={18} />
                                  {s.signerOrder + 1}. {s.recipientName}
                                  <span className="font-normal text-muted-foreground">
                                    {' '}· {s.signerRole ?? `Signer ${s.signerOrder + 1}`} · {SIGNER_STATUS_LABEL[s.status]}
                                  </span>
                                </div>
                                <div className="truncate text-[11px] text-muted-foreground">{s.recipientEmail}</div>
                              </div>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <>
                          <div className="flex items-center gap-2">
                            <Avatar email={req.recipientEmail} name={req.recipientName} size={26} />
                            <div className="min-w-0">
                              <div className="text-xs font-medium">{req.recipientName}</div>
                              <div className="text-xs text-muted-foreground">{req.recipientEmail}</div>
                            </div>
                          </div>
                        </>
                      )}
                    </td>
                    <td className="px-4 py-2 align-top">
                      <span className={`badge ${STATUS_BADGE[req.documentStatus]}`}>
                        {req.documentStatus === 'IN_PROGRESS'
                          ? `IN PROGRESS ${req.signedCount ?? 0}/${req.totalSigners ?? req.signers?.length ?? 0}`
                          : req.documentStatus}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                      {fmt(req.sentAt)}
                    </td>
                    <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                      {fmt(req.signedAt)}
                    </td>
                    <td className="px-4 py-2 text-xs text-muted-foreground">
                      {req.sentBy ? (
                        <>
                          <div>{req.sentBy.name}</div>
                          <div className="text-faint">{req.sentBy.email.split('@')[0]}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-2 align-top">
                      <DocumentActions
                        doc={req}
                        onView={(format) => viewPdf(req.id, format)}
                        onEdit={() => setEditingId(req.id)}
                        onRestart={() => rowAction(req.id, () => restartRequest(req.id))}
                        onVoid={() => rowAction(req.id, () => voidRequest(req))}
                        onResend={() => rowAction(req.id, () => resendRequest(req.id))}
                        busy={busyId === req.id}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="btn-secondary !px-3 !py-1 text-xs disabled:opacity-40"
              >
                ← Prev
              </button>
              <span className="text-muted-foreground">
                Page {page} of {totalPages} · {total.toLocaleString()} total
              </span>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="btn-secondary !px-3 !py-1 text-xs disabled:opacity-40"
              >
                Next →
              </button>
            </div>
          )}
        </>
      )}

      {editingId && (
        <EditSigningRequestModal
          requestId={editingId}
          onClose={() => setEditingId(null)}
          onSaved={() => load(page)}
        />
      )}
    </div>
    </LoadGate>
  );
}
