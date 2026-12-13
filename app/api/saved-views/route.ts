import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { requireSession } from '@/lib/auth/session';
import { requireCanWrite } from '@/lib/permissions/workspace';
import { withErrorHandling } from '@/lib/api/respond';
import { addView, getViews, removeView, validateNewView, writeViews } from '@/lib/home/savedViews';

/**
 * A person's saved filter views for the dashboard pages (lib/home/savedViews.ts).
 *   GET                 the signed-in person's views
 *   POST {name,path,query}   save (a view with the same name on the same page is replaced)
 *   DELETE ?id=…        remove one
 * Always the signed-in person's own list; the owner is never taken from the request. "View as" is read-only, like every write.
 */
export const dynamic = 'force-dynamic';

export const GET = withErrorHandling(async () => {
  const session = await requireSession();
  return NextResponse.json({ views: await getViews(session.organizationId, session.userId) }, { headers: { 'Cache-Control': 'no-store' } });
});

export const POST = withErrorHandling(async (req) => {
  const session = await requireSession();
  requireCanWrite(session);
  const body = await req.json().catch(() => null);
  const checked = validateNewView((body ?? {}) as Record<string, unknown>);
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
  const current = await getViews(session.organizationId, session.userId);
  const next = addView(current, checked.view, `v_${randomUUID().slice(0, 12)}`, new Date());
  if (!next.ok) return NextResponse.json({ error: next.error }, { status: 400 });
  await writeViews(session.organizationId, session.userId, next.views);
  return NextResponse.json({ views: next.views }, { headers: { 'Cache-Control': 'no-store' } });
});

export const DELETE = withErrorHandling(async (req) => {
  const session = await requireSession();
  requireCanWrite(session);
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return NextResponse.json({ error: 'Not a valid view.' }, { status: 400 });
  const current = await getViews(session.organizationId, session.userId);
  const next = removeView(current, id);
  if (next.length !== current.length) await writeViews(session.organizationId, session.userId, next);
  return NextResponse.json({ views: next }, { headers: { 'Cache-Control': 'no-store' } });
});
