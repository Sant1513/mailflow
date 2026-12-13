import { changesFor, DEFINITIONS_CHANGED_ON, type ChangePage } from '@/lib/metrics/changes';

/** A closed, dated note under a page's numbers: which of them were redefined, what they meant before and what they mean now. */
export function DefinitionChanges({ page, ids }: { page: ChangePage; ids?: string[] }) {
  const items = changesFor(page, ids);
  if (items.length === 0) return null;
  return (
    <details className="panel group px-5 py-3 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none font-medium text-foreground">
        {items.length === 1 ? 'A number on this page' : `${items.length} numbers on this page`} changed definition on {DEFINITIONS_CHANGED_ON} — see what changed
      </summary>
      <ul className="mt-3 space-y-2.5">
        {items.map((c) => (
          <li key={c.id}>
            <div className="font-medium text-foreground">{c.what}</div>
            <div><span className="text-faint">Before:</span> {c.was}</div>
            <div><span className="text-faint">Now:</span> {c.now}</div>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-faint">A change between the old and the new number on this date is the definition, not a change in your sending.</p>
    </details>
  );
}
