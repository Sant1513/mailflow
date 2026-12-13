import { getOptionalSession } from '@/lib/auth/session';
import { homeScopeOf } from '@/lib/home/scope';
import { loadExceptionsBundle } from '@/lib/home/homeData';
import { ExceptionsStrip } from '@/components/home/ExceptionsStrip';

/**
 * The exceptions strip as a drop-in for any server page (the Dashboard shows it at the top, DASH-10): it reads the session itself and
 * renders nothing if it cannot, so it can never take the page down. Use inside <Suspense> so the page does not wait for it.
 */
export async function ExceptionsLoader({ orgView }: { orgView: boolean }) {
  try {
    const session = await getOptionalSession();
    if (!session) return null;
    const scope = homeScopeOf(session, orgView && session.role === 'SUPER_ADMIN' && !session.viewingAs);
    const { exceptions } = await loadExceptionsBundle({ session, scope, now: new Date() });
    return <ExceptionsStrip list={exceptions} headingId="dash-exceptions-title" />;
  } catch (err) {
    console.error('[home] exceptions strip failed', err);
    return (
      <section className="panel p-4 text-xs text-muted-foreground" role="status">
        What needs you today could not be loaded just now. This is not an all-clear: reload in a minute.
      </section>
    );
  }
}
