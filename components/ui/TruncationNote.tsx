import { fmtNumber } from '@/lib/format';

/** "Showing the latest 100 of 240" under a list that is capped; renders nothing when the whole list is shown (CAMP-17, REC-15). */
export function TruncationNote({ shown, total, what = 'items' }: { shown: number; total: number | undefined; what?: string }) {
  if (total === undefined || total <= shown) return null;
  return (
    <p className="text-xs text-muted-foreground" role="note">
      Showing the latest {fmtNumber(shown)} of {fmtNumber(total)} {what}. Older ones are not listed here.
    </p>
  );
}
