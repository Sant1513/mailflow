// When the supervisor's background jobs are due. laptop-server/start.mjs runs them; this file only decides. Pure functions, covered by
// tests/system/jobSchedule.test.ts. All times are UTC.
//
//   { everyMin: 15 }                                every 15 minutes, all day
//   { everyMin: 30, windowUtc: [[3, 0], [8, 35]] }  every 30 minutes, but only from 03:00 to 08:35 (a window cannot cross midnight)
//   { dailyAt: [14, 35] }                           once a day at 14:35 (weekday: 1 = Mondays only)

// Same jobs as vercel.json + .github/workflows.
export const JOBS = [
  { name: 'send-queue', path: '/api/cron/send-queue?reason=laptop', everyMin: 1 },
  { name: 'recruiter-send', path: '/api/cron/recruiter-send?reason=laptop', everyMin: 1 },
  { name: 'gmail-sync', path: '/api/cron/gmail-sync', everyMin: 15 },
  { name: 'bounce-scan', path: '/api/cron/bounce-scan', everyMin: 15 },
  { name: 'reply-scan', path: '/api/cron/reply-scan', everyMin: 10 },
  { name: 'follow-ups', path: '/api/cron/follow-ups', everyMin: 15 },
  { name: 'sheets-sync', path: '/api/cron/sheets-sync', everyMin: 15 },
  // Placement Reports: every connected placement sheet is read again (the report's data and its daily history).
  { name: 'placement-reports', path: '/api/cron/placement-reports', everyMin: 30 },
  { name: 'scheduled-send', path: '/api/cron/scheduled-send', dailyAt: [0, 0] },
  { name: 'scheduled-replies', path: '/api/cron/scheduled-replies', dailyAt: [0, 0] },
  // The 8 PM IST daily report (Mon–Fri; the route skips weekends and anything already sent).
  { name: 'daily-digest', path: '/api/cron/daily-digest', dailyAt: [14, 35] },
  { name: 'sla-check', path: '/api/cron/sla-check', dailyAt: [8, 0] },
  { name: 'signing-reminders', path: '/api/cron/signing-reminders', dailyAt: [9, 0] },
  { name: 'weekly-report', path: '/api/cron/weekly-report', dailyAt: [3, 30], weekday: 1 },
  // Old notifications / audit entries / sessions out, free-plan size warning (2 AM IST).
  { name: 'housekeeping', path: '/api/cron/housekeeping', dailyAt: [20, 30] },
  // Dashboard audit package E: the deliverability digest and the exceptions report. Each does its work once per IST day however often it is
  // called and tries again on the next call when nothing could be sent, so they are called every 30 minutes through the morning only,
  // 08:30-14:15 IST (the pg_cron timers of scripts/pg-cron/pkg-e-jobs.sql, which cannot run while Supabase is paused). The window ends a few
  // minutes after the last slot so that a late tick cannot skip it.
  { name: 'deliverability-digest', path: '/api/cron/deliverability-digest', everyMin: 30, windowUtc: [[3, 0], [8, 35]] },
  { name: 'exceptions-report', path: '/api/cron/exceptions-report', everyMin: 30, windowUtc: [[3, 15], [8, 50]] },
];

// A daily job missed while the laptop was off still runs when it is back, unless it is more than this late
// (a digest arriving in the evening helps nobody).
export const DAILY_CATCH_UP_MS = 12 * 3600_000;

/** The most recent time this daily/weekly job was due, at or before `now`. */
export function lastDue(job, now) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), job.dailyAt[0], job.dailyAt[1]));
  while (d > now || (job.weekday !== undefined && d.getUTCDay() !== job.weekday)) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

/** True when `nowMs` is inside the job's daily window (a job without one is always inside). */
export function inWindow(job, nowMs) {
  if (!job.windowUtc) return true;
  const d = new Date(nowMs);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  const [[fromH, fromM], [toH, toM]] = job.windowUtc;
  return minute >= fromH * 60 + fromM && minute <= toH * 60 + toM;
}

/** Should the job run now? `last` is when it last started (ms, or undefined), `now` is in ms. */
export function isDue(job, last, now) {
  if (job.everyMin) return inWindow(job, now) && (!last || now - last >= job.everyMin * 60_000 - 5_000);
  const due = lastDue(job, new Date(now));
  if (last && last >= due.getTime()) return false;
  return now - due.getTime() <= DAILY_CATCH_UP_MS;
}
