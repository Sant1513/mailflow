import Link from '@/components/ui/AppLink';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import type { HealthReport, MailboxHealthRow } from '@/lib/home/mailboxHealth';
import { homeDrillParams, type HomeMetric } from '@/lib/home/drillParams';
import type { Channel, TimeWindow } from '@/lib/home/filters';
import { ADDRESS_CATEGORIES, LEVEL_LABEL, MIN_SAMPLE, REPUTATION_CATEGORIES, REPUTATION_SHARE_PCT, categoryLabel, type BounceLevel } from '@/lib/home/thresholds';
import { SEND_CHANNEL_LABEL } from '@/lib/home/cohort';
import { LEVEL_BADGE, LEVEL_TEXT, TONE_BADGE, agoText, fmtInt, fmtPct, istDate } from '@/components/home/format';

/** The Deliverability & Health page sections (INS-13, INS-14, VIS-21). Every count opens the emails behind it (drill kind home-cohort). */
interface Ctx {
  channel: Channel;
  win: TimeWindow;
  scopeOrg: boolean;
  generatedAt: string;
}

const ADVICE_TONE = { good: 'text-success', warn: 'text-warning', bad: 'text-destructive', info: 'text-muted-foreground' } as const;

function spec(c: Ctx, metric: HomeMetric, title: string, o: { accountId?: string; category?: string; from?: Date; to?: Date } = {}): DrillSpec {
  return { kind: 'home-cohort', title, params: homeDrillParams({ metric, channel: c.channel, from: o.from ?? c.win.from, to: o.to ?? c.win.to, scopeOrg: c.scopeOrg, accountId: o.accountId, category: o.category }), openHref: '/deliverability-health#mailboxes' };
}

const Num = ({ n, spec: s, hint }: { n: number; spec: DrillSpec; hint: string }) => (n === 0 ? <span>{fmtInt(n)}</span> : <Drill spec={s} hint={hint}>{fmtInt(n)}</Drill>);

// ── overall ──────────────────────────────────────────────────────────────────

export function OverallCard({ report, ctx }: { report: HealthReport; ctx: Ctx }) {
  const o = report.overall;
  return (
    <section aria-labelledby="overall-title" className="panel p-4" data-testid="health-overall">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="overall-title" className="font-heading text-base font-semibold text-foreground">
            Bounce rate, {report.channels.map((c) => SEND_CHANNEL_LABEL[c]).join(' + ') || 'no channel'}
          </h2>
          <div className="mt-1 flex items-baseline gap-3">
            <span className={`font-heading text-3xl font-bold tracking-tight ${LEVEL_TEXT[o.level]}`}>{o.ratePct === null ? '—' : fmtPct(o.ratePct)}</span>
            <span className={`badge ${LEVEL_BADGE[o.level]}`}>{LEVEL_LABEL[o.level]}</span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            <Num n={o.bounced} spec={spec(ctx, 'bounced', 'Bounced emails')} hint="Click to see the bounced emails" /> hard bounces of <Num n={o.sent} spec={spec(ctx, 'sent', 'Emails sent')} hint="Click to see the emails" /> emails sent
            {o.ratePct === null && o.sent > 0 ? ` (fewer than ${MIN_SAMPLE}: too few to give a rate)` : ''}
          </p>
        </div>
        <div className="max-w-xl rounded-lg bg-muted/60 p-3 text-xs">
          <div className={`font-semibold ${ADVICE_TONE[o.advice.tone]}`}>{o.advice.headline}</div>
          <p className="mt-0.5 text-muted-foreground">{o.advice.body}</p>
        </div>
      </div>
    </section>
  );
}

// ── reasons ───────────────────────────────────────────────────────────────────

export function ReasonMix({ report, ctx }: { report: HealthReport; ctx: Ctx }) {
  const o = report.overall;
  const rows = Object.entries(o.categories).sort((a, b) => b[1] - a[1]);
  const reputation = o.share.reputationPct !== null && o.share.reputationPct > REPUTATION_SHARE_PCT;
  return (
    <section id="reasons" aria-labelledby="reasons-title" className="panel scroll-mt-20 p-4" data-testid="health-reasons">
      <h2 id="reasons-title" className="font-heading text-base font-semibold text-foreground">
        Why mail bounced
      </h2>
      <p className="text-xs text-faint">The reason the receiving server gave, for the {fmtInt(o.bounced)} hard bounces in this period. Wrong addresses are fixed by cleaning the list; policy and spam blocks mean the sender is distrusted and are not.</p>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No hard bounces in this period.</p>
      ) : (
        <>
          <p className={`mt-3 text-sm font-medium ${reputation ? 'text-destructive' : 'text-foreground'}`}>
            {fmtPct(o.share.reputationPct)} policy or spam blocks · {fmtPct(o.share.addressPct)} address problems
            {reputation ? ' — a reputation problem, not a list problem' : ''}
          </p>
          <ul className="mt-2 space-y-1.5">
            {rows.map(([cat, n]) => {
              const share = o.bounced > 0 ? (n / o.bounced) * 100 : 0;
              const kind = (REPUTATION_CATEGORIES as readonly string[]).includes(cat) ? 'reputation' : (ADDRESS_CATEGORIES as readonly string[]).includes(cat) ? 'address' : 'other';
              return (
                <li key={cat} className="grid grid-cols-[minmax(0,12rem)_1fr_auto] items-center gap-3 text-xs">
                  <span className="truncate font-medium text-foreground">{categoryLabel(cat)}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                    <span className={`block h-full rounded-full ${kind === 'reputation' ? 'bg-destructive/70' : kind === 'address' ? 'bg-warning/70' : 'bg-faint'}`} style={{ width: `${Math.max(2, share)}%` }} />
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    <Num n={n} spec={spec(ctx, 'bounced', `Bounced · ${categoryLabel(cat)}`, { category: cat })} hint="Click to see these bounces" /> · {fmtPct(share)}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

// ── soft bounces ──────────────────────────────────────────────────────────────

export function SoftBounces({ report }: { report: HealthReport }) {
  const s = report.soft;
  const max = Math.max(1, ...s.byWeek.map((w) => w.notices));
  return (
    <section id="soft" aria-labelledby="soft-title" className="panel scroll-mt-20 p-4" data-testid="health-soft">
      <h2 id="soft-title" className="font-heading text-base font-semibold text-foreground">
        Soft bounces
      </h2>
      <p className="text-xs text-faint">Temporary failures (a full mailbox, a server busy, a message too large). Nobody is suppressed for these and they are not in the bounce rate above: they are the early warning before hard bounces.</p>
      <p className="mt-3 text-sm text-foreground">
        <strong>{fmtInt(s.notices)}</strong> notice{s.notices === 1 ? '' : 's'} for <strong>{fmtInt(s.people)}</strong> {s.people === 1 ? 'person' : 'people'} in this period
      </p>
      {s.notices > 0 && (
        <div className="mt-3 grid gap-4">
          <ul className="space-y-1 text-xs">
            {Object.entries(s.byCategory)
              .sort((a, b) => b[1] - a[1])
              .map(([cat, n]) => (
                <li key={cat} className="flex justify-between gap-3">
                  <span className="text-foreground">{categoryLabel(cat)}</span>
                  <span className="tabular-nums text-muted-foreground">{fmtInt(n)}</span>
                </li>
              ))}
          </ul>
          <ul className="space-y-1 text-xs" aria-label="Notices by week">
            {s.byWeek.map((w) => (
              <li key={w.week} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-2">
                <span className="text-faint">week of {istDate(`${w.week}T12:00:00+05:30`)}</span>
                <span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span className="block h-full rounded-full bg-info/70" style={{ width: `${Math.max(3, (w.notices / max) * 100)}%` }} />
                </span>
                <span className="tabular-nums text-muted-foreground">{fmtInt(w.notices)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ── mailboxes ─────────────────────────────────────────────────────────────────

function Rate({ sent, bounced, pct, level, spec: s, label }: { sent: number; bounced: number; pct: number | null; level: BounceLevel; spec: DrillSpec; label: string }) {
  const body = (
    <span className="flex flex-col items-end leading-tight">
      <span className={`font-semibold tabular-nums ${LEVEL_TEXT[level]}`}>{pct === null ? '—' : fmtPct(pct)}</span>
      <span className="text-[10px] text-faint">{pct === null ? (sent === 0 ? 'no sends' : `${sent} sends: too few`) : `${fmtInt(bounced)} of ${fmtInt(sent)}`}</span>
    </span>
  );
  if (bounced === 0) return body;
  return (
    <Drill spec={s} block hint={`${label}: ${fmtInt(bounced)} bounced of ${fmtInt(sent)} sent. Click to see them`}>
      {body}
    </Drill>
  );
}

export function MailboxTable({ report, ctx }: { report: HealthReport; ctx: Ctx }) {
  const gen = new Date(ctx.generatedAt);
  const until = new Date(gen.getTime() + 1);
  const d7 = new Date(gen.getTime() - 7 * 86_400_000);
  const d1 = new Date(gen.getTime() - 86_400_000);
  const rows = report.rows;
  return (
    <section id="mailboxes" aria-labelledby="mailboxes-title" className="panel scroll-mt-20 p-4" data-testid="health-mailboxes">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 id="mailboxes-title" className="font-heading text-base font-semibold text-foreground">
            Mailboxes
          </h2>
          <p className="text-xs text-faint">Worst first. The period column follows the filters; the 7-day and 24-hour columns are rolling, for early warning. Fewer than {MIN_SAMPLE} sends shows no rate. Bands: 2% watch · 5% high · 10% rest the mailbox.</p>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No mailbox in view.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm sm:min-w-[520px]">
            <caption className="sr-only">Bounce rate by mailbox for the chosen period, the last 7 days and the last 24 hours</caption>
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-faint">
                <th scope="col" className="py-1.5 pr-3 font-semibold">Mailbox</th>
                <th scope="col" className="hidden px-2 py-1.5 text-right font-semibold sm:table-cell">Sent</th>
                <th scope="col" className="px-2 py-1.5 text-right font-semibold">Bounce rate</th>
                <th scope="col" className="px-2 py-1.5 text-right font-semibold">7 days</th>
                <th scope="col" className="hidden px-2 py-1.5 text-right font-semibold sm:table-cell">24 hours</th>
                <th scope="col" className="hidden px-2 py-1.5 font-semibold md:table-cell">What bounced</th>
                <th scope="col" className="hidden px-2 py-1.5 font-semibold lg:table-cell">What to do</th>
                <th scope="col" className="hidden px-2 py-1.5 font-semibold md:table-cell">Replies last read</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border align-top">
              {rows.map((r) => (
                <MailboxRow key={r.id} r={r} ctx={ctx} until={until} d7={d7} d1={d1} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function MailboxRow({ r, ctx, until, d7, d1 }: { r: MailboxHealthRow; ctx: Ctx; until: Date; d7: Date; d1: Date }) {
  const top = Object.entries(r.categories).sort((a, b) => b[1] - a[1]).slice(0, 2);
  const chans = (['campaign', 'quick', 'recruiter'] as const).filter((c) => r.byChannel[c].sent > 0);
  const stale = r.lastReadAt === null || Date.parse(ctx.generatedAt) - Date.parse(r.lastReadAt) > 24 * 3_600_000;
  return (
    <tr>
      <th scope="row" className="py-2.5 pr-3 text-left font-normal">
        <div className="max-w-[9.5rem] truncate font-medium text-foreground sm:max-w-[16rem]" title={r.emailAddress}>{r.emailAddress}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-faint">
          <span className={`badge ${TONE_BADGE[r.verdict.tone]}`}>{r.verdict.text}</span>
          <span className="truncate">{r.workspaceName}</span>
        </div>
        {chans.length > 1 && (
          <div className="mt-0.5 text-[10px] text-faint">{chans.map((c) => `${SEND_CHANNEL_LABEL[c]} ${fmtInt(r.byChannel[c].sent)}`).join(' · ')}</div>
        )}
      </th>
      <td className="hidden px-2 py-2.5 text-right tabular-nums sm:table-cell">
        <Num n={r.sent} spec={spec(ctx, 'sent', `Emails sent · ${r.emailAddress}`, { accountId: r.id })} hint="Click to see the emails sent from this mailbox" />
      </td>
      <td className="px-2 py-2.5 text-right">
        <Rate sent={r.sent} bounced={r.bounced} pct={r.ratePct} level={r.level} spec={spec(ctx, 'bounced', `Bounced · ${r.emailAddress}`, { accountId: r.id })} label="This period" />
      </td>
      <td className="px-2 py-2.5 text-right">
        <Rate sent={r.sent7} bounced={r.bounced7} pct={r.rate7Pct} level={r.level7} spec={spec(ctx, 'bounced', `Bounced · ${r.emailAddress} · last 7 days`, { accountId: r.id, from: d7, to: until })} label="Last 7 days" />
      </td>
      <td className="hidden px-2 py-2.5 text-right sm:table-cell">
        <span className="flex flex-col items-end leading-tight">
          <span className="text-xs tabular-nums text-foreground">
            {r.bounced24 === 0 ? '0' : <Drill spec={spec(ctx, 'bounced', `Bounced · ${r.emailAddress} · last 24 hours`, { accountId: r.id, from: d1, to: until })} hint="Click to see them">{fmtInt(r.bounced24)}</Drill>} bounced
          </span>
          <span className="text-[10px] text-faint">of {fmtInt(r.sent24)}</span>
        </span>
      </td>
      <td className="hidden px-2 py-2.5 text-xs md:table-cell">
        {top.length === 0 ? (
          <span className="text-faint">—</span>
        ) : (
          <ul className="space-y-0.5">
            {top.map(([cat, n]) => (
              <li key={cat} className="text-muted-foreground">
                <Drill spec={spec(ctx, 'bounced', `Bounced · ${r.emailAddress} · ${categoryLabel(cat)}`, { accountId: r.id, category: cat })} hint="Click to see these bounces">{fmtInt(n)}</Drill> {categoryLabel(cat).toLowerCase()}
              </li>
            ))}
          </ul>
        )}
      </td>
      <td className="hidden max-w-[16rem] px-2 py-2.5 text-xs lg:table-cell">
        {r.status !== 'CONNECTED' ? (
          <>
            <div className="font-medium text-destructive">Reconnect this mailbox</div>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">Its Google login is {r.status === 'EXPIRED' ? 'expired' : 'removed'}: nothing is sent or read from it until it is reconnected in Settings.</p>
          </>
        ) : (
          <>
            <div className={`font-medium ${ADVICE_TONE[r.advice.tone]}`}>{r.advice.headline}</div>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{r.advice.body}</p>
          </>
        )}
      </td>
      <td className="hidden px-2 py-2.5 text-xs md:table-cell">
        <span className={stale ? 'font-medium text-destructive' : 'text-muted-foreground'}>{agoText(r.lastReadAt, ctx.generatedAt)}</span>
        {r.bounceScanError && (
          <div className="mt-0.5 text-[10px] text-destructive" title={r.bounceScanError}>
            bounce scan failing
          </div>
        )}
        {!r.bounceScanError && r.bounceScanAt && <div className="mt-0.5 text-[10px] text-faint">bounces scanned {agoText(r.bounceScanAt, ctx.generatedAt)}</div>}
      </td>
    </tr>
  );
}

export function HealthLinks() {
  return (
    <p className="text-xs text-faint">
      Looking for the old campaign-only page? It is still at <Link href="/deliverability" className="text-primary underline underline-offset-2">Deliverability</Link>.
    </p>
  );
}
