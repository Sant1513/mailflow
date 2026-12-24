import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { SwRegistration } from '@/components/pwa/SwRegistration';
import { InstallPrompt } from '@/components/pwa/InstallPrompt';
import { CURRENT_PRODUCT_COOKIE, isProduct } from '@/lib/products';
import { getOptionalSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db/client';
import { AppNav } from '@/components/nav/AppNav';
import { TopBar } from '@/components/nav/TopBar';
import { ViewAsBanner } from '@/components/nav/ViewAsBanner';
import { KeyboardShortcuts } from '@/components/nav/KeyboardShortcuts';
import { RouteTitle } from '@/components/nav/RouteTitle';
import { NavProgress } from '@/components/nav/NavProgress';
import { MotionProvider, PageTransition } from '@/components/motion/Motion';
import { Role } from '@prisma/client';
import { reviewScope } from '@/lib/permissions/reviewer';
import { hasWhatsAppAccess } from '@/lib/whatsapp/access';
import { hasPlacementReportsAccess } from '@/lib/placementReports/access';
import { orgAccessFor, platformContacts } from '@/lib/orgs/status';
import { OrgGate, type OrgGateInfo } from '@/components/org/OrgGate';
import '../print.css';
import { SeasonShell } from '@/components/season/SeasonShell'; // season: the festive looks, 20 Dec 2026 to 4 Jan 2027

// The installable-app bits live here, not in the root layout: see the note in app/layout.tsx.
export const metadata: Metadata = {
  manifest: '/manifest.json',
  appleWebApp: { capable: true, title: 'MailFlow', statusBarStyle: 'black-translucent' },
};

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Resolved server-side, including any §9 "view as" scope, so the banner
  // is driven by the same session every page and API route sees.
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  if (session.status === 'PENDING') redirect('/pending');

  // The organisation's access (docs/org-lifecycle.md): a renewal banner while it is ending, the lock screen once it has ended.
  // Super Admins and people with no organisation are never locked.
  const org = session.role === Role.SUPER_ADMIN ? null : await orgAccessFor(session.orgUnitId);
  const orgInfo: OrgGateInfo | null =
    org && org.message && org.access.state !== 'ACTIVE'
      ? { orgId: org.unit.id, orgName: org.unit.name, state: org.access.state, lock: org.access.lock, level: org.access.level, daysLeft: org.access.daysLeft, title: org.message.title, body: org.message.body }
      : null;
  const contacts = orgInfo && orgInfo.lock !== 'none' ? await platformContacts(session.organizationId) : [];

  // Badge for reviewers: how many campaigns await a decision in their scope.
  let pendingApprovals = 0;
  if (session.role === Role.SUPER_ADMIN || session.role === Role.ADMIN) {
    pendingApprovals = await prisma.campaign.count({ where: { status: 'PENDING_APPROVAL', ...(await reviewScope(session)) } });
  }

  // WhatsApp Sender is a third product only for people a Super Admin switched it on for (the pages and API check again).
  const whatsapp = await hasWhatsAppAccess(session);
  // Placement Reports works the same way: a separate product, switched on per person.
  const reports = await hasPlacementReportsAccess(session);
  const savedProduct = cookies().get(CURRENT_PRODUCT_COOKIE)?.value;
  const lastProduct = (savedProduct === 'whatsapp' && !whatsapp) || (savedProduct === 'reports' && !reports) ? 'mail' : savedProduct;
  const user = { name: session.name, email: session.email, image: null, role: session.role };

  return (
    <MotionProvider>
      <SeasonShell /> {/* season: renders nothing outside the festive days */}
      {/* On desktop only the page column scrolls (never the browser page behind it). */}
      <div className="print-shell flex min-h-dvh flex-col lg:h-dvh lg:flex-row lg:overflow-hidden">
        {/* First stop in the tab order: jumps past the sidebar and top bar (the dashboard's first number was the 46th Tab stop, VIS-14). */}
        <a href="#main-content" className="sr-only z-[200] rounded-full bg-card px-4 py-2 text-sm font-medium text-foreground shadow-card focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
          Skip to content
        </a>
        <RouteTitle />
        <NavProgress />
        <KeyboardShortcuts whatsapp={whatsapp} reports={reports} />
        <AppNav user={user} pendingApprovals={pendingApprovals} initialProduct={isProduct(lastProduct) ? lastProduct : 'mail'} whatsapp={whatsapp} reports={reports} />
        {/* The page column scrolls on its own (lg) so the floating sidebar and top bar stay put. */}
        <div className="flex min-w-0 flex-1 flex-col lg:h-dvh lg:overflow-y-auto" id="app-scroll">
          <TopBar user={user} whatsapp={whatsapp} reports={reports} />
          {session.viewingAs && (
            <div className="lg:px-3 lg:pt-3">
              <ViewAsBanner viewingAs={session.viewingAs} />
            </div>
          )}
          {/* Pages that want a full-height layout use h-full inside this box. `relative` makes this the
              containing block for absolutely positioned bits (sr-only labels, hidden file inputs) so
              they stay inside the column instead of stretching the browser page and leaving a blank
              scroll area below the content. */}
          <main id="main-content" tabIndex={-1} className="relative min-h-0 flex-1 overflow-x-hidden focus:outline-none">
            <OrgGate info={orgInfo} role={session.role} contacts={contacts}>
              <PageTransition>{children}</PageTransition>
            </OrgGate>
          </main>
        </div>
      </div>
      <SwRegistration />
      <InstallPrompt />
    </MotionProvider>
  );
}
