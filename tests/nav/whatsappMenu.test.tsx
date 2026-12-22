import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

/**
 * The sidebar inside WhatsApp Sender holds only WhatsApp's pages (plus Settings, and for a Super Admin Users and Audit Logs):
 * Mail's Approvals, Recruiter Bulk Send, Recruiter Follow-up, Mailbox usage and the other Super Admin pages stay in Mail, and the
 * notification bell (Mail's replies and alerts) is not shown there. Mail and Sign keep their menus exactly.
 */
const where = { path: '/whatsapp' };
vi.mock('next/navigation', () => ({
  usePathname: () => where.path,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, prefetch: () => undefined }),
}));
vi.mock('next-auth/react', () => ({ signOut: () => undefined }));
vi.mock('@/components/nav/NotificationBell', () => ({ NotificationBell: () => <span>BELL-MARKER</span> }));
vi.mock('@/components/nav/ProductSwitcher', () => ({ ProductSwitcher: () => null }));
vi.mock('@/components/theme/ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('@/components/ui/AppLink', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock('@/lib/products-client', () => ({ rememberVisit: () => undefined }));

const { AppNav } = await import('@/components/nav/AppNav');

const render = (path: string, role: string, whatsapp: boolean) => {
  where.path = path;
  return renderToString(<AppNav user={{ name: 'Test', email: 't@example.com', role }} whatsapp={whatsapp} initialProduct={path.startsWith('/whatsapp') ? 'whatsapp' : 'mail'} />);
};

const MAIL_ADMIN = ['Approvals', 'Recruiter Bulk Send', 'Recruiter Follow-up', 'Mailbox usage'];
const MAIL_SUPER = ['Company overview', 'Organisations', 'Workspaces', 'All Data', 'All Conversations', 'System Settings', 'Scheduled reports'];

describe('the menu inside WhatsApp Sender', () => {
  it('a Super Admin sees WhatsApp, Settings, Users and Audit Logs, and none of Mail’s admin pages', () => {
    const html = render('/whatsapp', 'SUPER_ADMIN', true);
    for (const shown of ['New send', 'Sends', 'Campaigns', 'Setup', 'Settings', 'Users', 'Audit Logs']) expect(html).toContain(`>${shown}<`);
    for (const hidden of [...MAIL_ADMIN, ...MAIL_SUPER]) expect(html).not.toContain(`>${hidden}<`);
    expect(html).not.toContain('>Admin<'); // the whole Admin group is gone
    expect(html).not.toContain('BELL-MARKER');
  });

  it('an Admin sees only WhatsApp’s pages and Settings (no Setup, no Admin group, no Super Admin group)', () => {
    const html = render('/whatsapp/campaigns', 'ADMIN', true);
    for (const shown of ['New send', 'Sends', 'Campaigns', 'Settings']) expect(html).toContain(`>${shown}<`);
    expect(html).not.toContain('>Setup<');
    for (const hidden of [...MAIL_ADMIN, ...MAIL_SUPER, 'Users', 'Audit Logs']) expect(html).not.toContain(`>${hidden}<`);
    expect(html).not.toContain('Super Admin');
  });
});

describe('Mail keeps its menu', () => {
  it('an Admin in Mail still sees the Admin group and the bell', () => {
    const html = render('/dashboard', 'ADMIN', true);
    for (const shown of MAIL_ADMIN) expect(html).toContain(`>${shown}<`);
    expect(html).toContain('BELL-MARKER');
  });

  it('a Super Admin in Mail still sees every Super Admin page', () => {
    const html = render('/dashboard', 'SUPER_ADMIN', true);
    for (const shown of [...MAIL_ADMIN, ...MAIL_SUPER, 'Users', 'Audit Logs']) expect(html).toContain(`>${shown}<`);
  });
});
