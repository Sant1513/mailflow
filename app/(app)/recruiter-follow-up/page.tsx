'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from '@/components/ui/AppLink';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { STATUS_STYLE, audienceLabel, plainSendName, roundLabel } from '@/lib/recruiterSend/ui';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { TruncationNote } from '@/components/ui/TruncationNote';

interface Source {
  id: string; name: string; subject: string; mode: 'BCC' | 'INDIVIDUAL'; round: number; rootBlastId: string | null;
  completedAt: string | null; sent: number; replied: number; opened: number; followUps: number;
  /** Finished a few days ago, nobody followed up, recruiters have not replied (lib/recruiterSend/followUpDue.ts). */
  due?: boolean; daysSince?: number | null; notReplied?: number;
}
interface FollowUp {
  id: string; name: string; subject: string; mode: 'BCC' | 'INDIVIDUAL'; status: string; round: number; parentBlastId: string | null; parentName: string | null;
  followUpAudience: string | null; createdAt: string; scheduledAt: string | null; note: string | null; sent: number; replied: number; opened: number;
}

/** Words for a follow-up's state on the list (the status itself is shown as a badge). */
const ACTIVE_STATES: Record<string, string> = { SCHEDULED: 'Follow-up scheduled', SENDING: 'Follow-up sending', PAUSED: 'Follow-up paused' };

/** Mail → Recruiter Follow-up (admins): pick a finished send, write the next email, send it in the same thread. */
export default function RecruiterFollowUpList() {
  const router = useRouter();
  const [data, setData] = useState<{ sources: Source[]; followUps: FollowUp[]; totals?: { sources: number; followUps: number; cap: number } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    fetch('/api/recruiter-follow-ups', { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? 'Could not load follow-ups.');
        setData(j);
      })
      .catch((e) => setError(String(e.message ?? e)));
  }, []);

  async function create(parentId: string) {
    setBusy(parentId);
    const res = await fetch('/api/recruiter-follow-ups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parentId, audience: 'NOT_REPLIED' }) }).catch(() => null);
    const j = await res?.json().catch(() => ({}));
    setBusy(null);
    if (res?.ok && j?.id) router.push(`/recruiter-follow-up/${j.id}`);
    else toast.error(j?.error ?? 'Could not start the follow-up.');
  }

  const sources = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (data?.sources ?? []).filter((s) => !needle || `${s.name} ${s.subject}`.toLowerCase().includes(needle));
    // Sends that are due come first (the rest keep the order the server gave: newest finished first).
    return [...list.filter((s) => s.due), ...list.filter((s) => !s.due)];
  }, [data, q]);

  // For each send, its newest follow-up that is still open (a draft to continue, or one going out), so the button says what it will do
  // instead of "Follow up" on every row (a second click on a draft silently reopened it, one on a sending follow-up was refused).
  const openFollowUp = useMemo(() => {
    const byParent = new Map<string, FollowUp>();
    for (const f of data?.followUps ?? []) {
      if (!f.parentBlastId || !['DRAFT', 'SCHEDULED', 'SENDING', 'PAUSED'].includes(f.status)) continue;
      const cur = byParent.get(f.parentBlastId);
      if (!cur || cur.createdAt < f.createdAt) byParent.set(f.parentBlastId, f);
    }
    return byParent;
  }, [data]);

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-heading text-2xl font-bold tracking-tight">Recruiter Follow-up</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Remind the recruiters of a send that has finished. Pick the send, write a short reminder and choose who gets it, usually the recruiters who have not replied.
          It goes into the same Gmail conversation, from the same mailbox. You can follow up again after a follow-up.
        </p>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {!data && !error && <LoadingScreen />}

      {data && (
        <>
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-heading text-sm font-semibold">Pick a send to follow up</h2>
              <TruncationNote shown={Math.min(data.totals?.cap ?? 100, data.totals?.sources ?? 0)} total={data.totals?.sources} what="finished sends" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or subject" className="w-64 rounded border bg-background px-2 py-1 text-sm" aria-label="Search finished sends" />
            </div>
            {sources.length === 0 ? (
              <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">{data.sources.length ? 'No send matches your search.' : 'No finished send yet. A send appears here once it has completed and sent at least one email.'}</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Send</th>
                      <th className="px-3 py-2 font-medium">Finished</th>
                      <th className="px-3 py-2 font-medium">Sent</th>
                      <th className="px-3 py-2 font-medium">Replied</th>
                      <th className="px-3 py-2 font-medium">Opened</th>
                      <th className="px-3 py-2 font-medium" />
                    </tr>
                  </thead>
                  <tbody>
                    {sources.map((s) => (
                      <tr key={s.id} className="border-t border-border-subtle align-top">
                        <td className="px-3 py-2">
                          <Link href={s.round > 1 ? `/recruiter-follow-up/${s.id}` : `/recruiter-send/${s.id}`} className="font-medium hover:underline">{plainSendName(s.name)}</Link>
                          <span className={`ml-2 rounded px-1.5 py-0.5 text-xs ${s.round > 1 ? 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-100' : 'bg-muted text-muted-foreground'}`}>{roundLabel(s.round)}</span>
                          {s.followUps > 0 && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground" title="A follow-up to this send has been started or sent">Followed up{s.followUps > 1 ? ` ${s.followUps}×` : ''}</span>}
                          {s.due && (
                            <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100" title="This send finished a few days ago and nobody has followed it up. It is only a reminder: nothing is sent until you start and send a follow-up.">
                              Follow-up due · {(s.notReplied ?? 0).toLocaleString()} have not replied
                            </span>
                          )}
                          <div className="text-xs text-muted-foreground">Subject: {s.subject || '(no subject)'} · {s.mode === 'BCC' ? 'sent in BCC groups' : 'sent one by one'}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">{s.completedAt ? fmtDate(s.completedAt) : '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2">{s.sent.toLocaleString()}</td>
                        <td className="whitespace-nowrap px-3 py-2">{s.replied.toLocaleString()}</td>
                        <td className="whitespace-nowrap px-3 py-2">{s.mode === 'INDIVIDUAL' ? s.opened.toLocaleString() : <span className="text-muted-foreground" title="Opens aren't tracked for BCC sends">—</span>}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          {(() => {
                            const open = openFollowUp.get(s.id);
                            if (open && open.status !== 'DRAFT') {
                              return <Link href={`/recruiter-follow-up/${open.id}`} className="rounded border px-3 py-1.5 text-xs font-medium hover:bg-elevated" title="A follow-up to this send is already on its way">{ACTIVE_STATES[open.status] ?? 'See follow-up'}</Link>;
                            }
                            if (open) {
                              return <Link href={`/recruiter-follow-up/${open.id}`} className="rounded border border-primary px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated" title="You started a follow-up to this send and did not send it yet">Continue draft</Link>;
                            }
                            return (
                              <button type="button" onClick={() => create(s.id)} disabled={busy !== null} className="rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50">
                                {busy === s.id ? 'Starting…' : s.due ? 'Start follow-up' : 'Follow up'}
                              </button>
                            );
                          })()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h2 className="font-heading text-sm font-semibold">Follow-ups</h2>
            <TruncationNote shown={data.followUps.length} total={data.totals?.followUps} what="follow-ups" />
            {data.followUps.length === 0 ? (
              <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">No follow-ups yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Follow-up</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium">Sent</th>
                      <th className="px-3 py-2 font-medium">Replied</th>
                      <th className="px-3 py-2 font-medium">Opened</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.followUps.map((f) => (
                      <tr key={f.id} className="border-t border-border-subtle align-top">
                        <td className="px-3 py-2">
                          <Link href={`/recruiter-follow-up/${f.id}`} className="font-medium hover:underline">{plainSendName(f.name)}</Link>
                          <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-900 dark:bg-sky-950 dark:text-sky-100">{roundLabel(f.round)}</span>
                          <div className="text-xs text-muted-foreground">
                            Subject: {f.subject || '(none yet)'}{f.followUpAudience ? ` · to: ${audienceLabel(f.followUpAudience)}` : ''} · started {fmtDate(f.createdAt)}
                          </div>
                          {f.note && <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">{f.note}</div>}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_STYLE[f.status] ?? ''}`}>{f.status.toLowerCase()}</span>
                          {f.status === 'SCHEDULED' && f.scheduledAt && <div className="mt-1 text-xs text-muted-foreground">{fmtDateTime(f.scheduledAt)}</div>}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">{f.sent.toLocaleString()}</td>
                        <td className="whitespace-nowrap px-3 py-2">{f.replied.toLocaleString()}</td>
                        <td className="whitespace-nowrap px-3 py-2">{f.mode === 'INDIVIDUAL' ? f.opened.toLocaleString() : <span className="text-muted-foreground">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
