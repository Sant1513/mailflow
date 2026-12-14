/**
 * A small dated note that a number on this page is now worded or counted differently (rule of the
 * dashboard work: every changed number says so on the page). It stays for `days` days after `date`
 * and then removes itself, so it never becomes permanent clutter. Renders on the server.
 */
export function DefinitionChangedNote({ date, children, days = 60, className = '' }: { date: string; children: React.ReactNode; days?: number; className?: string }) {
  const changed = new Date(`${date}T00:00:00+05:30`).getTime();
  if (Number.isFinite(changed) && Date.now() > changed + days * 86_400_000) return null;
  const shown = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return (
    <p role="note" className={`rounded-md border border-border-subtle bg-muted px-3 py-2 text-xs text-muted-foreground ${className}`}>
      <strong className="font-semibold text-foreground">Definitions changed {shown}.</strong> {children}
    </p>
  );
}
