'use client';

import { useRouter } from 'next/navigation';
import { OPEN_PRODUCTS, PRODUCTS, type Product } from '@/lib/products';
import { lastPathFor, markCurrentProduct } from '@/lib/products-client';

/** The tab label: "WhatsApp Sender" and "Placement Reports" are long for three or four tabs side by side. */
const shortName = (p: Product) => (p === 'whatsapp' ? 'WhatsApp' : p === 'reports' ? 'Reports' : PRODUCTS[p].name);

export function ProductIcon({ product, className = 'h-4 w-4' }: { product: Product; className?: string }) {
  if (product === 'mail') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
      </svg>
    );
  }
  if (product === 'reports') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M4 20V10" />
        <path d="M10 20V4" />
        <path d="M16 20v-7" />
        <path d="M21 20H3" />
      </svg>
    );
  }
  if (product === 'whatsapp') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <path d="M20 11.5a8 8 0 0 1-11.9 7L4 20l1.5-4A8 8 0 1 1 20 11.5Z" />
        <path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.2-1.8-1-.8.7a4 4 0 0 1-1.6-1.6l.7-.8-1-1.8L9 9.5Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M14.5 4.5 19.5 9.5 9 20H4v-5L14.5 4.5Z" />
      <path d="M3 22h18" />
    </svg>
  );
}

/**
 * One-click switch between the products you may open (Mail and Sign; WhatsApp Sender and Placement Reports too when they are switched on for you).
 * Switching takes you back to the last page you used in the other product, or its home page.
 */
export function ProductSwitcher({ current, compact = false, available = OPEN_PRODUCTS }: { current: Product; compact?: boolean; available?: Product[] }) {
  const router = useRouter();

  function go(product: Product) {
    if (product === current) {
      router.push(PRODUCTS[product].home);
      return;
    }
    markCurrentProduct(product);
    router.push(lastPathFor(product));
  }

  const three = available.length >= 3;
  // Four tabs sit two by two in the sidebar and in one row of icons on the phone bar.
  const cols = available.length >= 4 ? (compact ? 'grid-cols-4' : 'grid-cols-2') : three ? 'grid-cols-3' : 'grid-cols-2';
  return (
    <div
      role="tablist"
      aria-label="Product"
      className={`grid gap-1 rounded-lg border border-border bg-background p-1 ${cols} ${compact ? 'text-xs' : 'text-sm'}`}
    >
      {available.map((product) => {
        const active = product === current;
        return (
          <button
            key={product}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => go(product)}
            title={active ? `${PRODUCTS[product].name} home` : `Switch to ${PRODUCTS[product].name}`}
            className={`flex items-center justify-center rounded-md font-medium transition ${three && !compact ? 'flex-col gap-0.5 px-1 py-1.5 text-[11px] leading-tight' : 'gap-1.5'} ${compact ? 'px-2 py-1' : three ? '' : 'px-2 py-1.5'} ${
              active ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-elevated hover:text-foreground'
            }`}
          >
            <ProductIcon product={product} className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
            {/* On the phone bar, three tabs show the icon only (the name is the tooltip and the screen-reader label). */}
            {three && compact ? <span className="sr-only">{PRODUCTS[product].name}</span> : <span className="text-center">{three ? shortName(product) : PRODUCTS[product].name}</span>}
          </button>
        );
      })}
    </div>
  );
}
