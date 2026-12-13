import { prisma } from '@/lib/db/client';
import { getOrgSettings, type SavedView } from '@/lib/settings/org';
import { CHANNELS, COMPARES, FILTERABLE_PATHS, PRESET_DAYS, isYmd } from '@/lib/home/filters';

/**
 * Saved views (DASH-13, VIS-04): a person's named combinations of the global filters (period, compare, scope, channel) for a
 * page, kept across visits and devices. A view stores only the filter part of the address (never ids, never search text), so
 * opening it cannot widen what the person is allowed to see: the page resolves the filters against the session as always.
 *
 * Where: IntegrationSettings.settings.savedViews[userId] (an additive field of the organisation settings, so no schema
 * change). The list of one person is written with a single `jsonb_set`, so two people saving at once never overwrite each other.
 */

export const MAX_VIEWS = 20;
export const NAME_MAX = 40;

export type { SavedView };

/** Keeps only the global filter keys with valid values, in a fixed order. '' = the defaults. */
export function sanitizeQuery(raw: string): string {
  const src = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  const out = new URLSearchParams();
  const days = Number(src.get('days'));
  const from = src.get('from');
  const to = src.get('to');
  if (isYmd(from) || isYmd(to)) {
    if (isYmd(from)) out.set('from', from);
    if (isYmd(to)) out.set('to', to);
  } else if ((PRESET_DAYS as readonly number[]).includes(days)) out.set('days', String(days));
  const compare = src.get('compare');
  if ((COMPARES as readonly string[]).includes(compare ?? '')) out.set('compare', compare!);
  const scope = src.get('scope');
  if (scope === 'org' || scope === 'ws') out.set('scope', scope);
  const channel = src.get('channel');
  if ((CHANNELS as readonly string[]).includes(channel ?? '') && channel !== 'all') out.set('channel', channel!);
  return out.toString();
}

export type NewView = { name: string; path: string; query: string };

/** Checks what the browser sent; returns the cleaned view or the message to show. */
export function validateNewView(input: { name?: unknown; path?: unknown; query?: unknown }): { ok: true; view: NewView } | { ok: false; error: string } {
  const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : '';
  if (!name) return { ok: false, error: 'Give the view a name.' };
  if (name.length > NAME_MAX) return { ok: false, error: `Keep the name under ${NAME_MAX} characters.` };
  const path = typeof input.path === 'string' ? input.path : '';
  if (!FILTERABLE_PATHS.includes(path)) return { ok: false, error: 'Views can be saved on Home, Dashboard, Deliverability, Reports and Performance.' };
  const query = sanitizeQuery(typeof input.query === 'string' ? input.query : '');
  return { ok: true, view: { name, path, query } };
}

/** A view with the same name (any case) on the same page is replaced; otherwise it is added, up to the limit. */
export function addView(list: SavedView[], v: NewView, id: string, now: Date): { ok: true; views: SavedView[] } | { ok: false; error: string } {
  const key = (s: SavedView | NewView) => `${s.path}\n${s.name.toLowerCase()}`;
  const rest = list.filter((x) => key(x) !== key(v));
  if (rest.length >= MAX_VIEWS) return { ok: false, error: `You can keep ${MAX_VIEWS} saved views. Delete one first.` };
  return { ok: true, views: [...rest, { id, name: v.name, path: v.path, query: v.query, createdAt: now.toISOString() }] };
}

export const removeView = (list: SavedView[], id: string): SavedView[] => list.filter((x) => x.id !== id);

export async function getViews(organizationId: string, userId: string): Promise<SavedView[]> {
  const s = await getOrgSettings(organizationId);
  return s.savedViews[userId] ?? [];
}

/** Replaces one person's list, leaving everything else in the settings (and everyone else's views) untouched. */
export async function writeViews(organizationId: string, userId: string, views: SavedView[]): Promise<void> {
  await prisma.integrationSettings.upsert({ where: { organizationId }, create: { organizationId, settings: {} }, update: {} });
  await prisma.$executeRaw`
    UPDATE "IntegrationSettings"
    SET "settings" = jsonb_set(
          jsonb_set(COALESCE("settings", '{}'::jsonb), '{savedViews}', COALESCE("settings" -> 'savedViews', '{}'::jsonb), true),
          ARRAY['savedViews', ${userId}::text], ${JSON.stringify(views)}::jsonb, true),
        "updatedAt" = NOW()
    WHERE "organizationId" = ${organizationId}`;
}
