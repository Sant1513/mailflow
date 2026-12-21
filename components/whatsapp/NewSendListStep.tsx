'use client';

import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, Upload, X } from 'lucide-react';
import { plural } from '@/lib/whatsapp/client';
import {
  MAX_ROWS,
  campaignOfRow,
  campaignsUsedBy,
  columnsNeeded,
  downloadTextFile,
  matchColumns,
  sampleCsv,
  sampleFileName,
  templateOf,
  type CampaignItem,
  type ParsedList,
} from '@/components/whatsapp/NewSendParse';

export type ListTab = 'paste' | 'upload';

const CHIP = 'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs';

/** Step 2: the people. Paste rows copied from a sheet, or upload a CSV; then which columns were found. */
export function NewSendListStep({ tab, onTab, pasteText, onPasteText, uploadName, uploadError, onFile, onClearUpload, list, campaigns, chosen }: {
  tab: ListTab;
  onTab: (t: ListTab) => void;
  pasteText: string;
  onPasteText: (text: string) => void;
  uploadName: string | null;
  uploadError: string | null;
  onFile: (file: File) => void;
  onClearUpload: () => void;
  list: ParsedList;
  campaigns: CampaignItem[];
  /** The campaign id, 'mixed', or null when none is picked yet. */
  chosen: string | null;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const mixed = chosen === 'mixed';
  const single = mixed ? null : campaigns.find((c) => c.id === chosen) ?? null;
  const haveRows = list.rows.length > 0;

  const needs = useMemo(() => {
    const scope = mixed ? (haveRows ? campaignsUsedBy(list.rows, campaigns) : campaigns) : single ? [single] : [];
    return columnsNeeded(scope, mixed);
  }, [mixed, haveRows, list.rows, campaigns, single]);
  const match = useMemo(() => (list.headers.length ? matchColumns(list.headers, needs) : null), [list.headers, needs]);

  // Mixed lists: rows whose Template column names no campaign (the table says it row by row; here it is said once).
  const unknownTemplates = useMemo(() => {
    if (!mixed || !haveRows) return { names: [] as string[], empty: 0 };
    const names = new Set<string>();
    let empty = 0;
    for (const r of list.rows) {
      const t = templateOf(r);
      if (!t) empty += 1;
      else if (!campaignOfRow(r, campaigns)) names.add(t);
    }
    return { names: [...names], empty };
  }, [mixed, haveRows, list.rows, campaigns]);

  const takeFile = (file: File | undefined) => { if (file) onFile(file); };

  return (
    <div className="space-y-4">
      <div className="segmented" role="tablist" aria-label="How to add your people">
        {(['paste', 'upload'] as const).map((t) => {
          const on = tab === t;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              id={`newsend-tab-${t}`}
              aria-selected={on}
              aria-controls={`newsend-panel-${t}`}
              onClick={() => onTab(t)}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${on ? 'bg-ink text-ink-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {t === 'paste' ? 'Paste' : 'Upload CSV'}
            </button>
          );
        })}
      </div>

      {tab === 'paste' ? (
        <div id="newsend-panel-paste" role="tabpanel" aria-labelledby="newsend-tab-paste">
          <label htmlFor="newsend-paste" className="mb-1 block text-xs font-medium text-muted-foreground">Copy the cells in your sheet, including the first row with the column names, and paste them here (Ctrl+V)</label>
          <textarea
            id="newsend-paste"
            value={pasteText}
            onChange={(e) => onPasteText(e.target.value)}
            rows={6}
            spellCheck={false}
            placeholder={'Phone\tName\tCompany\n9000000001\tAsha Verma\tAcme Labs'}
            className="w-full rounded border bg-background px-2 py-1.5 font-mono text-xs"
          />
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-faint">
            <span>No Google Sheet link needed: copy the cells, paste them, done.</span>
            {pasteText && <button type="button" className="font-medium text-muted-foreground underline" onClick={() => onPasteText('')}>Clear</button>}
          </div>
        </div>
      ) : (
        <div id="newsend-panel-upload" role="tabpanel" aria-labelledby="newsend-tab-upload">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); takeFile(e.dataTransfer.files[0]); }}
            className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center ${dragging ? 'border-primary bg-primary/5' : 'border-border'}`}
          >
            <Upload className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            {uploadName ? (
              <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
                <span className="font-medium text-foreground">{uploadName}</span>
                <button type="button" onClick={onClearUpload} className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs text-muted-foreground hover:bg-elevated"><X className="h-3 w-3" aria-hidden="true" />Remove</button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Drop a CSV file here, or</p>
            )}
            <input
              ref={fileRef}
              id="newsend-file"
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
              className="sr-only"
              onChange={(e) => { takeFile(e.target.files?.[0]); e.target.value = ''; }}
            />
            <button type="button" className="btn-secondary" onClick={() => fileRef.current?.click()}>{uploadName ? 'Choose another file' : 'Choose a CSV file'}</button>
            <p className="text-xs text-faint">The first row holds the column names. Excel or Google Sheets: File, then Save or Download as CSV.</p>
          </div>
        </div>
      )}

      {uploadError && tab === 'upload' && <p role="alert" className="text-sm text-primary">{uploadError}</p>}

      {list.problem ? (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-primary/40 bg-destructive/10 px-3 py-2 text-sm text-primary">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{list.problem}</span>
        </div>
      ) : haveRows ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          <span className="font-medium text-foreground">{plural(list.rows.length, 'person', 'people')}</span> found, {plural(list.headers.length, 'column')}. One send takes at most {MAX_ROWS.toLocaleString('en-IN')} rows.
        </p>
      ) : (
        <p className="text-xs text-faint">One send takes at most {MAX_ROWS.toLocaleString('en-IN')} people. Rows are cleaned and checked before anything goes out.</p>
      )}

      {/* Which columns the campaign reads, and what the list has. */}
      <div>
        <div className="mb-1.5 text-xs font-medium text-muted-foreground">
          {mixed ? 'Columns the campaigns in your list read (from their setup)' : single ? 'Columns this campaign reads (from its setup)' : 'Columns the campaign reads'}
        </div>
        {!single && !mixed ? (
          <p className="text-xs text-faint">Pick a campaign in step 1 and I will show which columns it needs.</p>
        ) : match ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {match.found.map((f) => (
                <span key={f.label} className={`${CHIP} border-success/40 bg-success/10 text-success`} title={f.header !== f.label ? `Found as "${f.header}"` : undefined}>
                  <Check className="h-3 w-3" aria-hidden="true" />{f.label}
                </span>
              ))}
              {match.missing.map((m) => (
                <span key={m.label} className={m.fallback ? `${CHIP} border-warning/40 bg-warning/10 text-warning` : `${CHIP} border-primary/40 bg-destructive/10 text-primary`}>
                  {m.fallback ? <span aria-hidden="true">–</span> : <X className="h-3 w-3" aria-hidden="true" />}
                  {m.label}
                  <span className="sr-only">{m.fallback ? ' is missing; fixed text is used' : ' is missing'}</span>
                </span>
              ))}
            </div>
            {match.missing.some((m) => !m.fallback) && (
              <p className="mt-1.5 text-xs text-primary">
                A red column is missing from your list. Rows that need it will be skipped. Fix the first row of your sheet and add it again.
              </p>
            )}
            {match.missing.some((m) => m.fallback) && (
              <p className="mt-1.5 text-xs text-warning">A column with a dash is missing, but the campaign has fixed text for empty cells, so those rows still send.</p>
            )}
            {match.ignored.length > 0 && (
              <p className="mt-1.5 text-xs text-faint">Not used by {mixed ? 'any of these campaigns' : 'this campaign'}, so ignored: {match.ignored.join(', ')}.</p>
            )}
            {mixed && (unknownTemplates.names.length > 0 || unknownTemplates.empty > 0) && (
              <p className="mt-1.5 text-xs text-primary">
                {unknownTemplates.names.length > 0 && <>No campaign is called {unknownTemplates.names.slice(0, 3).map((n) => `"${n}"`).join(', ')}{unknownTemplates.names.length > 3 ? ' and more' : ''}. </>}
                {unknownTemplates.empty > 0 && <>{plural(unknownTemplates.empty, 'row')} {unknownTemplates.empty === 1 ? 'has' : 'have'} an empty Template cell. </>}
                Those rows will be skipped.
              </p>
            )}
          </>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {needs.map((n) => <span key={n.label} className={`${CHIP} border-border text-muted-foreground`}>{n.label}</span>)}
          </div>
        )}
      </div>

      {/* Sample sheets. */}
      <div className="text-xs">
        {single ? (
          <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => downloadTextFile(sampleFileName(single), sampleCsv(single))}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />Download a sample sheet for this campaign
          </button>
        ) : mixed ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-muted-foreground">Sample sheets:</span>
            {campaigns.map((c) => (
              <button key={c.id} type="button" className="font-medium text-foreground underline" onClick={() => downloadTextFile(sampleFileName(c), sampleCsv(c))}>{c.name}</button>
            ))}
          </div>
        ) : (
          <span className="text-faint">After you pick a campaign you can download a sample sheet for it.</span>
        )}
      </div>
    </div>
  );
}
