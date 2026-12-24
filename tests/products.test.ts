import { describe, expect, it } from 'vitest';
import {
  MAIL_NAV,
  PRODUCT_NAV,
  PRODUCTS,
  REPORTS_NAV,
  REPORTS_SUPER_ADMIN_ONLY,
  SIGN_NAV,
  SUPER_ADMIN_ONLY_HREFS,
  canOpenProduct,
  WHATSAPP_NAV,
  WHATSAPP_SUPER_ADMIN_ONLY,
  activeNavHref,
  isProduct,
  productForPath,
  productsFor,
  safeProductPath,
  showsReviewerItems,
  superAdminItemsFor,
} from '@/lib/products';

describe('which product a page belongs to', () => {
  it('puts e-signature pages in Sign', () => {
    for (const p of ['/documents', '/documents/', '/documents/new', '/documents/bulk', '/documents/bulk/abc', '/documents/bulk/new', '/documents/templates/xyz', '/documents/analytics', '/documents?status=SENT']) {
      expect(productForPath(p)).toBe('sign');
    }
  });

  it('keeps the campaign PDF tools (same /documents prefix) in Mail', () => {
    expect(productForPath('/documents/library')).toBe('mail');
    expect(productForPath('/documents/clx9pdfid123')).toBe('mail');
  });

  it('puts mail pages in Mail without catching look-alike prefixes', () => {
    for (const p of ['/dashboard', '/inbox/123', '/campaigns/abc', '/contacts/segments', '/templates/1', '/history']) {
      expect(productForPath(p)).toBe('mail');
    }
    expect(productForPath('/dashboards-x')).toBeNull();
  });

  it('treats settings, approvals and admin as shared', () => {
    for (const p of ['/settings', '/settings/sla', '/approvals', '/admin/users', '/choose', '/', null]) {
      expect(productForPath(p)).toBeNull();
    }
  });

  it('every nav item belongs to its own product', () => {
    expect(MAIL_NAV.every((i) => productForPath(i.href) === 'mail')).toBe(true);
    expect(SIGN_NAV.every((i) => productForPath(i.href) === 'sign')).toBe(true);
    expect(WHATSAPP_NAV.every((i) => productForPath(i.href) === 'whatsapp')).toBe(true);
  });

  it('puts WhatsApp Sender pages in their own product, without catching look-alikes', () => {
    for (const p of ['/whatsapp', '/whatsapp/', '/whatsapp/send', '/whatsapp/sends/abc', '/whatsapp/campaigns/new', '/whatsapp/setup', '/whatsapp?q=1']) {
      expect(productForPath(p)).toBe('whatsapp');
    }
    expect(productForPath('/whatsapp-sender')).toBeNull();
    expect(productForPath('/api/whatsapp/sends')).toBeNull();
  });

  it('the shared Mail and Sign pages did not move', () => {
    expect(productForPath('/documents/library')).toBe('mail');
    expect(productForPath('/documents/bulk')).toBe('sign');
    expect(productForPath('/recruiter-send')).toBe('mail');
  });
});

describe('the third product', () => {
  it('is called WhatsApp Sender, lives at /whatsapp, and is only offered to people it is switched on for', () => {
    expect(PRODUCTS.whatsapp).toMatchObject({ name: 'WhatsApp Sender', home: '/whatsapp' });
    expect(productsFor(false)).toEqual(['mail', 'sign']);
    expect(productsFor(true)).toEqual(['mail', 'sign', 'whatsapp']);
    expect(Object.keys(PRODUCT_NAV).sort()).toEqual(['mail', 'reports', 'sign', 'whatsapp']);
  });

  it('its menu is New send, Sends, Campaigns, Setup, and only Setup is Super Admin only', () => {
    expect(WHATSAPP_NAV.map((i) => i.label)).toEqual(['New send', 'Sends', 'Campaigns', 'Setup']);
    expect([...WHATSAPP_SUPER_ADMIN_ONLY]).toEqual(['/whatsapp/setup']);
  });

  it('highlights Sends on a send page and New send only on its own page', () => {
    expect(activeNavHref('/whatsapp/sends/abc', WHATSAPP_NAV)).toBe('/whatsapp');
    expect(activeNavHref('/whatsapp/send', WHATSAPP_NAV)).toBe('/whatsapp/send');
    expect(activeNavHref('/whatsapp/campaigns/xyz', WHATSAPP_NAV)).toBe('/whatsapp/campaigns');
    expect(activeNavHref('/whatsapp', WHATSAPP_NAV)).toBe('/whatsapp');
  });
});

describe('what the WhatsApp Sender menu leaves out', () => {
  const superAdmin = [
    { href: '/admin/organization' }, { href: '/admin/organisations' }, { href: '/admin/users' }, { href: '/admin/workspaces' }, { href: '/admin/all-data' },
    { href: '/admin/conversations' }, { href: '/admin/audit-logs' }, { href: '/admin/system-settings' }, { href: '/admin/scheduled-reports' },
  ];

  it("Mail's reviewer pages (Approvals, Recruiter Bulk Send, Recruiter Follow-up, Mailbox usage) show in Mail and Sign but not in WhatsApp Sender", () => {
    expect(showsReviewerItems('mail')).toBe(true);
    expect(showsReviewerItems('sign')).toBe(true);
    expect(showsReviewerItems('whatsapp')).toBe(false);
  });

  it('keeps only the Super Admin pages that run WhatsApp Sender there: Users and Audit Logs; Mail and Sign keep all of them', () => {
    expect(superAdminItemsFor('whatsapp', superAdmin).map((i) => i.href)).toEqual(['/admin/users', '/admin/audit-logs']);
    expect(superAdminItemsFor('mail', superAdmin)).toEqual(superAdmin);
    expect(superAdminItemsFor('sign', superAdmin)).toEqual(superAdmin);
  });
});

describe('nav highlighting', () => {
  it('highlights only the most specific item', () => {
    expect(activeNavHref('/documents/templates/abc', SIGN_NAV)).toBe('/documents/templates');
    expect(activeNavHref('/documents', SIGN_NAV)).toBe('/documents');
    expect(activeNavHref('/templates/9', MAIL_NAV)).toBe('/templates');
    expect(activeNavHref('/documents/library', MAIL_NAV)).toBe('/documents/library');
  });
});

describe('returning to the last page in a product', () => {
  it('only accepts same-site paths inside that product', () => {
    expect(safeProductPath('sign', '/documents/bulk/abc?x=1')).toBe('/documents/bulk/abc?x=1');
    expect(safeProductPath('sign', '/campaigns')).toBe('/documents');
    expect(safeProductPath('mail', '//evil.example/dashboard')).toBe('/dashboard');
    expect(safeProductPath('mail', 'https://evil.example')).toBe('/dashboard');
    expect(safeProductPath('mail', null)).toBe('/dashboard');
    expect(safeProductPath('whatsapp', '/whatsapp/sends/abc')).toBe('/whatsapp/sends/abc');
    expect(safeProductPath('whatsapp', '/dashboard')).toBe('/whatsapp');
    expect(safeProductPath('whatsapp', '//evil.example/whatsapp')).toBe('/whatsapp');
  });

  it('validates stored product names', () => {
    expect(isProduct('mail')).toBe(true);
    expect(isProduct('sign')).toBe(true);
    expect(isProduct('whatsapp')).toBe(true);
    expect(isProduct('admin')).toBe(false);
    expect(isProduct(undefined)).toBe(false);
  });
});

describe('Placement Reports, the fourth product', () => {
  it('is called Placement Reports, opens the ETL RCA report, and is only offered to people it is switched on for', () => {
    expect(PRODUCTS.reports).toMatchObject({ name: 'Placement Reports', home: '/placement-reports/etl-rca' });
    expect(productsFor({ whatsapp: false, reports: false })).toEqual(['mail', 'sign']);
    expect(productsFor({ reports: true })).toEqual(['mail', 'sign', 'reports']);
    expect(productsFor({ whatsapp: true, reports: true })).toEqual(['mail', 'sign', 'whatsapp', 'reports']);
    expect(isProduct('reports')).toBe(true);
  });

  it('its pages belong to it, without catching look-alikes or its API', () => {
    for (const p of ['/placement-reports', '/placement-reports/etl-rca', '/placement-reports/data', '/placement-reports/etl-rca?tab=bd']) expect(productForPath(p)).toBe('reports');
    expect(productForPath('/placement-reports-old')).toBeNull();
    expect(productForPath('/api/placement-reports/etl-rca/data')).toBeNull();
    expect(productForPath('/reports')).toBe('mail');
    expect(REPORTS_NAV.every((i) => productForPath(i.href) === 'reports')).toBe(true);
  });

  it('its menu is one item per report plus Data, and only Data is Super Admin only', () => {
    expect(REPORTS_NAV.map((i) => i.label)).toEqual(['ETL RCA', 'Placement Outcomes', 'Data']);
    expect([...REPORTS_SUPER_ADMIN_ONLY]).toEqual(['/placement-reports/data']);
    expect(SUPER_ADMIN_ONLY_HREFS.has('/whatsapp/setup') && SUPER_ADMIN_ONLY_HREFS.has('/placement-reports/data')).toBe(true);
  });

  it("leaves Mail's reviewer pages out and keeps only Users and Audit Logs of the Super Admin pages, like WhatsApp Sender", () => {
    expect(showsReviewerItems('reports')).toBe(false);
    expect(superAdminItemsFor('reports', [{ href: '/admin/users' }, { href: '/admin/workspaces' }, { href: '/admin/audit-logs' }]).map((i) => i.href)).toEqual(['/admin/users', '/admin/audit-logs']);
  });

  it('its menu only shows when it is switched on', () => {
    expect(canOpenProduct('reports', { reports: false })).toBe(false);
    expect(canOpenProduct('reports', { reports: true })).toBe(true);
    expect(canOpenProduct('whatsapp', { reports: true })).toBe(false);
    expect(canOpenProduct('mail', {})).toBe(true);
  });

  it('returns only to its own pages', () => {
    expect(safeProductPath('reports', '/placement-reports/etl-rca?tab=ops')).toBe('/placement-reports/etl-rca?tab=ops');
    expect(safeProductPath('reports', '/dashboard')).toBe('/placement-reports/etl-rca');
  });
});
