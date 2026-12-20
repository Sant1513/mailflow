'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

/**
 * A thin bar along the top edge that starts the moment a link is clicked and finishes when the new page has arrived, so a
 * click never looks dead while the page is on its way (over the slow public path the first byte can take a second or two).
 * It only watches clicks on ordinary same-site links; keyboard shortcuts and buttons that call router.push are not covered.
 */

/** Whether a click on this link starts a page change inside the app (pure, so it can be tested). */
export function startsNavigation(
  a: { href: string; target?: string; hasAttribute?: (name: string) => boolean },
  here: { href: string; origin: string },
  click: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean },
): boolean {
  if (click.defaultPrevented || click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (a.target && a.target !== '_self') return false;
  if (a.hasAttribute?.('download')) return false;
  let to: URL;
  try {
    to = new URL(a.href, here.href);
  } catch {
    return false;
  }
  if (to.origin !== here.origin) return false;
  const from = new URL(here.href);
  if (to.pathname === from.pathname && to.search === from.search) return false; // same page, or only a #hash
  return true;
}

const GIVE_UP_MS = 30_000;

function Bar() {
  const pathname = usePathname();
  const search = useSearchParams();
  const where = `${pathname}?${search.toString()}`;
  const [phase, setPhase] = useState<'idle' | 'running' | 'done'>('idle');
  const [armed, setArmed] = useState(false); // the bar mounts at 0 and grows on the next frame, so the width really animates
  const lastWhere = useRef(where);
  const giveUp = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      if (!startsNavigation(a, { href: window.location.href, origin: window.location.origin }, e)) return;
      setPhase('running');
      if (giveUp.current) clearTimeout(giveUp.current);
      giveUp.current = setTimeout(() => setPhase('idle'), GIVE_UP_MS);
    };
    // Capture phase: runs before the link's own handler, so the bar starts on the click itself.
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      if (giveUp.current) clearTimeout(giveUp.current);
    };
  }, []);

  // The new page has arrived: finish the bar, then hide it.
  useEffect(() => {
    if (lastWhere.current === where) return;
    lastWhere.current = where;
    if (giveUp.current) clearTimeout(giveUp.current);
    setPhase('done');
    const t = setTimeout(() => setPhase('idle'), 350);
    return () => clearTimeout(t);
  }, [where]);

  useEffect(() => {
    if (phase !== 'running') {
      setArmed(false);
      return;
    }
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setArmed(true)));
    return () => cancelAnimationFrame(id);
  }, [phase]);

  if (phase === 'idle') return null;
  return (
    <div aria-hidden="true" data-nav-progress={phase} className="pointer-events-none fixed inset-x-0 top-0 z-[400] h-[3px] print:hidden">
      <div
        className="h-full bg-primary"
        style={{
          width: phase === 'done' ? '100%' : armed ? '85%' : '0%',
          opacity: phase === 'done' ? 0 : 1,
          // Quick to 85% (feels immediate), then it simply waits there until the page arrives.
          transition: phase === 'done' ? 'width 150ms ease-out, opacity 300ms ease-out 150ms' : 'width 8s cubic-bezier(0.1, 0.8, 0.2, 1)',
          boxShadow: '0 0 8px hsl(var(--primary) / 0.6)',
        }}
      />
    </div>
  );
}

export function NavProgress() {
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}
