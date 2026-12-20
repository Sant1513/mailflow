'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from '@/components/ui/AppLink';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import { LoadingScreen } from '@/components/loading/LoadingScreen';
import { EmailPreview } from '@/components/email-preview/EmailPreview';
import { HealthCheckPanel, type HealthCheckResult } from '@/components/email-editor/HealthCheckPanel';
import { VariableMenu } from '@/components/email-editor/VariableMenu';
import { AiWriter } from '@/components/ai/AiWriter';
import { formatHtml } from '@/lib/templates/format';
import { PaneDivider, usePaneWidths } from '@/components/email-editor/PaneDivider';
import { VisualEditor, type VisualEditorHandle } from '@/components/email-editor/VisualEditor';
import { fmtDateTime } from '@/lib/format';

// CodeMirror touches `document` on load, so it must not be server-rendered.
const CodeEditor = dynamic(() => import('@/components/email-editor/CodeEditor').then((m) => m.CodeEditor), {
  ssr: false,
  loading: () => <div className="p-4 text-xs text-muted-foreground">Loading editor…</div>,
});

interface TemplateVersion {
  id: string;
  version: number;
  subject: string;
  html: string;
  css: string | null;
  plainText: string | null;
  variables: string[];
  createdAt: string;
}

interface TemplateDetail {
  id: string;
  name: string;
  description: string | null;
  archived: boolean;
  versions: TemplateVersion[];
}

interface DatasetOption {
  id: string;
  name: string;
}

interface ContactSearchResult {
  id: string;
  name: string | null;
  primaryEmail: string;
}

export default function TemplateEditorPage() {
  const params = useParams<{ id: string }>();
  const [template, setTemplate] = useState<TemplateDetail | null>(null);
  const [subject, setSubject] = useState('');
  const [html, setHtml] = useState('');
  const [css, setCss] = useState('');
  // Visual is where most people work (edit the email as the recipient sees it); HTML and CSS are the code behind it.
  const [tab, setTabState] = useState<'visual' | 'html' | 'css'>('visual');
  const setTab = (t: 'visual' | 'html' | 'css') => {
    setTabState(t);
    try { localStorage.setItem('mailflow.template.tab', t); } catch { /* private window */ }
  };
  useEffect(() => {
    try {
      const saved = localStorage.getItem('mailflow.template.tab');
      if (saved === 'html' || saved === 'css' || saved === 'visual') setTabState(saved);
    } catch { /* ignore */ }
  }, []);
  const visual = useRef<VisualEditorHandle>(null);
  const [previewMode, setPreviewMode] = useState<'desktop' | 'mobile'>('desktop');
  /** Exact preview width from the slider; null = follow the desktop/mobile preset. */
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  /** Which pane is visible below lg (§133). */
  const [mobilePane, setMobilePane] = useState<'settings' | 'code' | 'preview'>('code');
  const panes = usePaneWidths('mailflow.template.panes', { left: 272, right: 520 });
  const [mailbox, setMailbox] = useState<{ emailAddress: string; status: string } | null | undefined>(undefined);
  useEffect(() => {
    fetch('/api/gmail/status')
      .then((r) => (r.ok ? r.json() : { account: null }))
      .then((j) => setMailbox(j.account ?? null))
      .catch(() => setMailbox(null));
  }, []);
  const [preview, setPreview] = useState<{ subject: string; html: string; missingVariables: string[]; resolved: Record<string, string>; recordLabel: string | null } | null>(null);
  const [health, setHealth] = useState<HealthCheckResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  // "Preview as" data source (§25)
  const [datasets, setDatasets] = useState<DatasetOption[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [records, setRecords] = useState<{ id: string; label: string }[]>([]);
  const [recordId, setRecordId] = useState('');
  const [datasetColumns, setDatasetColumns] = useState<string[]>([]);

  // "Preview as contact" — mutually exclusive with dataset/record picker.
  const [contactQuery, setContactQuery] = useState('');
  const [contactResults, setContactResults] = useState<ContactSearchResult[]>([]);
  const [contactId, setContactId] = useState('');
  const [contactDropdownOpen, setContactDropdownOpen] = useState(false);

  const latest = template?.versions[0] ?? null;

  const dirty = useMemo(() => {
    if (!latest) return subject !== '' || html !== '' || css !== '';
    return subject !== latest.subject || html !== latest.html || (css || null) !== (latest.css || null);
  }, [latest, subject, html, css]);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch(`/api/templates/${params.id}`);
    if (!res.ok) {
      toast.error('Failed to load template');
      setLoading(false);
      return;
    }
    const json = await res.json();
    setTemplate(json.template);
    const v = json.template.versions[0];
    if (v) {
      setSubject(v.subject);
      setHtml(v.html);
      setCss(v.css ?? '');
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    fetch('/api/datasets')
      .then((r) => r.json())
      .then((json) => setDatasets(json.datasets ?? []));
  }, []);

  // Load records for the chosen dataset so the user can preview as a person.
  useEffect(() => {
    if (!datasetId) {
      setRecords([]);
      setRecordId('');
      setDatasetColumns([]);
      return;
    }
    fetch(`/api/datasets/${datasetId}?pageSize=50`)
      .then((r) => r.json())
      .then((json) => {
        setDatasetColumns((json.columns ?? []).map((c: any) => c.key));
        const opts = (json.records ?? []).map((rec: any) => {
          const firstText = Object.values(rec.data ?? {}).find((v) => typeof v === 'string' && v.trim());
          return { id: rec.id, label: (firstText as string) ?? rec.id.slice(0, 8) };
        });
        setRecords(opts);
        setRecordId(opts[0]?.id ?? '');
      });
  }, [datasetId]);

  // Debounced contact search for "Preview as contact".
  useEffect(() => {
    const q = contactQuery.trim();
    if (!q) {
      setContactResults([]);
      setContactDropdownOpen(false);
      return;
    }
    const t = setTimeout(async () => {
      const res = await fetch(`/api/contacts?q=${encodeURIComponent(q)}`);
      if (!res.ok) return;
      const json = await res.json();
      const results: ContactSearchResult[] = (json.contacts ?? []).slice(0, 20).map((c: any) => ({
        id: c.id,
        name: c.name ?? null,
        primaryEmail: c.primaryEmail,
      }));
      setContactResults(results);
      setContactDropdownOpen(results.length > 0);
    }, 300);
    return () => clearTimeout(t);
  }, [contactQuery]);

  const refreshPreview = useCallback(async () => {
    const res = await fetch(`/api/templates/${params.id}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draft: { subject, html, css: css || null },
        // contactId takes precedence; fall back to dataset recordId.
        ...(contactId ? { contactId } : recordId ? { recordId } : {}),
      }),
    });
    if (!res.ok) return;
    setPreview(await res.json());
  }, [params.id, subject, html, css, recordId, contactId]);

  // Debounced live preview as the user types.
  useEffect(() => {
    if (loading) return;
    const t = setTimeout(refreshPreview, 400);
    return () => clearTimeout(t);
  }, [refreshPreview, loading]);

  async function runHealthCheck() {
    const res = await fetch(`/api/templates/${params.id}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        draft: { subject, html, css: css || null },
        ...(datasetId ? { datasetId } : {}),
      }),
    });
    if (!res.ok) {
      toast.error('Health check failed');
      return;
    }
    setHealth(await res.json());
  }

  async function saveVersion() {
    if (!subject.trim()) {
      toast.error('Subject line is required — add a subject before saving.');
      return;
    }
    setSaving(true);
    const res = await fetch(`/api/templates/${params.id}/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject, html, css: css || null }),
    });
    setSaving(false);
    const json = await res.json();
    if (!res.ok) {
      toast.error(json.error ?? 'Failed to save');
      return;
    }
    toast.success(json.created ? `Saved as v${json.version.version}` : 'No changes to save');
    load();
  }

  function insertVariable(name: string) {
    // In the Visual tab the field goes where the cursor is; in the code tabs it is added at the end of the HTML.
    if (tab === 'visual' && html.trim()) return visual.current?.insertText(`{{${name}}}`);
    setHtml((prev) => `${prev}{{${name}}}`);
  }

  if (loading && !template) return <LoadingScreen context={['Opening this template…']} />;
  if (!template) return <div className="p-6 text-sm text-muted-foreground">Template not found.</div>;

  return (
    <div className="flex h-full min-h-[calc(100dvh-3.5rem)] lg:min-h-0 flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b bg-card px-4 py-2">
        <div className="flex items-center gap-3">
          <Link href="/templates" className="text-sm text-muted-foreground hover:text-foreground">
            ← Templates
          </Link>
          <div>
            <div className="text-sm font-semibold">{template.name}</div>
            <div className="text-xs text-muted-foreground">
              {latest ? `v${latest.version} saved ${fmtDateTime(latest.createdAt)}` : 'unsaved'}
              {dirty && <span className="ml-2 text-warning">● unsaved changes</span>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setHtml(formatHtml(html));
              toast.success('HTML formatted — rendering is unchanged');
            }}
            className="btn-secondary"
            title="Pretty-print the HTML (adds only whitespace between block elements)"
          >
            Format
          </button>
          <button onClick={runHealthCheck} className="btn-secondary">
            Run health check
          </button>
          <button
            onClick={saveVersion}
            disabled={saving || !dirty}
            className="btn-primary"
          >
            {saving ? 'Saving…' : 'Save new version'}
          </button>
        </div>
      </div>

      {/* Below lg the three panes become tabs (§133). */}
      <div className="flex border-b bg-card px-2 lg:hidden">
        {(['settings', 'code', 'preview'] as const).map((p) => (
          <button
            key={p}
            onClick={() => setMobilePane(p)}
            className={`min-h-[40px] flex-1 border-b-2 text-xs font-medium capitalize ${mobilePane === p ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'}`}
          >
            {p}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* LEFT: settings */}
        <aside
          className={`${mobilePane === 'settings' ? 'flex' : 'hidden'} w-full shrink-0 flex-col overflow-y-auto border-r bg-card p-3 lg:flex lg:w-[var(--pane-left)]`}
          style={{ ['--pane-left' as string]: `${panes.widths.left}px` }}
        >
          <h2 className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Settings</h2>

          <label className="mb-1 block text-xs font-medium">
            Subject <span className="text-destructive">*</span>
          </label>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Reminder: RPG Clearance – {{Deadline}}"
            className={`mb-1 w-full rounded-md border px-2 py-1.5 text-sm ${!subject.trim() ? 'border-destructive/60 focus:ring-destructive/40' : ''}`}
          />
          {!subject.trim() && (
            <p className="mb-2 text-[11px] text-destructive">Subject is required before saving.</p>
          )}

          <label className="mb-1 block text-xs font-medium">From</label>
          <div className="mb-3 rounded-md border bg-muted px-2 py-1.5 text-xs text-muted-foreground">
            {mailbox === undefined ? (
              'Checking your Gmail connection…'
            ) : mailbox && mailbox.status === 'CONNECTED' ? (
              <>
                <span className="text-foreground">{mailbox.emailAddress}</span>
                <div className="mt-0.5 text-[11px] text-success">Connected — campaigns send from this address</div>
              </>
            ) : (
              <>
                No Gmail connected
                <div className="mt-0.5 text-[11px]">
                  <Link href="/settings" className="text-primary hover:underline">Connect in Settings</Link> before sending.
                </div>
              </>
            )}
          </div>

          <label className="mb-1 block text-xs font-medium">Preview as</label>
          <select
            value={datasetId}
            onChange={(e) => {
              setDatasetId(e.target.value);
              // Clear contact selection when switching to dataset mode.
              setContactId('');
              setContactQuery('');
              setContactResults([]);
            }}
            className="mb-2 w-full rounded-md border px-2 py-1.5 text-xs"
          >
            <option value="">— no dataset —</option>
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          {records.length > 0 && (
            <select
              value={recordId}
              onChange={(e) => setRecordId(e.target.value)}
              className="mb-3 w-full rounded-md border px-2 py-1.5 text-xs"
            >
              {records.map((r) => (
                <option key={r.id} value={r.id}>{r.label}</option>
              ))}
            </select>
          )}

          {/* Contact picker — alternative to the dataset/record approach. */}
          <div className="my-2 flex items-center gap-2">
            <div className="h-px flex-1 bg-border" />
            <span className="text-[10px] text-muted-foreground">or</span>
            <div className="h-px flex-1 bg-border" />
          </div>
          <label className="mb-1 block text-xs font-medium">Preview as contact</label>
          <div className="relative">
            <input
              value={contactQuery}
              onChange={(e) => {
                setContactQuery(e.target.value);
                if (!e.target.value) {
                  setContactId('');
                  setContactResults([]);
                }
              }}
              onFocus={() => contactResults.length > 0 && setContactDropdownOpen(true)}
              onBlur={() => setTimeout(() => setContactDropdownOpen(false), 150)}
              placeholder="Search by name or email…"
              className="w-full rounded-md border px-2 py-1.5 text-xs"
              aria-label="Search contacts for preview"
            />
            {contactDropdownOpen && contactResults.length > 0 && (
              <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border bg-card shadow-lg">
                {contactResults.map((c) => (
                  <button
                    key={c.id}
                    className="flex w-full flex-col px-2 py-1.5 text-left text-xs hover:bg-elevated"
                    onMouseDown={() => {
                      setContactId(c.id);
                      setContactQuery(c.name ?? c.primaryEmail);
                      setContactDropdownOpen(false);
                      // Clear dataset/record when switching to contact mode.
                      setDatasetId('');
                      setRecordId('');
                    }}
                  >
                    <span className="font-medium">{c.name ?? '(no name)'}</span>
                    <span className="text-muted-foreground">{c.primaryEmail}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {contactId && (
            <button
              onClick={() => {
                setContactId('');
                setContactQuery('');
                setContactResults([]);
              }}
              className="mt-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              Clear contact
            </button>
          )}

          {/* Always-visible dataset variables — shown as clickable chips so users know exact names to use. */}
          <div className="mt-3">
            <div className="mb-1 text-xs font-semibold uppercase text-muted-foreground">
              Dataset variables
            </div>
            {datasetColumns.length === 0 ? (
              <p className="rounded-md border border-dashed px-2 py-2 text-[11px] text-muted-foreground">
                Select a dataset above to see available variables. Only listed variable names will resolve — using a different name (e.g. <span className="font-mono">{`{{Name}}`}</span> vs <span className="font-mono">{`{{name}}`}</span>) will leave the placeholder unresolved.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {datasetColumns.map((c) => (
                  <button
                    key={c}
                    onClick={() => insertVariable(c)}
                    title={`Click to insert {{${c}}} at cursor`}
                    className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px] hover:bg-elevated hover:border-primary/60"
                  >
                    {`{{${c}}}`}
                  </button>
                ))}
              </div>
            )}
          </div>

          <VariableMenu columns={datasetColumns} onInsert={insertVariable} />

          <AiWriter
            subject={subject}
            html={html}
            variables={datasetColumns}
            onApply={(patch) => {
              if (patch.subject !== undefined) setSubject(patch.subject);
              if (patch.html !== undefined) setHtml(formatHtml(patch.html));
            }}
          />

          {preview && preview.missingVariables.length > 0 && (
            <div className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
              <div className="font-medium">Unresolved variables</div>
              <div>{preview.missingVariables.map((v) => `{{${v}}}`).join(', ')}</div>
            </div>
          )}

          {preview && Object.keys(preview.resolved).length > 0 && (
            <div className="mt-3">
              <div className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Resolved</div>
              <dl className="space-y-1 text-[11px]">
                {Object.entries(preview.resolved).map(([k, v]) => (
                  <div key={k} className="flex gap-1">
                    <dt className="shrink-0 font-mono text-muted-foreground">{`{{${k}}}`}</dt>
                    <dd className="truncate">→ {v || <span className="italic text-warning">empty</span>}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </aside>
        <PaneDivider onDrag={(dx) => panes.resize('left', dx)} />

        {/* CENTER: code editor */}
        <div className={`${mobilePane === 'code' ? 'flex' : 'hidden'} min-w-0 flex-1 flex-col border-r lg:flex`}>
          <div className="flex items-center gap-1 border-b bg-muted px-2 py-1">
            {(['visual', 'html', 'css'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`rounded px-2 py-1 text-xs ${tab === t ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground'}`}
              >
                {t === 'visual' ? 'Visual' : t.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {tab === 'visual' ? (
              <VisualEditor ref={visual} html={html} css={css} onChange={setHtml} columns={datasetColumns} />
            ) : tab === 'html' ? (
              <CodeEditor value={html} onChange={setHtml} language="html" />
            ) : (
              <CodeEditor value={css} onChange={setCss} language="css" />
            )}
          </div>
        </div>

        <PaneDivider onDrag={(dx) => panes.resize('right', -dx)} />

        {/* RIGHT: live preview */}
        <div
          className={`${mobilePane === 'preview' ? 'flex' : 'hidden'} w-full min-w-0 flex-col lg:flex lg:w-[var(--pane-right)]`}
          style={{ ['--pane-right' as string]: `${panes.widths.right}px` }}
        >
          <div className="flex items-center justify-between border-b bg-muted px-2 py-1">
            <div className="truncate text-xs">
              <span className="text-muted-foreground">Subject: </span>
              <span className="font-medium">{preview?.subject || subject || '(no subject)'}</span>
              {preview?.recordLabel && (
                <span className="ml-2 rounded bg-card px-1.5 py-0.5 text-[10px]">as {preview.recordLabel}</span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {(['desktop', 'mobile'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => {
                    setPreviewMode(m);
                    setPreviewWidth(null);
                  }}
                  className={`rounded px-2 py-1 text-xs ${previewMode === m && previewWidth === null ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground'}`}
                >
                  {m}
                </button>
              ))}
              <label className="ml-2 flex items-center gap-1 text-[11px] text-muted-foreground" title="Preview width">
                <input
                  type="range"
                  min={320}
                  max={1200}
                  step={10}
                  value={previewWidth ?? (previewMode === 'mobile' ? 375 : 700)}
                  onChange={(e) => setPreviewWidth(Number(e.target.value))}
                  className="w-24 accent-[hsl(var(--primary))] sm:w-32"
                  aria-label="Preview width"
                />
                <span className="w-12 tabular-nums">{previewWidth ?? (previewMode === 'mobile' ? 375 : 700)}px</span>
              </label>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <EmailPreview html={preview?.html ?? ''} mode={previewMode} width={previewWidth} />
          </div>
          {health && <HealthCheckPanel result={health} onClose={() => setHealth(null)} />}
        </div>
      </div>

      {/* Version history */}
      <div className="border-t bg-card px-4 py-2">
        <div className="flex items-center gap-3 overflow-x-auto text-xs">
          <span className="shrink-0 font-semibold uppercase text-muted-foreground">Versions</span>
          {template.versions.map((v) => (
            <button
              key={v.id}
              onClick={() => {
                setSubject(v.subject);
                setHtml(v.html);
                setCss(v.css ?? '');
                toast.info(`Loaded v${v.version} into the editor — saving creates a new version, v${(latest?.version ?? 0) + 1}.`);
              }}
              className="shrink-0 rounded border px-2 py-1 hover:bg-elevated"
              title={fmtDateTime(v.createdAt)}
            >
              v{v.version}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
