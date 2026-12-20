'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Gift, PartyPopper, Snowflake, Sparkles, X, type LucideIcon } from 'lucide-react';
import { NEW_YEAR_MIDNIGHT_IST, countdownTo, type SeasonId } from '@/lib/season/schedule';
import type { YearRecap } from '@/lib/season/recap';
import { useSeason } from './useSeason';

const HIDDEN_KEY = 'mailflow.season-banner';
const n = (v: number) => v.toLocaleString('en-IN');

/** A small seeded random, so the confetti is the same on the server and in the browser (no hydration mismatch). */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

type Piece = { x: number; y: number; w: number; r: number; c: string; o: number };
function pieces(seed: number, count: number, colors: string[], size: [number, number]): Piece[] {
  const R = rng(seed);
  return Array.from({ length: count }, (_, i) => ({ x: R() * 420, y: R() * 90, w: size[0] + R() * (size[1] - size[0]), r: R() * 180, c: colors[i % colors.length] ?? '#FFFFFF', o: 0.3 + R() * 0.5 }));
}
const CONFETTI = pieces(11, 30, ['#E4C06E', '#F5E7BE', '#6F7CE0', '#8FE3D0'], [3, 7]);
const SNOW = pieces(5, 34, ['#FFFFFF', '#9CC0EE', '#C9DCF3'], [1.4, 4]);
const GLITTER = pieces(3, 16, ['#D9B96A', '#E8CF8E', '#E05A5A'], [1.6, 3.4]);
const STARS: [number, number, number][] = [
  [330, 22, 11],
  [378, 58, 7],
  [250, 66, 6],
  [292, 18, 5],
  [402, 20, 6],
];

function Decor({ season }: { season: SeasonId }) {
  return (
    <svg className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[420px] sm:block" viewBox="0 0 420 90" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" style={{ maskImage: 'linear-gradient(90deg, transparent, #000 45%)', WebkitMaskImage: 'linear-gradient(90deg, transparent, #000 45%)' }}>
      {season === 'midnight' && CONFETTI.map((p, i) => <rect key={i} x={p.x} y={p.y} width={p.w} height={p.w * 1.7} rx="1" fill={p.c} opacity={p.o} transform={`rotate(${p.r} ${p.x} ${p.y})`} />)}
      {season === 'frost' && SNOW.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={p.w} fill={p.c} opacity={p.o + 0.2} />)}
      {season === 'evergreen' && GLITTER.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={p.w} fill={p.c} opacity={p.o + 0.25} />)}
      {season === 'aqua' &&
        STARS.map(([x, y, r], i) => <path key={i} d={`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`} fill="#6FD0CB" opacity="0.8" />)}
    </svg>
  );
}

function Countdown() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return <span className="font-heading text-lg font-bold">Midnight is coming</span>;
  const c = countdownTo(NEW_YEAR_MIDNIGHT_IST, now);
  if (c.done) return <span className="font-heading text-lg font-bold">Happy New Year 2027</span>;
  const cell = (v: number, label: string) => (
    <span className="inline-flex min-w-[2.6rem] flex-col items-center rounded-lg border border-border bg-muted px-1.5 py-0.5 leading-tight">
      <span className="font-heading text-base font-bold tabular-nums text-foreground">{String(v).padStart(2, '0')}</span>
      <span className="text-[9px] uppercase tracking-wider text-faint">{label}</span>
    </span>
  );
  return (
    <span className="inline-flex items-center gap-1.5" aria-label={`${c.days} days ${c.hours} hours ${c.minutes} minutes to midnight`}>
      <span className="mr-1 font-heading text-lg font-bold text-foreground">Midnight in</span>
      {cell(c.days, 'days')}
      {cell(c.hours, 'hrs')}
      {cell(c.minutes, 'min')}
      {cell(c.seconds, 'sec')}
    </span>
  );
}

const ICON: Record<SeasonId, LucideIcon> = { evergreen: Gift, frost: Snowflake, midnight: PartyPopper, aqua: Sparkles };

/**
 * One calm strip at the top of the dashboard and Home for the festive days: a greeting plus one useful thing (the year's
 * numbers at Christmas and on 2 to 4 Jan, a mailbox check over the break, the countdown to midnight). It can be closed
 * for the session; the whole look can be switched off in the profile menu.
 */
export function SeasonBanner({ recap, scopeLabel }: { recap: YearRecap | null; scopeLabel: string }) {
  const season = useSeason();
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(sessionStorage.getItem(HIDDEN_KEY) === '1');
    } catch {
      /* private mode */
    }
  }, []);
  if (!season || hidden) return null;
  const Icon = ICON[season];
  const total = recap ? recap.campaign + (recap.recruiter ?? 0) : 0;
  const split = recap && recap.recruiter !== null && recap.recruiter > 0 ? ` (${n(recap.campaign)} campaign and Quick Send, ${n(recap.recruiter)} Recruiter Bulk)` : '';

  let title: React.ReactNode = '';
  let body = '';
  let link: { href: string; label: string } | null = null;
  if (season === 'evergreen') {
    title = <span className="font-heading text-lg font-bold text-foreground">Season&apos;s greetings from Masai</span>;
    body = total > 0 ? `Thank you for 2026: ${n(total)} emails sent this year ${scopeLabel}${split}.` : 'Thank you for 2026, and happy holidays.';
  } else if (season === 'frost') {
    title = <span className="font-heading text-lg font-bold text-foreground">Happy holidays</span>;
    body = 'Before the break, check that your mailboxes are connected so queued sends keep going.';
    link = { href: '/mailbox-usage', label: 'Check mailboxes' };
  } else if (season === 'midnight') {
    title = <Countdown />;
    body = 'Happy New Year from all of us at Masai.';
  } else {
    title = <span className="font-heading text-lg font-bold text-foreground">Happy New Year 2027</span>;
    body = total > 0 ? `A fresh start. Your 2026 with MailFlow: ${n(total)} emails sent ${scopeLabel}${split}.` : 'A fresh start for a new year.';
  }

  return (
    <div role="region" aria-label="Festive greeting" className="relative overflow-hidden rounded-[var(--radius-card)] border border-border-subtle bg-card shadow-card" style={{ backgroundImage: 'linear-gradient(100deg, hsl(var(--accent-from) / 0.12), transparent 55%)' }}>
      <Decor season={season} />
      <div className="relative flex flex-wrap items-center gap-3 px-4 py-3 pr-12 sm:px-5 sm:pr-12">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-ink text-ink-foreground shadow-card">
          <Icon size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <div>{title}</div>
          <p className="mt-0.5 text-sm text-muted-foreground">{body}</p>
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
        className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full text-faint hover:bg-elevated hover:text-foreground"
      >
        <X size={15} />
      </button>
    </div>
  );
}
