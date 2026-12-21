import { Plus } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { PageHeader } from '@/components/ui/PageHeader';
import { getOptionalSession } from '@/lib/auth/session';
import { CampaignsList } from '@/components/whatsapp/CampaignsList';

export const metadata = { title: 'Campaigns · WhatsApp Sender' };
export const dynamic = 'force-dynamic';

/** WhatsApp Campaigns: the saved setups (AiSensy campaign, approved words, what fills each {{n}}) that every send picks from. */
export default async function WhatsAppCampaignsPage() {
  const session = await getOptionalSession();
  const readOnly = !!session?.viewingAs;
  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        className="!mb-0"
        eyebrow="WhatsApp Sender"
        title="WhatsApp Campaigns"
        description="Set up each message once: the AiSensy campaign it uses, its approved words, and which column of your sheet fills each {{n}}. Every send picks one of these, so keep as many as you use daily or now and then."
        actions={
          readOnly ? undefined : (
            <Link href="/whatsapp/campaigns/new" className="btn-primary">
              <Plus size={16} aria-hidden /> New campaign
            </Link>
          )
        }
      />
      <CampaignsList readOnly={readOnly} />
    </div>
  );
}
