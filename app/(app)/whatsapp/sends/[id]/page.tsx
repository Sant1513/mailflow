import { SendDetail } from '@/components/whatsapp/SendDetail';

export const metadata = { title: 'Send · WhatsApp Sender' };

/** One send, live. The send is looked up by the component through the API, which checks that it belongs to the person's company and workspace. */
export default function WhatsAppSendPage({ params }: { params: { id: string } }) {
  return <SendDetail id={params.id} />;
}
