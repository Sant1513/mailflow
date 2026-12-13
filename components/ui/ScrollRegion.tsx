'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A sideways-scrolling box for a wide table (audit VIS-05, VIS-12):
 *  - it is a labelled, keyboard-focusable region (arrow keys scroll it),
 *  - it fades its right edge while there is more to the right and says "Swipe sideways" once,
 *    only when the content really is wider than the box (nothing is shown when it fits).
 * Printing shows the whole table (see app/print.css).
 */
export function ScrollRegion({
  label,
  children,
  className = '',
  hint = 'Swipe sideways to see all columns',
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
  hint?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [atEnd, setAtEnd] = useState(true);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const over = el.scrollWidth - el.clientWidth > 2;
    setOverflowing(over);
    setAtEnd(!over || el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
  }, []);

  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div className={`relative ${className}`}>
      <div ref={ref} role="region" aria-label={label} tabIndex={0} onScroll={measure} className="overflow-x-auto focus-visible:outline-none">
        {children}
      </div>
      {overflowing && !atEnd && (
        <>
          <div aria-hidden className="no-print pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-card to-transparent" />
          <p className="rt-hint no-print px-3 pb-2 pt-1 text-[11px] text-faint">{hint} →</p>
        </>
      )}
    </div>
  );
}
