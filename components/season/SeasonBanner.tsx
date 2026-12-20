'use client';

import Link from '@/components/ui/AppLink';
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { NEW_YEAR_MIDNIGHT_IST, countdownTo, type SeasonId } from '@/lib/season/schedule';
import type { YearRecap } from '@/lib/season/recap';
import { useSeason } from './useSeason';
import { BalloonsArt, GlassesArt, SceneAqua, SceneEvergreen, SceneFrost, SceneMidnight, SnowmanArt, TreeArt } from './art';

const HIDDEN_KEY = 'mailflow.season-banner';
const n = (v: number) => v.toLocaleString('en-IN');

function Countdown({ lead }: { lead: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return <span className="font-heading text-xl font-bold sm:text-2xl">{lead}</span>;
  const c = countdownTo(NEW_YEAR_MIDNIGHT_IST, now);
  if (c.done) return <span className="font-heading text-xl font-bold sm:text-2xl">Happy New Year 2027</span>;
  const cell = (v: number, label: string) => (
    <span className="inline-flex min-w-[2.7rem] flex-col items-center rounded-lg border border-border bg-muted px-1.5 py-0.5 leading-tight">
      <span className="font-heading text-lg font-bold tabular-nums text-foreground">{String(v).padStart(2, '0')}</span>
      <span className="text-[9px] uppercase tracking-wider text-faint">{label}</span>
    </span>
  );
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" aria-label={`${c.days} days ${c.hours} hours ${c.minutes} minutes to midnight`}>
      <span className="mr-1 font-heading text-xl font-bold text-foreground sm:text-2xl">Midnight in</span>
      {cell(c.days, 'days')}
      {cell(c.hours, 'hrs')}
      {cell(c.minutes, 'min')}
      {cell(c.seconds, 'sec')}
    </span>
  );
}

const LEAD: Record<SeasonId, (p: { size?: number }) => React.JSX.Element> = { evergreen: TreeArt, frost: SnowmanArt, midnight: GlassesArt, aqua: BalloonsArt };
const SCENE: Record<SeasonId, () => React.JSX.Element> = { evergreen: SceneEvergreen, frost: SceneFrost, midnight: SceneMidnight, aqua: SceneAqua };

/**
 * The greeting at the top of the dashboard and Home (and, without any numbers, of the landing page) for the festive days:
 * a drawing of the day (the tree at Christmas, a snowman in the frost days, champagne glasses on New Year's Eve, balloons
 * for the first days of January), a big greeting and one useful line (the year's numbers, a mailbox check over the break,
 * the countdown to midnight), with a larger scene behind its right side. The server tells it which look the date calls for
 * (`initial`) so the page does not jump when it loads; the look painted on <html> wins once it is known (a preview), and
 * app/season.css hides it when the person switched the look off. It can be closed for the session.
 */
export function SeasonBanner({ initial, recap, scopeLabel, variant = 'app' }: { initial: SeasonId; recap: YearRecap | null; scopeLabel: string; variant?: 'app' | 'public' }) {
  const painted = useSeason();
  const season = painted ?? initial;
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(sessionStorage.getItem(HIDDEN_KEY) === '1');
    } catch {
      /* private mode */
    }
  }, []);
  if (hidden) return null;
  const Lead = LEAD[season];
  const Scene = SCENE[season];
  const isPublic = variant === 'public';
  const total = recap ? recap.campaign + (recap.recruiter ?? 0) : 0;
  const split = recap && recap.recruiter !== null && recap.recruiter > 0 ? ` (${n(recap.campaign)} campaign and Quick Send, ${n(recap.recruiter)} Recruiter Bulk)` : '';
  const heading = 'font-heading text-xl font-bold text-foreground sm:text-2xl';

  let title: React.ReactNode = '';
  let body = '';
  let link: { href: string; label: string } | null = null;
  if (season === 'evergreen') {
    title = <span className={heading}>Merry Christmas from Masai</span>;
    body = isPublic ? 'Wishing you and your family a warm and happy Christmas.' : total > 0 ? `Thank you for 2026: ${n(total)} emails sent this year ${scopeLabel}${split}.` : 'Thank you for 2026, and happy holidays.';
  } else if (season === 'frost') {
    title = <span className={heading}>Happy holidays</span>;
    body = isPublic ? 'Warm wishes for the holiday season from all of us at Masai.' : 'Before the break, check that your mailboxes are connected so queued sends keep going.';
    if (!isPublic) link = { href: '/mailbox-usage', label: 'Check mailboxes' };
  } else if (season === 'midnight') {
    title = <Countdown lead="Midnight is coming" />;
    body = 'Happy New Year from all of us at Masai.';
  } else {
    title = <span className={heading}>Happy New Year 2027</span>;
    body = isPublic ? 'Here is to a bright and busy new year.' : total > 0 ? `A fresh start. Your 2026 with MailFlow: ${n(total)} emails sent ${scopeLabel}${split}.` : 'A fresh start for a new year.';
  }

  return (
    <div
      role="region"
      aria-label="Festive greeting"
      className="season-banner relative overflow-hidden rounded-[var(--radius-card)] border border-border-subtle bg-card shadow-card"
      style={{ backgroundImage: 'linear-gradient(100deg, hsl(var(--accent-from) / 0.16), hsl(var(--accent-from) / 0.03) 60%, transparent)' }}
    >
      <div
        className="pointer-events-none absolute inset-y-0 right-8 hidden w-[340px] lg:block xl:w-[400px] [&>svg]:h-full [&>svg]:w-full"
        style={{ maskImage: 'linear-gradient(90deg, transparent, #000 34%)', WebkitMaskImage: 'linear-gradient(90deg, transparent, #000 34%)' }}
      >
        <Scene />
      </div>
      <div className="relative flex flex-wrap items-center gap-3 px-4 py-3.5 pr-12 sm:gap-4 sm:px-6 sm:py-4 sm:pr-12 lg:pr-[360px] xl:pr-[420px]">
        <span className="shrink-0 drop-shadow-sm">
          <Lead size={68} />
        </span>
        <div className="min-w-0 flex-1 basis-40">
          <div>{title}</div>
          <p className="mt-1 text-sm text-muted-foreground">{body}</p>
        </div>
        {link && (
          <Link href={link.href} className="btn-secondary bg-card !py-1.5 text-sm">
            {link.label}
          </Link>
        )}
      </div>
      <button
        type="button"
        aria-label="Hide the festive greeting"
        title="Hide for now"
        onClick={() => {
          try {
            sessionStorage.setItem(HIDDEN_KEY, '1');
          } catch {
            /* private mode */
          }
          setHidden(true);
        }}
        className="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-card/70 text-faint hover:bg-elevated hover:text-foreground"
      >
        <X size={15} />
      </button>
    </div>
  );
}
