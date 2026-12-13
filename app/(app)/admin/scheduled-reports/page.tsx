import { requireSuperAdminPage } from '@/lib/auth/adminGuard';
import { getOptionalSession } from '@/lib/auth/session';
import { PageHeader } from '@/components/ui/PageHeader';
import { scheduledOverview } from '@/lib/scheduled/overview';
import { REPORT_KINDS } from '@/lib/scheduled/kinds';

export const dynamic = 'force-dynamic';

const STATE: Record<string, { label: string; cls: string }> = {
  ok: { label: 'Working', cls: 'badge-success' },
  failing: { label: 'Not delivered', cls: 'badge-danger' },
  overdue: { label: 'Overdue', cls: 'badge-warning' },
  never: { label: 'No run yet', cls: 'badge-neutral' },
};
const RUN: Record<string, string> = { SENT: 'badge-success', CLEAR: 'badge-neutral', PARTIAL: 'badge-warning', SKIPPED: 'badge-warning', FAILED: 'badge-danger' };

const ist = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');

export default async function ScheduledReportsPage() {
  await requireSuperAdminPage();
  const session = await getOptionalSession();
  const data = await scheduledOverview(session!.organizationId);

  return (
    <div className="p-4 sm:p-6">
      <PageHeader
        eyebrow="Super Admin"
        title="Scheduled reports"
        description="The reports and alerts MailFlow sends on its own. Each one is written down here with what happened, so a report that stopped arriving shows up on this page and in your notices instead of by its silence."
      />

      {data.warnings.length > 0 && (
        <div className="mb-4 space-y-2" data-testid="reach-warnings">
          {data.warnings.map((w) => (
            <p key={w.report} className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">
              <span className="font-medium">{w.report}.</span> {w.text}
            </p>
          ))}
        </div>
      )}

      <section className="mb-8 grid gap-3 sm:grid-cols-2" aria-label="Health of each report">
        {data.health.map((h) => (
          <div key={h.kind} className="rounded-lg border border-border bg-card p-4" data-testid={`health-${h.kind}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-heading text-base font-semibold text-foreground">{h.label}</div>
                <div className="text-xs text-muted-foreground">{h.schedule}</div>
              </div>
              <span className={`badge shrink-0 ${STATE[h.state]!.cls}`}>{STATE[h.state]!.label}</span>
            </div>
            <p className="mt-2 text-sm text-foreground">{h.summary}</p>
            <p className="mt-1 text-xs text-muted-foreground">{h.about}</p>
            {h.lastHealthy && <p className="mt-1 text-xs text-muted-foreground">Last went out for {h.lastHealthy.period} ({ist(h.lastHealthy.startedAt)} IST).</p>}
          </div>
        ))}
      </section>

      <section aria-label="Run history">
        <h2 className="mb-1 font-heading text-lg font-semibold">Run history</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          One row per report and day; a retry updates its row (Tries). Test sends are not listed. Times are IST. “Nothing to report” means the alert ran and found nothing, so it sent nothing.
        </p>
        {data.runs.length === 0 ? (
          <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">No scheduled report has run since run history was added.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Report</th>
                  <th className="px-3 py-2 font-medium">For (IST day)</th>
                  <th className="px-3 py-2 font-medium">Result</th>
                  <th className="px-3 py-2 text-right font-medium">Tries</th>
                  <th className="px-3 py-2 text-right font-medium">Items</th>
                  <th className="px-3 py-2 font-medium">Started</th>
                  <th className="px-3 py-2 font-medium">Email</th>
                  <th className="px-3 py-2 font-medium">Slack</th>
                  <th className="px-3 py-2 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id} className="border-b border-border-subtle last:border-0 align-top">
                    <td className="whitespace-nowrap px-3 py-2">{REPORT_KINDS[r.kind].label}</td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{r.period}</td>
                    <td className="px-3 py-2">
                      <span className={`badge whitespace-nowrap ${RUN[r.status] ?? 'badge-neutral'}`}>{r.status === 'CLEAR' ? 'Nothing to report' : r.status.charAt(0) + r.status.slice(1).toLowerCase()}</span>
                      {r.noticed && <span className="ml-1 text-xs text-muted-foreground">notice sent</span>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.attempts}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.items ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{ist(r.startedAt)}</td>
                    <td className="max-w-[16rem] px-3 py-2 text-xs text-muted-foreground break-words">{r.emailOutcome ?? '—'}</td>
                    <td className="max-w-[16rem] px-3 py-2 text-xs text-muted-foreground break-words">{r.slackOutcome ?? '—'}</td>
                    <td className="max-w-[16rem] px-3 py-2 text-xs text-destructive break-words">{r.error ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
