'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Archive, Copy, RotateCcw } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { PageHeader } from '@/components/ui/PageHeader';
import { CampaignBadge, ToneBadge } from '@/components/whatsapp/Badges';
import { waFetch, inr } from '@/lib/whatsapp/client';
import { CATEGORIES, CATEGORY_LABEL, syncParams, type CampaignView } from '@/lib/whatsapp/campaign';
import { placeholderProblem, placeholdersOf } from '@/lib/whatsapp/render';
import type { CampaignParam } from '@/lib/whatsapp/values';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';
import {
  BACK_TO_DRAFT_TEXT,
  LIMITS,
  backToDraftReason,
  blankForm,
  formFromCampaign,
  saveIssues,
  sendingProblems,
  toBody,
  type CampaignForm,
} from '@/components/whatsapp/CampaignForm';
import {
  CampaignLoadError,
  CampaignSkeleton,
  Field,
  INPUT,
  INPUT_MONO,
  Section,
  errorText,
  type CampaignDetailResponse,
  type CampaignHistoryItem,
  type CampaignListResponse,
} from '@/components/whatsapp/CampaignShared';
import { CampaignParamsTable } from '@/components/whatsapp/CampaignParamsTable';
import { CampaignMoreSettings } from '@/components/whatsapp/CampaignMoreSettings';
import { CampaignChecks, CampaignPreview, CampaignSampleSheet } from '@/components/whatsapp/CampaignPreview';
import { CampaignTestBox } from '@/components/whatsapp/CampaignTestBox';
import { CampaignHistory } from '@/components/whatsapp/CampaignHistory';

interface Loaded {
  /** null while the campaign is new and not saved yet. */
  campaign: CampaignView | null;
  history: CampaignHistoryItem[];
  provider: ProviderSummary;
}

const WARN = { color: 'hsl(var(--warning-text))' } as const;

function Count({ value, max }: { value: string; max: number }) {
  const n = value.length;
  return <span className={`tabular-nums ${n > max ? 'font-medium' : 'text-faint'}`} style={n > max ? WARN : undefined}>{n.toLocaleString('en-IN')} / {max.toLocaleString('en-IN')}</span>;
}

/**
 * The Campaign editor: create (id "new") or change a saved campaign. The form is on the left, and on the right (a sticky column, below the form on
 * a phone) the live preview, the checks, a sample sheet and the test message box. Nothing is sent from here except a test the person asks for.
 */
export function CampaignEditor({ id, readOnly = false }: { id: string; readOnly?: boolean }) {
  const isNew = id === 'new';
  const router = useRouter();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState<CampaignForm | null>(null);
  const [baseline, setBaseline] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'copy' | 'archive' | 'restore' | null>(null);
  const [replacingKey, setReplacingKey] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const dirty = useMemo(() => !!form && JSON.stringify(form) !== baseline, [form, baseline]);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const show = useCallback((data: Loaded, f: CampaignForm) => {
    setLoaded(data);
    setForm(f);
    setBaseline(JSON.stringify(f));
    setReplacingKey(false);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      if (isNew) {
        const r = await waFetch<CampaignListResponse>('/api/whatsapp/campaigns');
        show({ campaign: null, history: [], provider: r.provider }, blankForm(r.provider));
      } else {
        const r = await waFetch<CampaignDetailResponse>(`/api/whatsapp/campaigns/${encodeURIComponent(id)}`);
        show(r, formFromCampaign(r.campaign));
      }
    } catch (e) {
      setError(errorText(e));
    }
  }, [id, isNew, show]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Loads the campaign again (after a test, a restore or a save) without throwing away edits the person made in the meantime. */
  const refresh = useCallback(async () => {
    if (isNew) return;
    try {
      const r = await waFetch<CampaignDetailResponse>(`/api/whatsapp/campaigns/${encodeURIComponent(id)}`);
      if (dirtyRef.current) setLoaded(r);
      else show(r, formFromCampaign(r.campaign));
    } catch {
      /* what is on screen stays */
    }
  }, [id, isNew, show]);

  // Leaving with edits that are not saved: the browser asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const leave = (e: MouseEvent) => {
    if (dirty && !window.confirm('You have changes that are not saved. Leave without saving?')) e.preventDefault();
  };

  if (error && !loaded) {
    return (
      <div className="space-y-3">
        <CampaignLoadError message={error} onRetry={() => void load()} />
        <Link href="/whatsapp/campaigns" className="text-sm underline">Back to Campaigns</Link>
      </div>
    );
  }
  if (!loaded || !form) return <CampaignSkeleton rows={4} />;

  const { campaign, provider } = loaded;
  const archived = campaign?.status === 'ARCHIVED';
  const locked = readOnly || archived;
  const set = (patch: Partial<CampaignForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const setBody = (v: string) => setForm((f) => (f ? { ...f, bodyText: v, params: syncParams(v, f.params) } : f));
  const setParam = (n: number, patch: Partial<CampaignParam>) => setForm((f) => (f ? { ...f, params: f.params.map((p) => (p.n === n ? { ...p, ...patch } : p)) } : f));

  const savedKeyLast4 = campaign?.apiKeyLast4 ?? null;
  const issues = saveIssues(form, !!savedKeyLast4);
  const problems = sendingProblems(form);
  // The test uses the SAVED campaign, so its problems are the saved ones.
  const savedProblems = campaign ? sendingProblems(formFromCampaign(campaign)) : [];
  const found = placeholdersOf(form.bodyText).sort((a, b) => a - b);
  const numbering = placeholderProblem(form.bodyText);

  async function save() {
    if (!form || locked) return;
    setSaveError(null);
    if (issues.length) {
      const msg = `Fix this first: ${issues[0]}${issues.length > 1 ? ` (and ${issues.length - 1} more, see Checks)` : ''}`;
      setSaveError(msg);
      toast.error(msg);
      return;
    }
    const why = campaign ? backToDraftReason(campaign, form) : null;
    if (why && !window.confirm(BACK_TO_DRAFT_TEXT[why])) return;
    setSaving(true);
    try {
      const body = toBody(form);
      if (!campaign) {
        const r = await waFetch<{ campaign: CampaignView }>('/api/whatsapp/campaigns', { method: 'POST', json: body });
        setBaseline(JSON.stringify(form));
        toast.success('Campaign saved. It is Not tested yet: send a test message to unlock it for real sends.');
        router.replace(`/whatsapp/campaigns/${r.campaign.id}`);
      } else {
        const r = await waFetch<{ campaign: CampaignView }>(`/api/whatsapp/campaigns/${encodeURIComponent(campaign.id)}`, { method: 'PUT', json: body });
        const saved = r.campaign;
        show({ ...loaded!, campaign: saved }, formFromCampaign(saved));
        toast.success(`Saved as version ${saved.version}.${saved.status === 'DRAFT' ? ' It is Not tested yet.' : ''}`);
        void refresh(); // the History panel
      }
    } catch (e) {
      const msg = errorText(e);
      setSaveError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  async function act(kind: 'copy' | 'archive' | 'restore') {
    if (!campaign) return;
    const lose = dirty ? '\n\nYour changes that are not saved will be lost.' : '';
    const asked =
      kind === 'copy'
        ? `Make a copy of "${campaign.name}"?${dirty ? '\n\nThe copy is made from the saved campaign, not from what is on screen.' : ''}`
        : kind === 'archive'
          ? `Archive "${campaign.name}"?\n\nIt disappears from New send. Old sends keep it, and you can restore it any time. Nothing is deleted.${lose}`
          : `Restore "${campaign.name}"?\n\nIt shows up in New send again.`;
    if (!window.confirm(asked)) return;
    setBusy(kind);
    try {
      if (kind === 'copy') {
        const r = await waFetch<{ campaign: CampaignView }>(`/api/whatsapp/campaigns/${campaign.id}/copy`, { method: 'POST' });
        toast.success(`Copied as "${r.campaign.name}". Rename it and change what is different.`);
        setBaseline(JSON.stringify(form));
        router.push(`/whatsapp/campaigns/${r.campaign.id}`);
      } else if (kind === 'archive') {
        await waFetch(`/api/whatsapp/campaigns/${campaign.id}/archive`, { method: 'POST' });
        toast.success(`"${campaign.name}" archived.`);
        setBaseline(JSON.stringify(form));
        router.push('/whatsapp/campaigns');
      } else {
        await waFetch(`/api/whatsapp/campaigns/${campaign.id}/archive?restore=1`, { method: 'POST' });
        toast.success(`"${campaign.name}" restored.`);
        await refresh();
      }
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const eyebrow = (
    <>
      <Link href="/whatsapp/campaigns" onClick={leave} className="hover:underline">WhatsApp Campaigns</Link>
      <span aria-hidden>/</span>
      <span>{campaign ? 'Edit' : 'New'}</span>
    </>
  );
  const actions = (
    <>
      {campaign ? (
        <>
          <CampaignBadge status={campaign.status} />
          <span className="text-xs text-faint">Version {campaign.version}</span>
        </>
      ) : (
        <ToneBadge tone="neutral">Not saved yet</ToneBadge>
      )}
      {campaign && !readOnly ? (
        <>
          <button type="button" onClick={() => void act('copy')} disabled={!!busy} className="btn-secondary !px-3 !py-1.5 text-xs">
            <Copy size={13} aria-hidden /> Copy
          </button>
          {archived ? (
            <button type="button" onClick={() => void act('restore')} disabled={!!busy} className="btn-secondary !px-3 !py-1.5 text-xs">
              <RotateCcw size={13} aria-hidden /> Restore
            </button>
          ) : (
            <button type="button" onClick={() => void act('archive')} disabled={!!busy} className="btn-secondary !px-3 !py-1.5 text-xs">
              <Archive size={13} aria-hidden /> Archive
            </button>
          )}
        </>
      ) : null}
    </>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        className="!mb-0"
        eyebrow={eyebrow}
        title={form.name.trim() || 'New WhatsApp campaign'}
        description="Everything this message needs, in one place: the AiSensy campaign and key, the approved words, and what fills each {{n}}. Nothing is sent from this page except a test you ask for."
        actions={actions}
      />

      {readOnly ? <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">You are viewing as another user, so this page is read-only.</p> : null}
      {archived && !readOnly ? (
        <p className="rounded-lg border p-3 text-sm text-foreground" style={{ borderColor: 'hsl(var(--warning) / 0.6)' }}>
          This campaign is archived. Restore it to change it, test it or send with it.
        </p>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <fieldset disabled={locked} className="m-0 min-w-0 space-y-6 border-0 p-0">
          <Section title="1. Names, AiSensy campaign and cost">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Campaign name (what your team sees)" htmlFor="campaign-name" hint="This is the name on the New send screen.">
                <input id="campaign-name" className={INPUT} value={form.name} maxLength={LIMITS.name + 20} placeholder="e.g. Prep call" onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Name in the Template column (optional)" htmlFor="campaign-sheetname" hint="The word a row uses in your sheet’s Template column to pick this campaign, when one sheet mixes campaigns. Capital letters do not matter. Every campaign needs its own.">
                <input id="campaign-sheetname" className={INPUT} value={form.sheetName} maxLength={LIMITS.sheetName + 20} placeholder="e.g. Prep Call" onChange={(e) => set({ sheetName: e.target.value })} />
              </Field>
              <Field
                label="AiSensy campaign name (exactly as in AiSensy)"
                htmlFor="campaign-aisensy"
                hint={<>AiSensy → Campaigns → API campaign. It must be <b>Live</b>, and <b>capital letters count</b>. The first test message proves the name works.</>}
              >
                <input id="campaign-aisensy" className={INPUT_MONO} value={form.providerCampaignName} maxLength={LIMITS.providerCampaignName + 20} placeholder="e.g. prepcall_1" onChange={(e) => set({ providerCampaignName: e.target.value })} />
              </Field>
              <Field label="AiSensy template name (optional, for your reference)" htmlFor="campaign-template">
                <input id="campaign-template" className={INPUT_MONO} value={form.providerTemplate} maxLength={LIMITS.providerTemplate + 20} placeholder="e.g. prepcall_1" onChange={(e) => set({ providerTemplate: e.target.value })} />
              </Field>
              <Field label="Category (decides the cost)" htmlFor="campaign-category" hint="Read it next to the template in AiSensy → Templates. If WhatsApp re-labels a template, change it here." className="sm:col-span-2">
                <select id="campaign-category" className={INPUT} value={form.category} onChange={(e) => set({ category: e.target.value as CampaignForm['category'] })}>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABEL[c]} · {inr(provider.rates[c])} per delivered message
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </Section>

          <Section title="2. The approved message">
            <Field
              label={<span className="flex flex-wrap items-center justify-between gap-2"><span>Body, pasted from AiSensy → Templates (keep {'{{1}}'}, {'{{2}}'}… as they are)</span><Count value={form.bodyText} max={LIMITS.bodyText} /></span>}
              htmlFor="campaign-body"
            >
              <textarea id="campaign-body" className={INPUT} rows={9} value={form.bodyText} placeholder="Hi {{1}}, …" onChange={(e) => setBody(e.target.value)} />
            </Field>
            <div className="mt-1 text-xs text-muted-foreground">
              {found.length ? (
                <>
                  Found{' '}
                  {found.map((n) => (
                    <code key={n} className="mr-1 rounded bg-muted px-1">{`{{${n}}}`}</code>
                  ))}
                </>
              ) : (
                'No {{1}} found yet.'
              )}
              {numbering ? <span style={WARN}> · numbers skip a step, WhatsApp needs 1, 2, 3 …</span> : null}
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <Field label={<span className="flex justify-between gap-2"><span>Header (optional)</span><Count value={form.header} max={LIMITS.header} /></span>} htmlFor="campaign-header">
                <input id="campaign-header" className={INPUT} value={form.header} placeholder="bold line on top" onChange={(e) => set({ header: e.target.value })} />
              </Field>
              <Field label={<span className="flex justify-between gap-2"><span>Footer (optional)</span><Count value={form.footer} max={LIMITS.footer} /></span>} htmlFor="campaign-footer">
                <input id="campaign-footer" className={INPUT} value={form.footer} placeholder="small grey line" onChange={(e) => set({ footer: e.target.value })} />
              </Field>
              <Field label={<span className="flex justify-between gap-2"><span>Button (optional)</span><Count value={form.buttonText} max={LIMITS.buttonText} /></span>} htmlFor="campaign-button">
                <input id="campaign-button" className={INPUT} value={form.buttonText} placeholder="quick-reply button text" onChange={(e) => set({ buttonText: e.target.value })} />
              </Field>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Header, footer and button only change the preview. WhatsApp adds them itself when it delivers.</p>
          </Section>

          <Section title="3. What fills each {{n}}">
            <CampaignParamsTable bodyText={form.bodyText} params={form.params} problems={problems} onChange={setParam} />
          </Section>

          <CampaignMoreSettings form={form} onChange={set} provider={provider} savedKeyLast4={savedKeyLast4} replacingKey={replacingKey} onReplacingKey={setReplacingKey} open={moreOpen} onToggle={setMoreOpen} />

          <CampaignHistory history={loaded.history} />
        </fieldset>

        <div className="space-y-6 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:pb-2">
          <CampaignPreview form={form} />
          <CampaignChecks saveIssues={issues} sendingProblems={problems} />
          <CampaignSampleSheet form={form} />
          <CampaignTestBox campaign={campaign} provider={provider} unsaved={dirty} problems={savedProblems} readOnly={readOnly} onTested={() => void refresh()} />
        </div>
      </div>

      {readOnly ? null : (
        <div className="panel sticky bottom-3 z-10 p-3">
          {saveError ? <p role="alert" className="mb-2 text-sm text-destructive">{saveError}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{archived ? 'Archived: restore it to change it.' : dirty ? 'You have changes that are not saved.' : campaign ? 'All changes saved.' : 'Nothing is saved until you press Save.'}</span>
            <div className="flex flex-wrap gap-2">
              <Link href="/whatsapp/campaigns" onClick={leave} className="btn-secondary">Cancel</Link>
              <button type="button" onClick={() => void save()} disabled={saving || archived || (!!campaign && !dirty)} className="btn-primary">
                {saving ? 'Saving…' : 'Save campaign'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
