import type { SendCounts } from '@/lib/whatsapp/sends';

/** "Handed to WhatsApp" counts everything AiSensy accepted, including what was later delivered or read. */
export const handedOf = (c: SendCounts) => c.ACCEPTED + c.DELIVERED + c.READ;
export const deliveredOf = (c: SendCounts) => c.DELIVERED + c.READ;
export const waitingOf = (c: SendCounts) => c.QUEUED + c.SENDING;
/** Messages that have an answer (everything except those still waiting). */
export const doneOf = (c: SendCounts) => c.ACCEPTED + c.DELIVERED + c.READ + c.FAILED + c.SKIPPED + c.UNCERTAIN;

const pct = (n: number, total: number) => (total > 0 ? Math.max(0, Math.min(100, (n / total) * 100)) : 0);

/** A thin stacked bar of what happened to the messages of one send, with the numbers in words under it. */
export function ResultBar({ counts, total }: { counts: SendCounts; total: number }) {
  const handed = handedOf(counts);
  const delivered = deliveredOf(counts);
  const acceptedOnly = counts.ACCEPTED;
  const parts: Array<[string, number, string]> = [
    ['Delivered', delivered, 'bg-success'],
    ['Handed to WhatsApp', acceptedOnly, 'bg-info'],
    ['Failed', counts.FAILED, 'bg-destructive'],
    ['Skipped', counts.SKIPPED, 'bg-warning/50'],
    ['Check needed', counts.UNCERTAIN, 'bg-warning'],
  ];
  const label = [`${handed.toLocaleString('en-IN')} handed to WhatsApp`, delivered ? `${delivered.toLocaleString('en-IN')} delivered` : '', counts.FAILED ? `${counts.FAILED.toLocaleString('en-IN')} failed` : '', counts.SKIPPED ? `${counts.SKIPPED.toLocaleString('en-IN')} skipped` : '', counts.UNCERTAIN ? `${counts.UNCERTAIN.toLocaleString('en-IN')} check needed` : '']
    .filter(Boolean)
    .join(', ');

  return (
    <div className="min-w-[170px]" title={label}>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={label}>
        {parts.map(([name, n, cls]) => (n > 0 ? <div key={name} className={cls} style={{ width: `${pct(n, total)}%` }} /> : null))}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span>{handed.toLocaleString('en-IN')} handed</span>
        {delivered > 0 && <span className="text-foreground">{delivered.toLocaleString('en-IN')} delivered</span>}
        {counts.FAILED > 0 && <span className="text-primary">{counts.FAILED.toLocaleString('en-IN')} failed</span>}
        {counts.SKIPPED > 0 && <span>{counts.SKIPPED.toLocaleString('en-IN')} skipped</span>}
        {counts.UNCERTAIN > 0 && <span style={{ color: 'hsl(var(--warning-text))' }}>{counts.UNCERTAIN.toLocaleString('en-IN')} check needed</span>}
      </div>
    </div>
  );
}
