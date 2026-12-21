import type { ReactNode } from 'react';

/** One labelled input of the Setup page: the label above, a hint (or a problem) below. */
export function Field({ label, hint, problem, children, htmlFor }: { label: string; hint?: ReactNode; problem?: string | null; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-muted-foreground">{label}</label>
      {children}
      {problem ? <p className="mt-1 text-xs text-primary" role="alert">{problem}</p> : hint ? <p className="mt-1 text-xs text-faint">{hint}</p> : null}
    </div>
  );
}

export const INPUT = 'w-full rounded border bg-background px-2 py-1.5 text-sm';
