'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Archive, Copy, Pencil, Plus, RotateCcw } from 'lucide-react';
import Link from '@/components/ui/AppLink';
import { CampaignBadge } from '@/components/whatsapp/Badges';
import { waFetch, inr, istShort, plural } from '@/lib/whatsapp/client';
import type { CampaignView } from '@/lib/whatsapp/campaign';
import { CampaignLoadError, CampaignSkeleton, CategoryBadge, errorText, type CampaignListItem, type CampaignListResponse } from '@/components/whatsapp/CampaignShared';

const SMALL = '!px-3 !py-1.5 text-xs';

/** The Campaigns page: every saved setup, with what each one is, how much it has been used, and what you can do with it. */
export function CampaignsList({ readOnly = false }: { readOnly?: boolean }) {
  const router = useRouter();
  const [data, setData] = useState<CampaignListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      // Always with the archived ones: the page needs to know whether there are no campaigns at all, or only archived ones.
      setData(await waFetch<CampaignListResponse>('/api/whatsapp/campaigns?archived=1'));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const { active, archived } = useMemo(() => {
    const all = data?.campaigns ?? [];
    return { active: all.filter((c) => c.status !== 'ARCHIVED'), archived: all.filter((c) => c.status === 'ARCHIVED') };
  }, [data]);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    try {
      await work();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const seed = () =>
    run('seed', async () => {
      const r = await waFetch<{ campaigns: CampaignView[] }>('/api/whatsapp/campaigns/seed', { method: 'POST' });
      toast.success(`${plural(r.campaigns.length, 'campaign')} added. Send a test with each one before using it.`);
      await load();
    });

  const copy = (c: CampaignListItem) =>
    run(`copy:${c.id}`, async () => {
      const r = await waFetch<{ campaign: CampaignView }>(`/api/whatsapp/campaigns/${c.id}/copy`, { method: 'POST' });
      toast.success(`Copied as "${r.campaign.name}". Rename it and change what is different.`);
      router.push(`/whatsapp/campaigns/${r.campaign.id}`);
    });

  const archive = (c: CampaignListItem) => {
    if (!window.confirm(`Archive "${c.name}"?\n\nIt disappears from New send. Old sends keep it, and you can restore it any time. Nothing is deleted.`)) return;
    void run(`archive:${c.id}`, async () => {
      await waFetch(`/api/whatsapp/campaigns/${c.id}/archive`, { method: 'POST' });
      toast.success(`"${c.name}" archived.`);
      await load();
    });
  };

  const restore = (c: CampaignListItem) => {
    if (!window.confirm(`Restore "${c.name}"?\n\nIt shows up in New send again.`)) return;
    void run(`restore:${c.id}`, async () => {
      await waFetch(`/api/whatsapp/campaigns/${c.id}/archive?restore=1`, { method: 'POST' });
      toast.success(`"${c.name}" restored.`);
      await load();
    });
  };

  if (error && !data) return <CampaignLoadError message={error} onRetry={() => void load()} />;
  if (!data) return <CampaignSkeleton />;

  if (data.campaigns.length === 0) {
    return (
      <section className="panel max-w-2xl p-5">
        <h2 className="font-heading text-base font-semibold text-foreground">No campaigns yet</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          A campaign is the saved setup of one WhatsApp message: the AiSensy campaign it uses, its approved words, and which column of your sheet fills each {'{{1}}'}, {'{{2}}'}. Every send picks one of them, so you set a message up once and use it again and again.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Your three approved campaigns (Opt in, Prep call, Interview scheduled) can be added in one click. Each starts as <b className="text-foreground">Not tested yet</b> and can only send a test message until one test has gone through.
        </p>
        {readOnly ? (
          <p className="mt-4 text-sm text-muted-foreground">You are viewing as another user, so nothing can be added from here.</p>
        ) : (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => void seed()} disabled={busy === 'seed'} className="btn-primary">
              <Plus size={16} aria-hidden /> {busy === 'seed' ? 'Adding…' : 'Add the 3 approved campaigns'}
            </button>
            <Link href="/whatsapp/campaigns/new" className="btn-secondary">New campaign</Link>
          </div>
        )}
      </section>
    );
  }

  const rows = showArchived ? [...active, ...archived] : active;

  return (
    <div className="space-y-4">
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {plural(active.length, 'campaign')}
          {archived.length ? ` · ${archived.length} archived` : ''}
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived ({archived.length})
        </label>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">Every campaign is archived. Tick “Show archived” to bring one back.</p>
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-lg border bg-card">
          {rows.map((c) => (
            <CampaignRow key={c.id} c={c} provider={data.provider} readOnly={readOnly} busy={busy} onCopy={() => void copy(c)} onArchive={() => archive(c)} onRestore={() => restore(c)} />
          ))}
        </ul>
      )}

      <p className="text-xs text-faint">A campaign is the reusable setup. Each time you use one you give that send its own name (see New send), and it shows in Sends. Used campaigns are archived, never deleted, so old sends keep their meaning.</p>
    </div>
  );
}

function CampaignRow({ c, provider, readOnly, busy, onCopy, onArchive, onRestore }: { c: CampaignListItem; provider: CampaignListResponse['provider']; readOnly: boolean; busy: string | null; onCopy: () => void; onArchive: () => void; onRestore: () => void }) {
  const archived = c.status === 'ARCHIVED';
  const editHref = `/whatsapp/campaigns/${c.id}`;
  const slots = c.params.map((p) => `{{${p.n}}} ${p.col || '?'}`);
  const working = !!busy && busy.endsWith(`:${c.id}`);
  return (
    <li className={`flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between ${archived ? 'opacity-75' : ''}`}>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={editHref} className="font-medium text-foreground hover:underline">{c.name}</Link>
          <CampaignBadge status={c.status} />
          <CategoryBadge category={c.category} />
        </div>
        <div className="text-xs text-muted-foreground">
          AiSensy campaign <code className="rounded bg-muted px-1">{c.providerCampaignName}</code>
          {c.sheetName ? <> · Template column: <code className="rounded bg-muted px-1">{c.sheetName}</code></> : null}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span>{c.usage.sends ? `${plural(c.usage.sends, 'send')}, last ${istShort(c.usage.lastAt)}` : 'Never used'}</span>
          <span>{c.keyMode === 'OWN' ? `Own key${c.apiKeyLast4 ? ` ends ${c.apiKeyLast4}` : ''}` : 'Setup key'}</span>
          <span>{inr(provider.rates[c.category])} per delivered message</span>
        </div>
        {slots.length ? (
          <div className="flex flex-wrap gap-1 pt-0.5" aria-label="Fills from your sheet">
            {slots.map((s) => (
              <span key={s} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{s}</span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
        {c.status === 'READY' ? (
          <Link href={`/whatsapp/send?campaign=${c.id}`} className={`btn-primary ${SMALL}`}>New send</Link>
        ) : c.status === 'DRAFT' ? (
          <span className="flex flex-col items-start gap-0.5">
            <button type="button" disabled className={`btn-primary ${SMALL}`} title="Send a test message first">New send</button>
            <Link href={editHref} className="text-[11px] text-muted-foreground underline hover:text-foreground">Send a test first</Link>
          </span>
        ) : null}
        <Link href={editHref} className={`btn-secondary ${SMALL}`}>
          <Pencil size={13} aria-hidden /> {readOnly ? 'Open' : 'Edit'}
        </Link>
        {readOnly ? null : (
          <>
            <button type="button" onClick={onCopy} disabled={working} className={`btn-secondary ${SMALL}`}>
              <Copy size={13} aria-hidden /> Copy
            </button>
            {archived ? (
              <button type="button" onClick={onRestore} disabled={working} className={`btn-secondary ${SMALL}`}>
                <RotateCcw size={13} aria-hidden /> Restore
              </button>
            ) : (
              <button type="button" onClick={onArchive} disabled={working} className={`btn-secondary ${SMALL}`}>
                <Archive size={13} aria-hidden /> Archive
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}
