import type { Metadata } from 'next';
import { NewSend } from '@/components/whatsapp/NewSend';

export const metadata: Metadata = { title: 'New send · WhatsApp Sender' };

/** WhatsApp Sender → New send. `?campaign=<id>` (from a campaign's Send button) picks the campaign in step 1. Access is checked by the folder's layout. */
export default function NewSendPage({ searchParams }: { searchParams: { campaign?: string | string[] } }) {
  const raw = Array.isArray(searchParams.campaign) ? searchParams.campaign[0] : searchParams.campaign;
  const campaign = raw?.trim().slice(0, 100) || null;
  return <NewSend preselectedCampaignId={campaign} />;
}
