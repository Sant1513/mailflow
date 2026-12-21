import { getOptionalSession } from '@/lib/auth/session';
import { SetupPanel } from '@/components/whatsapp/SetupPanel';

export const metadata = { title: 'Setup · WhatsApp Sender' };
export const dynamic = 'force-dynamic';

/** AiSensy key, rates, delivery results and the opted-out list. Super Admin only: anybody else gets a short "ask a Super Admin" panel (the API refuses them too). */
export default async function WhatsAppSetupPage() {
  const session = await getOptionalSession();
  return <SetupPanel isSuperAdmin={session?.role === 'SUPER_ADMIN'} />;
}
