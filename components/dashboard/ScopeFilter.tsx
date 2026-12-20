'use client';

import Link from '@/components/ui/AppLink';
import { motion } from 'framer-motion';
import { usePathname, useSearchParams } from 'next/navigation';

const OPTIONS = [
  { label: 'My workspace', org: false },
  { label: 'Whole organization', org: true },
];

/**
 * Super Admin only: "My workspace" / "Whole organization" as a segmented pill. The choice lives in the
 * address (?scope=org), so it survives the period filter and can be shared as a link.
 */
export function ScopeFilter({ orgView }: { orgView: boolean }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function href(org: boolean) {
    const params = new URLSearchParams(searchParams.toString());
    if (org) params.set('scope', 'org');
    else params.delete('scope');
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }

  return (
    <div className="segmented" role="group" aria-label="Scope">
      {OPTIONS.map((o) => {
        const on = orgView === o.org;
        return (
          <Link
            key={o.label}
            href={href(o.org)}
            scroll={false}
            aria-current={on ? 'true' : undefined}
            className={`relative rounded-full px-3 py-1 text-xs font-semibold ${on ? 'text-ink-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {on && <motion.span layoutId="scope-filter-pill" className="absolute inset-0 rounded-full bg-ink" transition={{ type: 'spring', stiffness: 480, damping: 36 }} />}
            <span className="relative">{o.label}</span>
          </Link>
        );
      })}
    </div>
  );
}
