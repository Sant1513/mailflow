import { getOptionalSession } from '@/lib/auth/session';
import { CampaignEditor } from '@/components/whatsapp/CampaignEditor';

export const metadata = { title: 'Campaign · WhatsApp Sender' };
export const dynamic = 'force-dynamic';

/** One WhatsApp campaign in the editor; `id` is a campaign id, or the word `new` for an empty one. */
export default async function WhatsAppCampaignPage({ params }: { params: { id: string } }) {
  const session = await getOptionalSession();
  const readOnly = !!session?.viewingAs;
  return (
    <div className="p-4 sm:p-6">
      <CampaignEditor key={params.id} id={params.id} readOnly={readOnly} />
    </div>
  );
}
