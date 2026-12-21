'use client';

import type { CampaignParam, ParamFormat, OnEmpty } from '@/lib/whatsapp/values';
import { problemsForSlot } from '@/components/whatsapp/CampaignForm';
import { Field, INPUT } from '@/components/whatsapp/CampaignShared';

const FORMATS: Array<{ value: ParamFormat; label: string }> = [
  { value: 'asTyped', label: 'As typed' },
  { value: 'title', label: 'Title Case' },
  { value: 'upper', label: 'UPPER CASE' },
  { value: 'url', label: 'Link (must start with http)' },
];

/** Step 3 of the editor: one block for each {{n}} in the text, saying which sheet column fills it and how. */
export function CampaignParamsTable({ bodyText, params, problems, onChange }: { bodyText: string; params: CampaignParam[]; problems: string[]; onChange: (n: number, patch: Partial<CampaignParam>) => void }) {
  const todo = params.filter((p) => !p.col.trim()).length;
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">
        One block for each {'{{n}}'} found in the text. For each one, say <b className="text-foreground">which column of your sheet or CSV</b> fills it, and how. The phone number is always read from a column called <b className="text-foreground">Phone</b> (also Mobile, WhatsApp or Number), so it is not one of these.
      </p>
      {params.length === 0 ? (
        <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Paste the approved text above. A block appears here for every {'{{1}}'}, {'{{2}}'}… it contains.</div>
      ) : (
        <div className="space-y-3">
          {params.map((p) => (
            <Slot key={p.n} p={p} problems={problemsForSlot(problems, bodyText, p.n)} onChange={(patch) => onChange(p.n, patch)} />
          ))}
        </div>
      )}
      <p className={`mt-2 text-xs ${todo ? '' : 'text-faint'}`} style={todo ? { color: 'hsl(var(--warning-text))' } : undefined}>
        {todo ? `${todo} ${todo > 1 ? 'slots have' : 'slot has'} no column yet. ` : params.length ? 'Every slot has a column. ' : ''}
        Numbers must run 1, 2, 3 … with no gaps, as WhatsApp requires.
      </p>
    </div>
  );
}

function Slot({ p, problems, onChange }: { p: CampaignParam; problems: string[]; onChange: (patch: Partial<CampaignParam>) => void }) {
  const id = (k: string) => `slot-${p.n}-${k}`;
  return (
    <div className={`rounded-lg border bg-card p-3 ${problems.length ? 'border-warning/60' : ''}`} data-slot={p.n}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">{`{{${p.n}}}`}</span>
        <span className="text-xs text-faint">{p.col.trim() ? `filled from the “${p.col.trim()}” column` : 'pick a column'}</span>
      </div>
      {problems.length ? (
        <ul className="mb-2 list-disc pl-5 text-xs" style={{ color: 'hsl(var(--warning-text))' }} role="alert">
          {problems.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <div>
          <Field label="Column in your sheet" htmlFor={id('col')}>
            <input id={id('col')} className={INPUT} value={p.col} maxLength={60} placeholder="e.g. Name" onChange={(e) => onChange({ col: e.target.value })} />
          </Field>
          <input className={`${INPUT} mt-1 !text-xs`} value={p.alias} maxLength={200} placeholder="also accept these names (optional)" aria-label={`Other column names accepted for {{${p.n}}}, separated by commas`} onChange={(e) => onChange({ alias: e.target.value })} />
        </div>
        <Field label="Shown as (in the check table)" htmlFor={id('label')}>
          <input id={id('label')} className={INPUT} value={p.label} maxLength={40} placeholder="e.g. Name" onChange={(e) => onChange({ label: e.target.value })} />
        </Field>
        <Field label="Format" htmlFor={id('fmt')}>
          <select id={id('fmt')} className={INPUT} value={p.fmt} onChange={(e) => onChange({ fmt: e.target.value as ParamFormat })}>
            {FORMATS.map((f) => (
              <option key={f.value} value={f.value}>{f.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Text before the value" htmlFor={id('prefix')} hint="Spaces at the end count, so “From - ” keeps its space.">
          <input id={id('prefix')} className={INPUT} value={p.prefix} maxLength={100} placeholder="e.g. New Opportunity from - " onChange={(e) => onChange({ prefix: e.target.value })} />
        </Field>
        <div>
          <Field label="If the cell is empty" htmlFor={id('onEmpty')}>
            <select id={id('onEmpty')} className={INPUT} value={p.onEmpty} onChange={(e) => onChange({ onEmpty: e.target.value as OnEmpty })}>
              <option value="block">Skip the person (recommended)</option>
              <option value="text">Send this text instead</option>
            </select>
          </Field>
          {p.onEmpty === 'text' ? <input className={`${INPUT} mt-1`} value={p.fallback} maxLength={100} placeholder="e.g. open" aria-label={`Text to send for {{${p.n}}} when the cell is empty`} onChange={(e) => onChange({ fallback: e.target.value })} /> : null}
        </div>
        <Field label="Example (for the preview)" htmlFor={id('example')}>
          <input id={id('example')} className={INPUT} value={p.example} maxLength={200} placeholder="a sample value" onChange={(e) => onChange({ example: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}
