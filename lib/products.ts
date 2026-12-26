/**
 * MailFlow ships four products behind one sign-in: Mail (campaigns, inbox,
 * contacts…), Sign (e-signature), WhatsApp Sender (named WhatsApp sends from
 * saved campaigns) and Placement Reports (dashboards built from the placement sheets). The last two are only for
 * people a Super Admin switched them on for. This module is the single source of
 * truth for which routes belong to which product. Shared pages (settings,
 * approvals, admin) belong to neither and keep whichever product you came from.
 */

export type Product = 'mail' | 'sign' | 'whatsapp' | 'reports';

export const PRODUCTS: Record<Product, { name: string; home: string; tagline: string }> = {
  mail: {
    name: 'Mail',
    home: '/dashboard',
    tagline: 'Campaigns, inbox, contacts and automations',
  },
  sign: {
    name: 'Sign',
    home: '/documents',
    tagline: 'Send documents for e-signature, one-off or in bulk',
  },
  whatsapp: {
    name: 'WhatsApp Sender',
    home: '/whatsapp',
    tagline: 'Named WhatsApp sends from saved campaigns, with checks and results',
  },
  reports: {
    name: 'Placement Reports',
    home: '/placement-reports/etl-rca',
    tagline: 'Placement dashboards built from the placement sheets',
  },
};

/**
 * The products everybody has. WhatsApp Sender (lib/whatsapp/access.ts) and Placement Reports (lib/placementReports/access.ts) are added
 * only for people they are switched on for.
 */
export const OPEN_PRODUCTS: Product[] = ['mail', 'sign'];

/** The products switched on per person by a Super Admin. Their menus leave out Mail's admin pages. */
export const GATED_PRODUCTS: Product[] = ['whatsapp', 'reports'];
export const isGatedProduct = (product: Product): boolean => GATED_PRODUCTS.includes(product);

/** What one person has switched on. A plain boolean still means WhatsApp Sender alone, as before. */
export interface ProductAccess {
  whatsapp?: boolean;
  reports?: boolean;
}

/** The products one person may open. Pages and API routes check the same rule on the server: a hidden tab is not protection. */
export function productsFor(access: boolean | ProductAccess): Product[] {
  const a: ProductAccess = typeof access === 'boolean' ? { whatsapp: access } : access;
  return [...OPEN_PRODUCTS, ...(a.whatsapp ? (['whatsapp'] as Product[]) : []), ...(a.reports ? (['reports'] as Product[]) : [])];
}

/** Whether this person may see a product's menu (a gated product only when it is switched on for them). */
export function canOpenProduct(product: Product, access: ProductAccess): boolean {
  if (product === 'whatsapp') return !!access.whatsapp;
  if (product === 'reports') return !!access.reports;
  return true;
}

export interface NavItem {
  href: string;
  label: string;
}

export const MAIL_NAV: NavItem[] = [
  { href: '/quick-send', label: 'Quick Send' },
  { href: '/quick-send-follow-up', label: 'Quick Send Follow-up' },
  { href: '/home', label: 'Home' },
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/inbox', label: 'Inbox' },
  { href: '/data', label: 'Data' },
  { href: '/contacts', label: 'Contacts' },
  { href: '/campaigns', label: 'Campaigns' },
  { href: '/templates', label: 'Templates' },
  { href: '/documents/library', label: 'PDF Library' },
  { href: '/automations', label: 'Automations' },
  { href: '/batches', label: 'Batches' },
  { href: '/suppressions', label: 'Suppressions' },
  { href: '/deliverability', label: 'Deliverability' },
  { href: '/deliverability-health', label: 'Deliverability & Health' },
  { href: '/performance', label: 'Performance' },
  { href: '/reports', label: 'Reports' },
  { href: '/history', label: 'History' },
];

export const SIGN_NAV: NavItem[] = [
  { href: '/documents', label: 'Documents' },
  { href: '/documents/new', label: 'New Request' },
  { href: '/documents/bulk', label: 'Bulk Send' },
  { href: '/documents/templates', label: 'Templates' },
  { href: '/documents/analytics', label: 'Analytics' },
];

export const WHATSAPP_NAV: NavItem[] = [
  { href: '/whatsapp/send', label: 'New send' },
  { href: '/whatsapp', label: 'Sends' },
  { href: '/whatsapp/campaigns', label: 'Campaigns' },
  { href: '/whatsapp/setup', label: 'Setup' },
];

/** Setup holds the key and the rates: only a Super Admin sees it in the menu (the page and its API check again). */
export const WHATSAPP_SUPER_ADMIN_ONLY = new Set(['/whatsapp/setup']);

/** One item per report (lib/placementReports/reports.ts); Data is where a Super Admin connects each report to its Google Sheet. */
export const REPORTS_NAV: NavItem[] = [
  { href: '/placement-reports/etl-rca', label: 'ETL RCA' },
  { href: '/placement-reports/placement-outcomes', label: 'Placement Outcomes' },
  { href: '/placement-reports/data', label: 'Data' },
];

/** Only a Super Admin connects and loads report data: the menu hides the page from everyone else (the page and its API check again). */
export const REPORTS_SUPER_ADMIN_ONLY = new Set(['/placement-reports/data']);

/** Every menu item only a Super Admin sees, across products. */
export const SUPER_ADMIN_ONLY_HREFS = new Set([...WHATSAPP_SUPER_ADMIN_ONLY, ...REPORTS_SUPER_ADMIN_ONLY]);

export const PRODUCT_NAV: Record<Product, NavItem[]> = { mail: MAIL_NAV, sign: SIGN_NAV, whatsapp: WHATSAPP_NAV, reports: REPORTS_NAV };

/**
 * Inside WhatsApp Sender (and Placement Reports) the menu holds only what belongs to it. Mail's admin pages (approvals, recruiter sends, mailbox usage) and most
 * Super Admin pages (company overview, workspaces, all data, all conversations, system settings...) are about email and stay in Mail.
 * Two Super Admin pages are kept because they run these products too: Users (who has it switched on) and Audit Logs (who did what).
 */
export const WHATSAPP_ADMIN_HREFS = new Set(['/admin/users', '/admin/audit-logs']);

/** Whether Mail's reviewer pages (Approvals, Recruiter Bulk Send, Recruiter Follow-up, Mailbox usage) show in this product's menu. */
export const showsReviewerItems = (product: Product): boolean => !isGatedProduct(product);

/** The Super Admin pages this product's menu shows. */
export function superAdminItemsFor<T extends { href: string }>(product: Product, items: T[]): T[] {
  return isGatedProduct(product) ? items.filter((i) => WHATSAPP_ADMIN_HREFS.has(i.href)) : items;
}

const MAIL_PREFIXES = [
  '/quick-send', '/quick-send-follow-up', '/home', '/dashboard', '/inbox', '/data', '/contacts', '/campaigns', '/templates',
  '/automations', '/batches', '/suppressions', '/deliverability', '/deliverability-health', '/recruiter-send', '/recruiter-follow-up', '/mailbox-usage', '/reply-labels', '/performance', '/reports', '/history',
];

const SIGN_DOCUMENT_SECTIONS = new Set(['new', 'bulk', 'templates', 'analytics']);

function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** The product a route belongs to, or null for shared pages. */
export function productForPath(pathname: string | null | undefined): Product | null {
  if (!pathname) return null;
  const path = pathname.split(/[?#]/)[0]!.replace(/\/+$/, '') || '/';
  if (underPrefix(path, '/whatsapp')) return 'whatsapp';
  if (underPrefix(path, '/placement-reports')) return 'reports';
  if (path === '/documents') return 'sign';
  if (path.startsWith('/documents/')) {
    // /documents/library and /documents/<pdf id> are the campaign PDF tools (Mail);
    // the named sections are e-signature (Sign).
    const section = path.split('/')[2]!;
    return SIGN_DOCUMENT_SECTIONS.has(section) ? 'sign' : 'mail';
  }
  return MAIL_PREFIXES.some((p) => underPrefix(path, p)) ? 'mail' : null;
}

export function isProduct(value: unknown): value is Product {
  return value === 'mail' || value === 'sign' || value === 'whatsapp' || value === 'reports';
}

/** The nav item for the current page: the longest href that contains it. */
export function activeNavHref(pathname: string | null | undefined, items: NavItem[]): string | null {
  if (!pathname) return null;
  let best: string | null = null;
  for (const item of items) {
    if (underPrefix(pathname, item.href) && (!best || item.href.length > best.length)) best = item.href;
  }
  return best;
}

/** Safe "return to where I was" target: a same-site path inside that product. */
export function safeProductPath(product: Product, candidate: string | null | undefined): string {
  if (candidate && candidate.startsWith('/') && !candidate.startsWith('//') && productForPath(candidate) === product) {
    return candidate;
  }
  return PRODUCTS[product].home;
}

// Cookie names (read on the server for redirects, written by the client).
export const DEFAULT_PRODUCT_COOKIE = 'mf_default_product';
export const CURRENT_PRODUCT_COOKIE = 'mf_product';
