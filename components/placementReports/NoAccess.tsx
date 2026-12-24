import { PageHeader } from '@/components/ui/PageHeader';

/** Shown instead of a Placement Reports page for a person it is not switched on for. The API routes refuse them too. */
export function NoAccess() {
  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader eyebrow="Placement Reports" title="Not switched on for you" description="Placement Reports is a separate product with student-level data. A Super Admin turns it on for each person in Admin → Users. Ask them to switch it on for you." />
    </div>
  );
}
