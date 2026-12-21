'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Download } from 'lucide-react';
import { Bubble, BodyWithValues, exampleValues } from '@/components/whatsapp/Bubble';
import { syncParams } from '@/lib/whatsapp/campaign';
import { placeholdersOf } from '@/lib/whatsapp/render';
import { fileSlug, sampleSheet, type CampaignForm } from '@/components/whatsapp/CampaignForm';
import { Section } from '@/components/whatsapp/CampaignShared';

const WARN = { color: 'hsl(var(--warning-text))' } as const;
const OK = { color: 'hsl(var(--success-text))' } as const;

/** The WhatsApp bubble with the example values filled in, so you see the message the way the person will. */
export function CampaignPreview({ form }: { form: CampaignForm }) {
  const [highlight, setHighlight] = useState(true);
  const values = useMemo(() => exampleValues(syncParams(form.bodyText, form.params)), [form.bodyText, form.params]);
  const found = useMemo(() => placeholdersOf(form.bodyText).sort((a, b) => a - b), [form.bodyText]);
  return (
    <Section title="Preview">
      <Bubble header={form.header.trim() || null} footer={form.footer.trim() || null} button={form.buttonText.trim() || null} time="6:45 PM">
        {form.bodyText.trim() ? <BodyWithValues bodyText={form.bodyText} values={values} highlight={highlight} /> : <span className="opacity-60">The approved text appears here.</span>}
      </Bubble>
      <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={highlight} onChange={(e) => setHighlight(e.target.checked)} />
        Mark the values that come from your sheet
      </label>
      <p className="mt-1 text-xs text-muted-foreground">
        Shown with the examples from step 3. {found.length ? <>Found {found.map((n) => `{{${n}}}`).join(' ')} in the text.</> : 'No {{1}} found in the text yet.'} Header, footer and button only change this picture; WhatsApp adds them itself.
      </p>
    </Section>
  );
}

/** What has to be fixed before the campaign can be saved, and what stops it from sending. */
export function CampaignChecks({ saveIssues, sendingProblems }: { saveIssues: string[]; sendingProblems: string[] }) {
  const all = saveIssues.length + sendingProblems.length;
  return (
    <Section title="Checks">
      {all === 0 ? (
        <p className="text-sm font-medium" style={OK}>Nothing stops this campaign from sending.</p>
      ) : (
        <div className="space-y-3 text-sm">
          {saveIssues.length ? (
            <div>
              <p className="font-medium" style={WARN}>To fix before saving</p>
              <ul className="ml-4 list-disc text-foreground">
                {saveIssues.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {sendingProblems.length ? (
            <div>
              <p className="font-medium" style={WARN}>Stops sending until fixed</p>
              <ul className="ml-4 list-disc text-foreground">
                {sendingProblems.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-muted-foreground">You can still save it and finish later; it just cannot send yet.</p>
            </div>
          ) : null}
        </div>
      )}
    </Section>
  );
}

/** The columns a sheet needs for this campaign, and a sample file built in the browser (one invented person). */
export function CampaignSampleSheet({ form }: { form: CampaignForm }) {
  const sheet = useMemo(() => sampleSheet(syncParams(form.bodyText, form.params), form.sheetName.trim() || null), [form.bodyText, form.params, form.sheetName]);
  function download() {
    const blob = new Blob([sheet.csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const file = `sample-${fileSlug(form.name)}.csv`;
    a.href = url;
    a.download = file;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`Downloaded ${file} (one invented person)`);
  }
  return (
    <Section title="Your sheet needs these columns">
      <div className="flex flex-wrap gap-1.5">
        {sheet.columns.map((c) => (
          <span key={c} className="rounded bg-muted px-2 py-0.5 text-xs text-foreground">{c}</span>
        ))}
      </div>
      <button type="button" onClick={download} className="btn-secondary mt-3 !px-3 !py-1.5 text-xs">
        <Download size={14} aria-hidden /> Sample sheet
      </button>
      <p className="mt-2 text-xs text-muted-foreground">A small CSV with these columns and one invented row, to see the shape your file should have.</p>
    </Section>
  );
}
