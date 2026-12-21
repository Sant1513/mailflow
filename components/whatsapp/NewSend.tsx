'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { PageHeader } from '@/components/ui/PageHeader';
import type { CostEstimate, Rates } from '@/lib/whatsapp/cost';
import { WaFetchError, inr, istShort, plural, waFetch } from '@/lib/whatsapp/client';
import { nameIdeas, tidyName, validateSendName } from '@/lib/whatsapp/names';
import type { CheckedRowDTO } from '@/lib/whatsapp/sends';
import { NewSendCampaignStep, MIXED } from '@/components/whatsapp/NewSendCampaignStep';
import { NewSendCheckTable } from '@/components/whatsapp/NewSendCheckTable';
import { NewSendConfirm } from '@/components/whatsapp/NewSendConfirm';
import { NewSendListStep, type ListTab } from '@/components/whatsapp/NewSendListStep';
import { EMPTY_LIST, istInputToIso, istInputValue, parseList, type CampaignItem, type ParsedList } from '@/components/whatsapp/NewSendParse';
import { NewSendPreview } from '@/components/whatsapp/NewSendPreview';
import { NewSendSummary } from '@/components/whatsapp/NewSendSummary';

/** What POST /api/whatsapp/sends/check answers (lib/whatsapp/sends.ts checkSheet). */
interface CheckResponse {
  rows: CheckedRowDTO[];
  summary: { total: number; willSend: number; skipped: number; attention: number; byCampaign: Array<{ id: string; name: string; count: number }> };
  cost: CostEstimate;
  /** Names of campaigns that would send but have not had a test accepted. */
  notTested: string[];
  columnsUsed: string[];
}

interface CampaignsResponse {
  campaigns: CampaignItem[];
  provider: { rates: Rates };
}

/** A check result and what it was made from, so a result for an older list is never mistaken for the current one. */
interface CheckResult {
  data: CheckResponse;
  campaignId: string;
  list: ParsedList;
  sendAgain: number[];
}

interface NameAnswer {
  name: string;
  ok: boolean;
  message: string;
  /** The question itself could not be asked (no connection), as opposed to the name being taken. */
  failed?: boolean;
}

const sameNumbers = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i]);

function Step({ n, title, hint, done, children }: { n: number; title: string; hint?: string; done?: boolean; children: React.ReactNode }) {
  const id = `newsend-step-${n}`;
  return (
    <section className="panel p-4 sm:p-5" aria-labelledby={id}>
      <div className="mb-3">
        <h2 id={id} className="flex items-center gap-2 text-base font-semibold text-foreground">
          {n}. {title}
          {done && <Check className="h-4 w-4 text-success" aria-label="done" />}
        </h2>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const FIELD = 'w-full rounded border bg-background px-2 py-1.5 text-sm';

/** WhatsApp Sender → New send: one page of steps (campaign, list, check, name, send) with a summary card that stays in view. */
export function NewSend({ preselectedCampaignId }: { preselectedCampaignId: string | null }) {
  const router = useRouter();

  // ---- 1. campaigns ------------------------------------------------------------------------------------------------------------------
  const [campaigns, setCampaigns] = useState<CampaignItem[] | null>(null);
  const [rates, setRates] = useState<Rates | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadCampaigns, setReloadCampaigns] = useState(0);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [preselectMissed, setPreselectMissed] = useState(false);
  const preselectDone = useRef(false);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoadError(null);
    waFetch<CampaignsResponse>('/api/whatsapp/campaigns', { cache: 'no-store', signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        const usable = res.campaigns.filter((c) => c.status !== 'ARCHIVED');
        setCampaigns(usable);
        setRates(res.provider.rates);
        if (!preselectDone.current) {
          preselectDone.current = true;
          if (preselectedCampaignId) {
            if (preselectedCampaignId === MIXED || usable.some((c) => c.id === preselectedCampaignId)) setCampaignId(preselectedCampaignId);
            else setPreselectMissed(true);
          }
        }
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setLoadError(e instanceof Error ? e.message : 'Could not load the campaigns.');
      });
    return () => ctrl.abort();
  }, [reloadCampaigns, preselectedCampaignId]);

  const campaignList = useMemo(() => campaigns ?? [], [campaigns]);
  const campaignById = useMemo(() => new Map(campaignList.map((c) => [c.id, c])), [campaignList]);
  const mixed = campaignId === MIXED;
  const chosen = campaignId && !mixed ? campaignById.get(campaignId) ?? null : null;

  // ---- 2. the list -------------------------------------------------------------------------------------------------------------------
  const [tab, setTab] = useState<ListTab>('paste');
  const [pasteText, setPasteText] = useState('');
  const deferredPaste = useDeferredValue(pasteText);
  const pasted = useMemo(() => parseList(deferredPaste), [deferredPaste]);
  const [upload, setUpload] = useState<{ name: string; list: ParsedList } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const list = tab === 'paste' ? pasted : upload?.list ?? EMPTY_LIST;
  const fileName = tab === 'upload' && upload ? upload.name : 'pasted rows';

  const [sendAgain, setSendAgain] = useState<number[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [highlight, setHighlight] = useState(true);
  const autoSelected = useRef(false);

  /** A different list: what was ticked or opened for the old one does not carry over. */
  const newList = useCallback(() => {
    setSendAgain((prev) => (prev.length ? [] : prev));
    setSelected(null);
    autoSelected.current = false;
  }, []);

  const chooseCampaign = (id: string) => {
    setCampaignId(id);
    setSendAgain((prev) => (prev.length ? [] : prev));
  };

  const readFile = async (file: File) => {
    setUploadError(null);
    if (/\.xlsx?$/i.test(file.name)) {
      setUploadError('That is an Excel file. Save it as CSV first (File, then Save As or Download, CSV), then add it again.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setUploadError('That file is bigger than 10 MB. One send takes at most 5,000 people: split the list.');
      return;
    }
    try {
      const text = await file.text();
      setUpload({ name: file.name, list: parseList(text) });
      newList();
    } catch {
      setUploadError('I could not read that file. Save it as CSV again and try once more.');
    }
  };

  // Leaving with a list that was never sent loses the work: ask first.
  const sentRef = useRef(false);
  const hasWork = pasteText.trim().length > 0 || upload !== null;
  useEffect(() => {
    if (!hasWork) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (sentRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasWork]);

  // ---- 3. the check ------------------------------------------------------------------------------------------------------------------
  const [result, setResult] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [recheck, setRecheck] = useState(0);
  const listUsable = !list.problem && list.rows.length > 0;

  useEffect(() => {
    if (!campaignId || !listUsable) {
      setChecking(false);
      setCheckError(null);
      return;
    }
    const ctrl = new AbortController();
    setChecking(true);
    setCheckError(null);
    const timer = setTimeout(async () => {
      try {
        const data = await waFetch<CheckResponse>('/api/whatsapp/sends/check', { method: 'POST', json: { campaignId, rows: list.rows, sendAgain }, signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setResult({ data, campaignId, list, sendAgain });
        setChecking(false);
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setCheckError(e instanceof Error ? e.message : 'The check did not finish.');
        setChecking(false);
      }
    }, 500);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [campaignId, list, listUsable, sendAgain, recheck]);

  const fresh = !!result && result.campaignId === campaignId && result.list === list && sameNumbers(result.sendAgain, sendAgain);
  const data = result && campaignId && listUsable ? result.data : null;
  const stale = !!data && !fresh;
  const needsLook = data ? data.rows.filter((r) => r.state === 'warn').length : 0;
  const sendAgainSet = useMemo(() => new Set(sendAgain), [sendAgain]);

  // On a wide screen the first row's message is shown at once; on a phone the person opens the row they want.
  useEffect(() => {
    if (!data || autoSelected.current) return;
    autoSelected.current = true;
    if (window.matchMedia('(min-width: 1024px)').matches) setSelected(data.rows[0]?.rowNo ?? null);
  }, [data]);

  const selectedRow = data && selected !== null ? data.rows.find((r) => r.rowNo === selected) ?? null : null;
  const selectedCampaign = selectedRow?.campaign ? campaignById.get(selectedRow.campaign.id) ?? null : null;

  const tickSendAgain = (rowNo: number, on: boolean) =>
    setSendAgain((prev) => (on ? [...new Set([...prev, rowNo])].sort((a, b) => a - b) : prev.filter((n) => n !== rowNo)));

  // ---- 4. name, note, schedule ------------------------------------------------------------------------------------------------------
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [listLabel, setListLabel] = useState('');
  const [scheduleOn, setScheduleOn] = useState(false);
  const [scheduleLocal, setScheduleLocal] = useState('');
  const [today, setToday] = useState<Date | null>(null);
  useEffect(() => setToday(new Date()), []);

  const tidy = tidyName(name);
  const local = validateSendName(name);
  const [nameAnswer, setNameAnswer] = useState<NameAnswer | null>(null);
  const [nameChecking, setNameChecking] = useState(false);
  const [nameRetry, setNameRetry] = useState(0);
  const localOk = local.ok;

  useEffect(() => {
    if (!localOk) {
      setNameChecking(false);
      return;
    }
    const ctrl = new AbortController();
    setNameChecking(true);
    const timer = setTimeout(async () => {
      try {
        const r = await waFetch<{ ok: boolean; message: string }>(`/api/whatsapp/sends/check-name?name=${encodeURIComponent(tidy)}`, { cache: 'no-store', signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setNameAnswer({ name: tidy, ok: r.ok, message: r.message });
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setNameAnswer({ name: tidy, ok: false, failed: true, message: e instanceof Error ? e.message : 'Could not check the name.' });
      } finally {
        if (!ctrl.signal.aborted) setNameChecking(false);
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [tidy, localOk, nameRetry]);

  const nameKnown = localOk && nameAnswer?.name === tidy ? nameAnswer : null;
  const nameOk = !!nameKnown?.ok;
  const nameMessage: { tone: 'ok' | 'bad' | 'quiet'; text: string } = !local.ok
    ? { tone: tidy ? 'bad' : 'quiet', text: local.error }
    : nameKnown
      ? { tone: nameKnown.ok ? 'ok' : 'bad', text: nameKnown.message }
      : { tone: 'quiet', text: 'Checking the name…' };

  const scheduleIso = scheduleOn ? istInputToIso(scheduleLocal) : null;
  const scheduleProblem = !scheduleOn
    ? null
    : !scheduleLocal
      ? 'Pick the day and time to start.'
      : !scheduleIso
        ? 'That is not a real date and time.'
        : new Date(scheduleIso).getTime() < Date.now() + 60_000
          ? 'Pick a time that is still ahead (India time).'
          : null;

  const toggleSchedule = (on: boolean) => {
    setScheduleOn(on);
    if (on && !scheduleLocal) setScheduleLocal(istInputValue(Math.ceil((Date.now() + 60 * 60_000) / (15 * 60_000)) * 15 * 60_000));
  };

  // ---- 5. review and send ------------------------------------------------------------------------------------------------------------
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(true);

  const blocker: string | null = (() => {
    if (!campaignId) return 'Pick a campaign (step 1).';
    if (chosen?.status === 'DRAFT') return 'This campaign has not been tested yet, so real sends are locked. Open it and send a test first.';
    if (list.problem) return 'The list has a problem (step 2).';
    if (!list.rows.length) return 'Add your people (step 2).';
    if (checkError) return 'The check did not finish. Press "Check again" in step 3.';
    if (!data || !fresh || checking) return 'Checking your list…';
    if (data.summary.willSend === 0) return 'Nothing will be sent: every row needs a look. Fix the list and add it again.';
    if (data.notTested.length) return `${data.notTested.join(', ')} ${data.notTested.length === 1 ? 'has' : 'have'} not been tested yet. Send a test from the campaign first.`;
    if (!tidy) return 'Name this send (step 4).';
    if (!local.ok) return local.error;
    if (!nameKnown) return 'Checking the name…';
    if (!nameKnown.ok) return nameKnown.message;
    if (scheduleProblem) return scheduleProblem;
    return null;
  })();

  const campaignNames = data && data.summary.byCampaign.length ? data.summary.byCampaign.map((b) => b.name) : chosen ? [chosen.name] : [];
  const campaignLabel = mixed ? (campaignNames.length ? `Mixed: ${campaignNames.join(', ')}` : 'Mixed: each row picks its own') : chosen?.name ?? null;

  const openConfirm = () => {
    if (blocker) return;
    setSubmitError(null);
    setCanRetry(true);
    setConfirmOpen(true);
  };
  const closeConfirm = () => {
    if (submitRef.current) return;
    setConfirmOpen(false);
    setSubmitError(null);
  };

  const submit = async () => {
    if (submitRef.current || !campaignId || !data) return;
    submitRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const iso = scheduleOn ? istInputToIso(scheduleLocal) : null;
      if (scheduleOn && (!iso || new Date(iso).getTime() < Date.now() + 60_000)) throw new Error('The start time has passed. Close this window and pick a later time.');
      const created = await waFetch<{ id: string }>('/api/whatsapp/sends', {
        method: 'POST',
        json: {
          campaignId,
          rows: list.rows,
          sendAgain,
          name: tidy,
          note: note.trim() || undefined,
          listLabel: listLabel.trim() || undefined,
          fileName,
          columns: list.headers,
          scheduledAt: iso ?? undefined,
        },
      });
      sentRef.current = true;
      router.push(`/whatsapp/sends/${created.id}`);
      // The button stays off while the next page opens: a second click would be a second send.
    } catch (e) {
      submitRef.current = false;
      setSubmitting(false);
      if (e instanceof WaFetchError && e.status === 409) {
        setNameAnswer({ name: tidy, ok: false, message: e.message });
        setCanRetry(false);
      }
      setSubmitError(e instanceof Error ? e.message : 'The send did not start. Nothing was sent.');
    }
  };

  const ideas = today ? nameIdeas(chosen ? chosen.name : null, today) : [];
  // The campaign card in step 1 already says it when the one chosen campaign is untested.
  const lockedNames = chosen?.status === 'DRAFT' ? [] : data?.notTested ?? [];

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        eyebrow="WhatsApp Sender"
        title="New WhatsApp send"
        description="Pick the campaign, add your people, check every message exactly as it will arrive, name the send, then send. Nothing goes out until you press Send."
        actions={<Link href="/whatsapp" className="btn-secondary">All sends</Link>}
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          <Step n={1} title="Pick the campaign" hint="A campaign is the saved setup of one message. Archived campaigns are not listed." done={!!campaignId}>
            {preselectMissed && <p className="mb-3 text-sm text-warning">The campaign in the link is not available (it may be archived). Pick one below.</p>}
            <NewSendCampaignStep
              campaigns={campaigns}
              rates={rates}
              chosen={campaignId}
              onChoose={chooseCampaign}
              loading={campaigns === null && !loadError}
              error={campaigns === null ? loadError : null}
              onRetry={() => setReloadCampaigns((n) => n + 1)}
            />
          </Step>

          <Step n={2} title="Add your people" hint="One row per person, first row = column names." done={listUsable}>
            <NewSendListStep
              tab={tab}
              onTab={(t) => { setTab(t); newList(); }}
              pasteText={pasteText}
              onPasteText={(t) => { setPasteText(t); newList(); }}
              uploadName={upload?.name ?? null}
              uploadError={uploadError}
              onFile={readFile}
              onClearUpload={() => { setUpload(null); setUploadError(null); newList(); }}
              list={list}
              campaigns={campaignList}
              chosen={campaignId}
            />
          </Step>

          <Step n={3} title="Check every message" hint="Each row is cleaned and filled in. Click a row to see its final message." done={!!data && fresh && !checking && !checkError}>
            {!campaignId || !listUsable ? (
              <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                {!campaignId ? 'Pick a campaign and add your people. ' : 'Add your people. '}
                The check runs by itself and every row shows here exactly as it will be sent.
              </div>
            ) : checkError ? (
              <div role="alert" className="rounded-lg border border-primary/40 bg-destructive/10 px-3 py-2 text-sm text-primary">
                {checkError}{' '}
                <button type="button" className="font-medium underline" onClick={() => setRecheck((n) => n + 1)}>Check again</button>
              </div>
            ) : !data ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Checking {plural(list.rows.length, 'row')}…</div>
            ) : (
              <div className="space-y-3">
                {lockedNames.length > 0 && (
                  <div role="note" className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground">
                    <AlertTriangle className="mr-1 inline h-4 w-4 text-warning" aria-hidden="true" />
                    <b className="text-warning">Real sends are locked until one test message is accepted.</b> Not tested yet: {lockedNames.join(', ')}.{' '}
                    {lockedNames.map((n) => {
                      const c = campaignList.find((x) => x.name === n);
                      return c ? <span key={c.id}><Link href={`/whatsapp/campaigns/${c.id}`} className="font-medium underline">Open {c.name} to send a test</Link>. </span> : null;
                    })}
                  </div>
                )}
                <p className="text-sm text-muted-foreground" aria-live="polite">
                  <b className="text-foreground">{data.summary.willSend.toLocaleString('en-IN')}</b> will send
                  {needsLook > 0 && <>, <b className="text-foreground">{needsLook.toLocaleString('en-IN')}</b> {needsLook === 1 ? 'needs' : 'need'} a look</>}
                  , <b className="text-foreground">{data.summary.skipped.toLocaleString('en-IN')}</b> skipped.{' '}
                  Estimated cost: at most <b className="text-foreground">{inr(data.cost.total, 2)}</b> incl. GST. You are charged only for what is delivered.
                  {(checking || stale) && <span className="ml-2 inline-flex items-center gap-1 text-xs text-faint"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />Checking again…</span>}
                </p>
                <NewSendCheckTable
                  rows={data.rows}
                  mixed={mixed}
                  campaigns={campaignById}
                  sendAgain={sendAgainSet}
                  onSendAgain={tickSendAgain}
                  selected={selected}
                  onSelect={setSelected}
                  highlight={highlight}
                  onHighlight={setHighlight}
                  stale={stale || checking}
                />
              </div>
            )}
          </Step>

          <Step n={4} title="Name this send" hint="Required. You will search for it later, and it follows the send everywhere." done={nameOk}>
            <div className="space-y-3">
              <div>
                <label htmlFor="newsend-name" className="mb-1 block text-xs font-medium text-muted-foreground">Send name (3 to 80 characters, must be new)</label>
                <input
                  id="newsend-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  aria-invalid={nameMessage.tone === 'bad'}
                  aria-describedby="newsend-name-state"
                  className={FIELD}
                />
                <div id="newsend-name-state" className={`mt-1 text-xs ${nameMessage.tone === 'ok' ? 'text-success' : nameMessage.tone === 'bad' ? 'text-primary' : 'text-muted-foreground'}`} aria-live="polite">
                  {nameMessage.tone === 'ok' ? '✓ ' : nameMessage.tone === 'bad' ? '✗ ' : ''}
                  {nameMessage.text}
                  {nameKnown?.failed && (
                    <button type="button" className="ml-2 font-medium underline" onClick={() => { setNameAnswer(null); setNameRetry((n) => n + 1); }}>Check again</button>
                  )}
                </div>
                {ideas.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-faint">Ideas:</span>
                    {ideas.map((idea) => (
                      <button key={idea} type="button" onClick={() => setName(idea)} className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-elevated hover:text-foreground">{idea}</button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="newsend-note" className="mb-1 block text-xs font-medium text-muted-foreground">Note (optional)</label>
                  <textarea id="newsend-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} placeholder="e.g. Zoom of 21 Dec, shortlist of 120" className={FIELD} />
                </div>
                <div>
                  <label htmlFor="newsend-label" className="mb-1 block text-xs font-medium text-muted-foreground">Who is on this list (optional)</label>
                  <input id="newsend-label" value={listLabel} onChange={(e) => setListLabel(e.target.value)} maxLength={120} placeholder="e.g. December shortlist" className={FIELD} />
                </div>
              </div>

              <div className="rounded-lg border border-border-subtle p-3">
                <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <input type="checkbox" checked={scheduleOn} onChange={(e) => toggleSchedule(e.target.checked)} />
                  Schedule for later
                </label>
                {scheduleOn ? (
                  <div className="mt-2">
                    <label htmlFor="newsend-when" className="mb-1 block text-xs font-medium text-muted-foreground">Start on (India time, IST)</label>
                    <input id="newsend-when" type="datetime-local" value={scheduleLocal} min={istInputValue(Date.now())} onChange={(e) => setScheduleLocal(e.target.value)} className={`${FIELD} sm:w-auto`} />
                    <p className={`mt-1 text-xs ${scheduleProblem ? 'text-primary' : 'text-muted-foreground'}`} aria-live="polite">
                      {scheduleProblem ?? (scheduleIso ? `The send starts on ${istShort(scheduleIso)} (India time), and goes one by one.` : '')}
                    </p>
                  </div>
                ) : (
                  <p className="mt-1 text-xs text-faint">Leave this off to send as soon as you press Send.</p>
                )}
              </div>
            </div>
          </Step>
        </div>

        {/* 5. the card that stays in view (below the steps on a phone) */}
        <div className="min-w-0 space-y-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:overflow-y-auto">
          {data && (
            <section className="panel hidden p-4 lg:block" aria-label="Message preview">
              <NewSendPreview row={selectedRow} campaign={selectedCampaign} highlight={highlight} onHighlight={setHighlight} />
            </section>
          )}
          <NewSendSummary
            name={tidy}
            campaignLabel={campaignLabel}
            willSend={data?.summary.willSend ?? 0}
            skipped={data?.summary.skipped ?? 0}
            needsLook={needsLook}
            cost={data?.cost ?? null}
            hasResult={!!data}
            busy={checking}
            stale={stale || checking}
            blocker={blocker}
            scheduledAt={scheduleIso && !scheduleProblem ? scheduleIso : null}
            onReview={openConfirm}
          />
        </div>
      </div>

      {confirmOpen && data && (
        <NewSendConfirm
          name={tidy}
          willSend={data.summary.willSend}
          skipped={data.summary.skipped}
          campaigns={campaignNames}
          costTotal={data.cost.total}
          scheduledAt={scheduleOn && scheduleIso ? scheduleIso : null}
          submitting={submitting}
          error={submitError}
          canRetry={canRetry}
          onCancel={closeConfirm}
          onConfirm={submit}
        />
      )}
    </div>
  );
}
