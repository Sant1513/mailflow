import { PageHeader } from '@/components/ui/PageHeader';

/** Shown instead of a WhatsApp Sender page for a person it is not switched on for. The API routes refuse them too. */
export function NoAccess() {
  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader eyebrow="WhatsApp Sender" title="Not switched on for you" description="WhatsApp Sender is a separate product. A Super Admin turns it on for each person in Admin → Users. Ask them to switch it on for you." />
    </div>
  );
}
