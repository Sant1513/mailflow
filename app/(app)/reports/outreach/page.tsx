'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { DateInput } from '@/components/ui/DateInput';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadGate } from '@/components/loading/LoadingScreen';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { DefinitionNote } from '@/components/analytics/DefinitionNote';
import { istYmd } from '@/lib/dates/istRange';

/**
 * Outreach report (dashboard audit 2.4; INS-06, INS-12, ADM-02). Campaigns, Quick Send and Recruiter Bulk Send side by side,
 * one definition per number (lib/outreach/definitions.ts), emails / people / failed from the send ledger, and every number
 * opens its rows (kind "outreach": channel → send / mailbox / person / domain / day → recipients → why they bounced).
 */

interface Funnel {
  sent: number;
  delivered: number;
  bounced: number;
  opened: number;
  replied: number;
  unsubscribed: number;
}
interface ChannelRow {
  channel: string;
  label: string;
  emails: number;
  people: number;
  failed: number;
  funnel: Funnel;
}
interface BreakdownRow extends Funnel {
  key: string | null;
  label: string;
  merged?: number;
}
interface Breakdown {
  dimension: string;
  rows: BreakdownRow[];
  other: BreakdownRow | null;
  groups: number;
  total: Funnel;
}
interface Report {
  from: string;
  to: string;
  scope: 'workspace' | 'organisation';
  canSeeOrganisation: boolean;
  channels: ChannelRow[];
  totals: { emails: number; people: number; failed: number; funnel: Funnel };
  inboxReplies: number;
  ledgerEmails: number;
  byMailbox: Breakdown;
  byUser: Breakdown;
}

const fmt = (n: number) => n.toLocaleString('en-IN');
const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(part / whole < 0.1 ? 1 : 0)}%` : '—');

const TH = 'px-3 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap';
const TD = 'px-3 py-2 text-right tabular-nums align-top';

function OutreachReportInner() {
  const search = useSearchParams();
  const initial = (() => {
    const to = search.get('to') ?? istYmd();
    const from = search.get('from') ?? istYmd(new Date(Date.now() - 30 * 86_400_000));
    return { from, to };
  })();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [org, setOrg] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);

  const load = useCallback(() => {
    setSettled(false);
    const q = new URLSearchParams({ from, to });
    if (org) q.set('scope', 'org');
    fetch(`/api/reports/outreach?${q}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
        return j as Report;
      })
      .then((j) => {
        setReport(j);
        setError(null);
      })
      .catch((e) => {
        setReport(null);
        setError(String(e.message ?? e));
      })
      .finally(() => setSettled(true));
  }, [from, to, org]);

  useEffect(load, [load]);

  const preset = (days: number) => {
    setFrom(istYmd(new Date(Date.now() - days * 86_400_000)));
    setTo(istYmd());
  };

  const spec = (title: string, params: Record<string, string> = {}): DrillSpec => ({ kind: 'outreach', title: `${title} · ${from} to ${to}`, params: { from, to, ...(org ? { scope: 'org' } : {}), ...params } });
  const canLedger = org && !!report?.canSeeOrganisation;
  const ledgerSpec = (title: string, type: string, only?: 'sent' | 'failed'): DrillSpec => ({ kind: 'ledger', title: `${title} · ${from} to ${to}`, params: { from, to, scope: 'org', type, ...(only ? { only } : {}) } });

  const count = (n: number, drill: DrillSpec | null) => (n > 0 && drill ? <Drill spec={drill}>{fmt(n)}</Drill> : fmt(n));

  const funnelCells = (f: Funnel, drillFor: (outcome: string) => DrillSpec | null) => (
    <>
      <td className={TD}>{count(f.sent, drillFor('sent'))}</td>
      <td className={TD}>
        {count(f.delivered, drillFor('delivered'))}
        <div className="text-xs text-muted-foreground">{pct(f.delivered, f.sent)}</div>
      </td>
      <td className={TD}>
        {count(f.bounced, drillFor('bounced'))}
        <div className="text-xs text-muted-foreground">{pct(f.bounced, f.sent)}</div>
      </td>
      <td className={TD}>
        {count(f.opened, drillFor('opened'))}
        <div className="text-xs text-muted-foreground">{pct(f.opened, f.delivered)}</div>
      </td>
      <td className={TD}>
        {count(f.replied, drillFor('replied'))}
        <div className="text-xs text-muted-foreground">{pct(f.replied, f.delivered)}</div>
      </td>
    </>
  );

  const breakdownTable = (title: string, hint: string, b: Breakdown, param: string, noun: string, plural: string) => {
    const shown = b.rows.length;
    return (
      <section className="mb-8" aria-label={title}>
        <h2 className="font-heading text-lg font-semibold">{title}</h2>
        <p className="mb-2 text-xs text-muted-foreground">{hint}</p>
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">{noun}</th>
                <th className={TH}>Sent</th>
                <th className={TH}>Delivered</th>
                <th className={TH}>Bounced</th>
                <th className={TH}>Opened</th>
                <th className={TH}>Replied</th>
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r) => (
                <tr key={r.key ?? r.label} className="border-b border-border-subtle last:border-0">
                  <td className="min-w-[10rem] max-w-[18rem] px-3 py-2 [overflow-wrap:anywhere]">{r.label}</td>
                  {funnelCells(r, (o) => (r.key ? spec(`${r.label} · ${o}`, { [param]: r.key, outcome: o }) : null))}
                </tr>
              ))}
              {b.other && (
                <tr className="border-b border-border-subtle last:border-0 text-muted-foreground">
                  <td className="px-3 py-2">{b.other.label}</td>
                  {funnelCells(b.other, () => null)}
                </tr>
              )}
              <tr className="bg-muted/40 font-medium">
                <td className="px-3 py-2">Total</td>
                {funnelCells(b.total, (o) => spec(`All ${plural} · ${o}`, { outcome: o }))}
              </tr>
            </tbody>
          </table>
        </div>
        {b.other && (
          <p className="mt-1 text-xs text-muted-foreground" data-testid={`note-${param}`}>
            Showing the {shown} biggest of {b.groups} {plural}; the other {b.groups - shown} are added together in “Other”, so the rows add up to the total.
          </p>
        )}
      </section>
    );
  };

  return (
    <LoadGate loading={!settled} context={[`Looking at ${from} to ${to}…`]}>
      <div className="p-4 sm:p-6">
        <PageHeader
          eyebrow="Reports"
          title="Outreach"
          description="Campaigns, Quick Send and Recruiter Bulk Send side by side, counted the same way. Click any number to see the people behind it, then narrow it by send, mailbox, person, domain or day."
          actions={
            <>
              {[7, 30, 90].map((d) => (
                <button key={d} onClick={() => preset(d)} className="btn-secondary !py-1.5 text-xs">
                  {d}d
                </button>
              ))}
              <DateInput value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="rounded-md border border-border bg-card px-2 py-1.5 text-xs text-foreground" />
              <span className="text-xs text-muted-foreground">to</span>
              <DateInput value={to} min={from} max={istYmd()} onChange={(e) => setTo(e.target.value)} className="rounded-md border border-border bg-card px-2 py-1.5 text-xs text-foreground" />
              {report?.canSeeOrganisation && (
                <label className="flex items-center gap-1.5 text-xs text-foreground">
                  <input type="checkbox" checked={org} onChange={(e) => setOrg(e.target.checked)} /> Whole organisation
                </label>
              )}
            </>
          }
        />

        {error && <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">{error}</p>}

        {report && (
          <>
            <p className="mb-2 text-xs text-muted-foreground">
              {report.scope === 'organisation' ? 'The whole organisation.' : 'Your workspace.'} Days are India time; the last day is counted in full.
            </p>

            <section className="mb-2" aria-label="By channel">
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <table className="min-w-full text-sm" data-testid="channel-table">
                  <thead>
                    <tr className="border-b border-border-subtle text-xs text-muted-foreground">
                      <th className="px-3 pt-2 text-left font-medium" />
                      <th colSpan={3} className="px-3 pt-2 text-center font-medium">What left (send ledger)</th>
                      <th colSpan={5} className="px-3 pt-2 text-center font-medium">What happened to each recipient</th>
                    </tr>
                    <tr className="border-b border-border">
                      <th className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">Channel</th>
                      <th className={TH} title="Messages that left. A Bcc message to 40 recruiters is 1 email.">Emails</th>
                      <th className={TH} title="Addresses on those messages (To, Cc and Bcc).">People</th>
                      <th className={TH} title="Messages that failed to leave.">Failed</th>
                      <th className={TH} title="Recipients the send went to.">Sent</th>
                      <th className={TH} title="Sent minus bounced. % of sent.">Delivered</th>
                      <th className={TH} title="Came back as undeliverable. % of sent.">Bounced</th>
                      <th className={TH} title="A person opened it (not a scanner, not within a minute). % of delivered.">Opened</th>
                      <th className={TH} title="A person replied. % of delivered.">Replied</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.channels.map((c) => (
                      <tr key={c.channel} className="border-b border-border-subtle" data-testid={`channel-${c.channel}`}>
                        <td className="px-3 py-2 font-medium">{c.label}</td>
                        <td className={TD}>{count(c.emails, canLedger ? ledgerSpec(`${c.label} emails`, c.channel, 'sent') : null)}</td>
                        <td className={TD}>{fmt(c.people)}</td>
                        <td className={TD}>{count(c.failed, canLedger ? ledgerSpec(`${c.label} failed`, c.channel, 'failed') : null)}</td>
                        {funnelCells(c.funnel, (o) => spec(`${c.label} · ${o}`, { channel: c.channel, outcome: o }))}
                      </tr>
                    ))}
                    <tr className="bg-muted/40 font-medium" data-testid="channel-total">
                      <td className="px-3 py-2">All three</td>
                      <td className={TD}>{fmt(report.totals.emails)}</td>
                      <td className={TD}>{fmt(report.totals.people)}</td>
                      <td className={TD}>{fmt(report.totals.failed)}</td>
                      {funnelCells(report.totals.funnel, (o) => spec(`All channels · ${o}`, { outcome: o }))}
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-xs text-muted-foreground" data-testid="ledger-reconciliation">
                {fmt(report.inboxReplies)} {report.inboxReplies === 1 ? 'reply was' : 'replies were'} sent from the inbox; they are not outreach and are left out of the rows above. Emails above + inbox replies = {fmt(report.ledgerEmails)}, the number of emails the send ledger counts for these dates.
                {!canLedger && ' Emails and Failed open their lists in the whole-organisation view (Super Admin).'}
              </p>
              <DefinitionNote changed="14 Dec 2026">
                Campaigns, Quick Send and Recruiter Bulk Send are now counted with one set of rules. Delivered is sent minus bounced; Opened counts only a person, at least a minute after the send; Replied counts a person writing back (for Recruiter Bulk Send: a delivered recruiter whose own address wrote back; a reply from a colleague or an alias is not counted, it is in the Inbox). Before, each page had its own rule for these, so the same send could show different numbers on different pages. Recruiter Bulk Send counts one row per recruiter (its Bcc message is 1 email, so Emails and Sent differ there on purpose); a Bcc message cannot show which recruiter opened it, so Opened there counts only individual copies.
              </DefinitionNote>
            </section>

            <div className="mt-8" />
            {breakdownTable('By sender mailbox', 'Which mailbox the messages left from. Bounces concentrated in one mailbox usually mean a bad list or a mailbox that needs attention.', report.byMailbox, 'mailbox', 'Mailbox', 'mailboxes')}
            {breakdownTable('By person who launched the send', 'Who started the send (not who it was sent from).', report.byUser, 'user', 'Person', 'people')}
          </>
        )}
      </div>
    </LoadGate>
  );
}

export default function OutreachReportPage() {
  return (
    <Suspense fallback={null}>
      <OutreachReportInner />
    </Suspense>
  );
}
