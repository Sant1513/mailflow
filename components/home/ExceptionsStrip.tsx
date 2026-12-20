import Link from '@/components/ui/AppLink';
import { AlertTriangle, ArrowRight, CheckCircle2, Info } from 'lucide-react';
import { ageText, type ExceptionList, type HomeException } from '@/lib/home/exceptions';
import { istStamp } from '@/components/home/format';

/**
 * "What needs you today" (DASH-10, DASH-11, CAMP-06, REC-06): exceptions before averages. Each line says what is wrong, how many, how
 * old the oldest is and where to fix it; the rules are printed under the list. A rule that could not be checked says so: it is never
 * shown as "all clear".
 */
const SHOWN = 5;
const SEV_BADGE: Record<HomeException['severity'], { cls: string; text: string }> = {
  critical: { cls: 'badge-danger', text: 'Urgent' },
  warning: { cls: 'badge-warning', text: 'Needs a look' },
  info: { cls: 'badge-info', text: 'For your information' },
};

function Row({ e }: { e: HomeException }) {
  const sev = SEV_BADGE[e.severity];
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-[min(100%,16rem)] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${sev.cls}`}>{sev.text}</span>
            <h3 className="font-heading text-sm font-semibold text-foreground">{e.title}</h3>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground" title={`${e.count} matching the rule`}>
              {e.count.toLocaleString('en-IN')}
            </span>
            {e.oldestAgeHours !== null && <span className="text-[11px] text-faint">oldest {ageText(e.oldestAgeHours)}</span>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{e.summary}</p>
          {e.items.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-xs">
              {e.items.slice(0, 3).map((it, i) => (
                <li key={`${it.label}-${i}`} className="truncate">
                  <Link href={it.href} className="font-medium text-foreground hover:underline">
                    {it.label}
                  </Link>
                  <span className="text-faint"> · {it.detail}</span>
                </li>
              ))}
              {e.count > Math.min(3, e.items.length) && <li className="text-faint">and {(e.count - Math.min(3, e.items.length)).toLocaleString('en-IN')} more on the page below</li>}
            </ul>
          )}
        </div>
        <Link href={e.href} className="btn-secondary flex shrink-0 items-center gap-1 px-3 py-1.5 text-xs">
          {e.hrefLabel} <ArrowRight size={12} aria-hidden />
        </Link>
      </div>
    </li>
  );
}

export function ExceptionsStrip({ list, headingId = 'exceptions-title' }: { list: ExceptionList; headingId?: string }) {
  const shown = list.exceptions.slice(0, SHOWN);
  const rest = list.exceptions.slice(SHOWN);
  const allClear = list.exceptions.length === 0 && list.failed.length === 0;
  const rules = Array.from(new Map(list.exceptions.map((e) => [e.id, e.rule])).entries());
  return (
    <section aria-labelledby={headingId} className="panel p-4" data-testid="exceptions-strip">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="font-heading text-base font-semibold text-foreground">
          What needs you today
        </h2>
        {list.exceptions.length > 0 && <span className="badge badge-neutral">{list.exceptions.length} item{list.exceptions.length === 1 ? '' : 's'}</span>}
      </div>

      {list.failed.length > 0 && (
        <div role="status" className="mb-3 flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-foreground">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden />
          <span>
            Could not check: <strong>{list.failed.join(', ')}</strong>. This is not an all-clear for those; reload in a minute, and tell an admin if it stays.
          </span>
        </div>
      )}

      {allClear ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2 size={16} className="text-success" aria-hidden /> Nothing needs you right now. Checked {istStamp(list.generatedAt)} (India time).
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((e) => (
            <Row key={e.id} e={e} />
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">Show {rest.length} more</summary>
          <ul className="mt-2 divide-y divide-border">
            {rest.map((e) => (
              <Row key={e.id} e={e} />
            ))}
          </ul>
        </details>
      )}

      <details className="mt-3 text-xs text-muted-foreground">
        <summary className="flex cursor-pointer items-center gap-1.5 font-medium hover:text-foreground">
          <Info size={12} aria-hidden /> How this list is made
        </summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Each line counts the items that match its rule; the items named are the first rows of that same query, oldest first.</li>
          {(rules.length ? rules : []).map(([id, rule]) => (
            <li key={id}>{rule}</li>
          ))}
          <li>Things that are fine are not listed. If a check fails to run it is listed above as &quot;could not check&quot;, never as fine.</li>
        </ul>
      </details>
    </section>
  );
}
