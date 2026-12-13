import type { ReactNode } from 'react';

/**
 * A visible, dated "definition changed" note under a number whose meaning was changed by the dashboard audit
 * (roadmap rule 5: every change of a displayed number ships with one). Plain server-renderable markup.
 */
export function DefinitionNote({ changed, children, className = '' }: { /** When it changed, e.g. "14 Dec 2026". */ changed: string; children: ReactNode; className?: string }) {
  return (
    <p className={`mt-2 rounded-lg border border-border-subtle bg-muted/50 px-3 py-2 text-xs text-muted-foreground ${className}`} data-definition-note>
      <span className="font-medium text-foreground">Definition changed {changed}.</span> {children}
    </p>
  );
}
