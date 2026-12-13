'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { MailboxUsage } from '@/components/admin/MailboxUsage';
import { STATUS_STYLE } from '@/lib/recruiterSend/ui';
import { ListPager } from '@/components/ui/ListPager';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { DefinitionChanges } from '@/components/metrics/DefinitionChanges';
import { fmtDate, fmtDateTime } from '@/lib/format';

interface Row {
  id: string;
  name: string;
  mode: 'BCC' | 'INDIVIDUAL';
  status: string;
  subject: string;
  createdAt: string;
  startedAt: string | null;
  scheduledAt: string | null;
  note: string | null;
  recipients: number;
  sent: number;
  skipped: number;
  /** The Recruiter vocabulary (lib/metrics/recruiter.ts). */
  accepted: number;
  delivered: number;
  bounced: number;
  failed: number;
  waiting: number;
  replied: number;
  repliedFromOtherAddress: number;
  messagesSent: number;
  opens: number;
  openedRecruiters: number | null;
}


/** Mail → Recruiter Bulk Send (admins): past sends and a new one. */
export default function RecruiterSendList() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    fetch(`/api/recruiter-blasts?page=${page}&pageSize=${pageSize}`, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? 'Could not load recruiter sends.');
        setRows(j.blasts);
        setTotal(j.total ?? j.blasts?.length ?? 0);
      })
      .catch((e) => setError(String(e.message ?? e)));
  }, [page, pageSize]);

  async function create() {
    setBusy(true);
    const res = await fetch('/api/recruiter-blasts', { method: 'POST' }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    setBusy(false);
    if (res?.ok && j?.id) router.push(`/recruiter-send/${j.id}`);
    else toast.error(j?.error ?? 'Could not start a new send.');
  }

  async function copy(id: string) {
    const res = await fetch(`/api/recruiter-blasts/${id}/copy`, { method: 'POST' }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    if (res?.ok && j?.id) router.push(`/recruiter-send/${j.id}`);
    else toast.error(j?.error ?? 'Could not copy.');
  }

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Recruiter Bulk Send</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            One email to many recruiters — in BCC groups of up to 250, or as individual copies — from the mailboxes you choose. Replies come to your inbox; opens are tracked for individual copies;
            links are left as you write them.
          </p>
        </div>
        <button type="button" onClick={create} disabled={busy} className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy ? 'Starting…' : 'New bulk send'}
        </button>
      </div>

      <DefinitionChanges page="recruiter" />

      {error && <p className="text-sm text-red-600">{error}</p>}
      {!rows && !error && <LoadingScreen />}
      {rows && rows.length === 0 && <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">No recruiter sends yet.</p>}
      {rows && rows.length > 0 && (
        <>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Send</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium" title="Accepted: Gmail took the email. Delivered so far: accepted and not bounced.">Recruiters</th>
                <th className="px-3 py-2 font-medium" title="Recruiters who wrote back, found by Gmail thread (a reply from a colleague or an alias counts)">Replied</th>
                <th className="px-3 py-2 font-medium">Opens</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border-subtle align-top">
                  <td className="px-3 py-2">
                    <Link href={`/recruiter-send/${r.id}`} className="font-medium hover:underline">
                      {r.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {r.mode === 'BCC' ? 'BCC groups' : 'Individual copies'} · {r.subject || '(no subject yet)'} · {fmtDate(r.createdAt)}
                    </div>
                    {r.note && <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">{r.note}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_STYLE[r.status] ?? ''}`}>{r.status.toLowerCase()}</span>
                    {r.status === 'SCHEDULED' && r.scheduledAt && <div className="mt-1 text-xs text-muted-foreground">{fmtDateTime(r.scheduledAt)}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {r.accepted.toLocaleString()} accepted / {r.recipients.toLocaleString()}
                    <div className="text-xs text-muted-foreground">
                      {r.delivered.toLocaleString()} delivered so far{r.bounced > 0 && <> · {r.bounced.toLocaleString()} bounced</>}
                    </div>
                    {(r.skipped > 0 || r.failed > 0 || r.waiting > 0) && (
                      <div className="text-xs text-muted-foreground">
                        {[r.skipped > 0 ? `${r.skipped.toLocaleString()} skipped` : null, r.failed > 0 ? `${r.failed.toLocaleString()} failed` : null, r.waiting > 0 ? `${r.waiting.toLocaleString()} waiting` : null].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {r.replied.toLocaleString()}
                    {r.repliedFromOtherAddress > 0 && <div className="text-xs text-muted-foreground" title="The reply came from an address that was not emailed">{r.repliedFromOtherAddress.toLocaleString()} from another address</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {r.mode === 'INDIVIDUAL' ? `${r.openedRecruiters ?? 0} recruiters` : <span className="text-muted-foreground" title="Opens aren't tracked for BCC sends">—</span>}
                    <div className="text-xs text-muted-foreground">{r.messagesSent} email{r.messagesSent === 1 ? '' : 's'} sent</div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button type="button" onClick={() => copy(r.id)} className="rounded border px-2 py-1 text-xs hover:bg-elevated">
                      Copy
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
          <ListPager page={page} pageSize={pageSize} total={total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} noun="sends" sizes={[25, 50, 100]} />
        </>
      )}

      <section className="panel overflow-hidden p-0">
        <h2 className="px-4 pb-2 pt-4 font-heading text-sm font-semibold">Mailbox usage today</h2>
        <MailboxUsage />
      </section>
    </div>
  );
}
