import { getOptionalSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { hasWhatsAppAccess } from '@/lib/whatsapp/access';
import { NoAccess } from '@/components/whatsapp/NoAccess';

/** Every WhatsApp Sender page passes through here: the product is only for people a Super Admin switched it on for. */
export default async function WhatsAppLayout({ children }: { children: React.ReactNode }) {
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  if (!(await hasWhatsAppAccess(session))) return <NoAccess />;
  return <>{children}</>;
}
