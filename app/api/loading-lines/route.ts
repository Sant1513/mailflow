import { NextResponse } from 'next/server';
import { withErrorHandling } from '@/lib/api/respond';
import { requireSession } from '@/lib/auth/session';
import { dayKey } from '@/lib/loading/clean';
import { getDailyLines } from '@/lib/loading/daily';

/**
 * Today's fresh loading-screen lines (one AI call a day for everyone, see lib/loading/daily.ts).
 * Signed-in people only, so the AI is never reachable from outside. `empty: true` means there are none
 * (AI off or not answering): the browser keeps the built-in lines and asks again in half an hour.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const ANSWER_WITHIN_MS = 5_000;

export const GET = withErrorHandling(async () => {
  await requireSession({ allowLocked: true }); // cosmetic: the loading screen's words
  // Never keep a visitor's request open for the AI's full 30 s (or 25 s of waiting for another server's try): after a few
  // seconds answer "none yet" (the browser asks again in half an hour) and let the AI call finish in the background. A request
  // that hangs that long also made the Vercel front door give up on the server and re-check it (2026-12-20).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const daily = await Promise.race([getDailyLines(), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ANSWER_WITHIN_MS); })]);
  if (timer) clearTimeout(timer);
  const body = daily ?? { date: dayKey(), empty: true };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, max-age=300' } });
});
