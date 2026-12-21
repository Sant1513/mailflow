import { SendsList } from '@/components/whatsapp/SendsList';

export const metadata = { title: 'Sends · WhatsApp Sender' };

/** WhatsApp Sender home: every send under its name, plus the number look-up. */
export default function WhatsAppSendsPage() {
  return <SendsList />;
}
