import Link from '@/components/ui/AppLink';
import { Drill } from '@/components/drill/Drill';
import type { DeliveryStrip, StripCell } from '@/lib/home/mailboxHealth';
import { homeDrillParams } from '@/lib/home/drillParams';
import { LEVEL_LABEL, MIN_SAMPLE, REPUTATION_SHARE_PCT } from '@/lib/home/thresholds';
import type { Channel } from '@/lib/home/filters';
import { LEVEL_TEXT, fmtInt, fmtPct } from '@/components/home/format';

/**
 * Delivery health at a glance (INS-13, INS-14, VIS-21): the bounce rate by channel over the last 24 hours, 7 days and 30 days
 * (rolling, ending when the numbers were computed), the worst mailbox and the early warnings. Every rate opens the bounced emails it
 * counted; a cell with fewer than 30 sends shows "too few sends" instead of a percentage that would be noise.
 */
export function DeliveryStripView({ strip, scopeOrg }: { strip: DeliveryStrip; scopeOrg: boolean }) {
  const now = new Date(strip.generatedAt);
  const until = new Date(now.getTime() + 1);
  const since = { '24h': new Date(now.getTime() - 86_400_000), '7d': new Date(now.getTime() - 7 * 86_400_000), '30d': new Date(now.getTime() - 30 * 86_400_000) };
  const chanKey = (c: string): Channel => (c === 'all' ? 'all' : (c as Channel));

  const cell = (channel: string, key: '24h' | '7d' | '30d', c: StripCell, label: string) => {
    const text = c.ratePct === null ? '—' : fmtPct(c.ratePct);
    const sub = c.ratePct === null ? (c.sent === 0 ? 'no sends' : `too few sends (${c.sent})`) : `${fmtInt(c.bounced)} of ${fmtInt(c.sent)}`;
    const body = (
      <span className="flex flex-col items-end leading-tight">
        <span className={`font-heading text-base font-bold ${LEVEL_TEXT[c.level]}`}>{text}</span>
        <span className="text-[11px] text-faint">{sub}</span>
      </span>
    );
    if (c.bounced === 0) return body;
    return (
      <Drill
        block
        spec={{ kind: 'home-cohort', title: `Bounced · ${label} · ${strip.windows.find((w) => w.key === key)!.label.toLowerCase()}`, params: homeDrillParams({ metric: 'bounced', channel: chanKey(channel), from: since[key], to: until, scopeOrg }), openHref: '/deliverability-health#mailboxes' }}
        hint={`${fmtInt(c.bounced)} bounced of ${fmtInt(c.sent)} sent. ${LEVEL_LABEL[c.level]}. Click to see them`}
      >
        {body}
      </Drill>
    );
  };

  return (
    <section aria-labelledby="delivery-title" className="panel p-4" data-testid="delivery-strip">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 id="delivery-title" className="font-heading text-base font-semibold text-foreground">
            Delivery health
          </h2>
          <p className="text-xs text-faint">Hard bounces ÷ emails sent in the same window, by channel. Rolling windows ending {new Date(strip.generatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })}, so they warn early. Fewer than {MIN_SAMPLE} sends shows no rate.</p>
        </div>
        <Link href="/deliverability-health" className="text-xs font-medium text-primary hover:underline">
          Open Deliverability &amp; Health
        </Link>
      </div>

      {strip.channels.length === 0 ? (
        <p className="text-sm text-muted-foreground">There is no channel to show for this view.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm sm:min-w-[420px]">
            <caption className="sr-only">Bounce rate by channel over the last 24 hours, 7 days and 30 days</caption>
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-faint">
                <th scope="col" className="py-1.5 pr-3 font-semibold">
                  Channel
                </th>
                {strip.windows.map((w) => (
                  <th key={w.key} scope="col" className="px-1.5 py-1.5 text-right font-semibold sm:px-3">
                    <span className="sm:hidden">{w.key === "24h" ? "24 h" : w.key === "7d" ? "7 d" : "30 d"}</span>
                    <span className="hidden sm:inline">{w.label}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {strip.channels.map((ch) => (
                <tr key={ch.channel}>
                  <th scope="row" className="py-2 pr-3 text-left text-sm font-medium text-foreground">
                    {ch.label}
                  </th>
                  {strip.windows.map((w) => (
                    <td key={w.key} className="px-1.5 py-2 text-right sm:px-3">
                      {cell(ch.channel, w.key, ch.cells[w.key], ch.label)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-faint">Worst mailbox, last 7 days</dt>
          <dd className="font-medium text-foreground">
            {strip.worstMailbox ? (
              <Link href="/deliverability-health#mailboxes" className="hover:underline">
                {strip.worstMailbox.emailAddress} · {fmtPct(strip.worstMailbox.ratePct)} ({fmtInt(strip.worstMailbox.bounced)} of {fmtInt(strip.worstMailbox.sent)})
              </Link>
            ) : (
              'No mailbox has enough sends yet'
            )}
            {strip.mailboxesToRest > 0 && <span className="ml-1 text-destructive">· {strip.mailboxesToRest} to rest</span>}
          </dd>
        </div>
        <div>
          <dt className="text-faint">Policy and spam blocks, last 7 days</dt>
          <dd className={`font-medium ${strip.reputation.pct !== null && strip.reputation.pct > REPUTATION_SHARE_PCT ? 'text-destructive' : 'text-foreground'}`}>
            {strip.reputation.pct === null ? 'No bounces' : (
              <Link href="/deliverability-health#reasons" className="hover:underline">
                {fmtPct(strip.reputation.pct)} of {fmtInt(strip.reputation.bounces)} bounces{strip.reputation.pct > REPUTATION_SHARE_PCT ? ': a reputation problem' : ''}
              </Link>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-faint">Soft bounces (temporary), last 7 days</dt>
          <dd className="font-medium text-foreground">
            <Link href="/deliverability-health#soft" className="hover:underline">
              {fmtInt(strip.soft7.notices)} notice{strip.soft7.notices === 1 ? '' : 's'} · {fmtInt(strip.soft7.people)} {strip.soft7.people === 1 ? 'person' : 'people'}
            </Link>
          </dd>
        </div>
      </dl>
    </section>
  );
}
