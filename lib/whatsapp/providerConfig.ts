import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { WhatsAppProvider } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { decryptSecret, encryptSecret } from '@/lib/crypto/secretBox';
import { audit } from '@/lib/audit/log';
import { WhatsAppError } from '@/lib/whatsapp/errors';
import { DEFAULT_ENDPOINT, DEFAULT_USER_NAME, providerMode } from '@/lib/whatsapp/provider';
import { DEFAULT_GST_PERCENT, ratesFrom, type Rates } from '@/lib/whatsapp/cost';

/**
 * The company's connection to AiSensy (one row per organisation) and where the API key lives (docs/whatsapp-sender/DESIGN.md, section 9).
 *
 *  - The key is typed by a Super Admin in Setup, encrypted with secretBox (AES-256-GCM) and stored. No function here returns it to a page:
 *    pages get "connected" and the last 4 characters. The one reader is resolveCredentials(), which the send worker calls.
 *  - Fallback for people who prefer files: AISENSY_API_KEY in app.env.
 *  - A campaign may carry its own key (another AiSensy project or number): same treatment.
 */

/** The row for an organisation, created with the defaults the first time it is asked for. */
export async function getProviderRow(organizationId: string): Promise<WhatsAppProvider> {
  const row = await prisma.whatsAppProvider.findUnique({ where: { organizationId } });
  if (row) return row;
  try {
    return await prisma.whatsAppProvider.create({ data: { organizationId, endpoint: DEFAULT_ENDPOINT } });
  } catch {
    // Two requests created it at once: the other one won.
    return (await prisma.whatsAppProvider.findUnique({ where: { organizationId } }))!;
  }
}

const last4Of = (key: string) => key.slice(-4);

export interface ProviderSummary {
  /** A key is saved (here or in app.env). */
  connected: boolean;
  keySource: 'setup' | 'env' | null;
  last4: string | null;
  endpoint: string;
  defaultUserName: string;
  defaultSource: string | null;
  defaultCountry: string;
  rates: Rates;
  gstPercent: number;
  repeatDays: number;
  testNumbers: string[];
  lastOkAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  webhookReady: boolean;
  /** 'mock' = nothing is ever sent to anyone (local preview / tests). */
  mode: 'live' | 'mock';
}

export function summarise(row: WhatsAppProvider, env: Record<string, string | undefined> = process.env): ProviderSummary {
  const setup = !!row.apiKeyEnc;
  const fromEnv = !setup && !!env.AISENSY_API_KEY?.trim();
  return {
    connected: setup || fromEnv,
    keySource: setup ? 'setup' : fromEnv ? 'env' : null,
    last4: setup ? row.apiKeyLast4 : fromEnv ? last4Of(env.AISENSY_API_KEY!.trim()) : null,
    endpoint: row.endpoint || DEFAULT_ENDPOINT,
    defaultUserName: row.defaultUserName || DEFAULT_USER_NAME,
    defaultSource: row.defaultSource,
    defaultCountry: row.defaultCountry,
    rates: ratesFrom(row.ratesInr),
    gstPercent: Number(row.gstPercent ?? DEFAULT_GST_PERCENT),
    repeatDays: row.repeatDays,
    testNumbers: row.testNumbers,
    lastOkAt: row.lastOkAt?.toISOString() ?? null,
    lastError: row.lastError,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    webhookReady: !!row.webhookTokenHash,
    mode: providerMode(env),
  };
}

export async function providerSummary(organizationId: string): Promise<ProviderSummary> {
  return summarise(await getProviderRow(organizationId));
}

/** A key typed by a person: plain-words refusal for what cannot be a key. */
export function keyProblem(key: string): string | null {
  const k = key.trim();
  if (k.length < 20) return 'That looks too short to be an AiSensy key. Copy the whole key from AiSensy (Manage > API key).';
  if (/\s/.test(k)) return 'The key must not contain spaces or new lines.';
  return null;
}

/** Saves (or replaces) the account key. Write-only: nothing returns it. */
export async function saveProviderKey(organizationId: string, userId: string, key: string): Promise<void> {
  const k = key.trim();
  const problem = keyProblem(k);
  if (problem) throw new WhatsAppError(problem);
  await getProviderRow(organizationId);
  await prisma.whatsAppProvider.update({
    where: { organizationId },
    data: { apiKeyEnc: encryptSecret(k), apiKeyLast4: last4Of(k), connectedAt: new Date(), lastError: null, updatedById: userId },
  });
  await audit({ organizationId, userId }, 'WHATSAPP_KEY_REPLACED', { targetType: 'WhatsAppProvider', targetId: organizationId, metadata: { last4: last4Of(k) } });
}

export interface SettingsPatch {
  endpoint?: string;
  defaultUserName?: string;
  defaultSource?: string | null;
  defaultCountry?: string;
  rates?: Partial<Rates>;
  gstPercent?: number;
  repeatDays?: number;
  testNumbers?: string[];
}

export async function updateProviderSettings(organizationId: string, userId: string, patch: SettingsPatch): Promise<ProviderSummary> {
  const row = await getProviderRow(organizationId);
  const rates = patch.rates ? { ...ratesFrom(row.ratesInr), ...patch.rates } : undefined;
  const updated = await prisma.whatsAppProvider.update({
    where: { organizationId },
    data: {
      ...(patch.endpoint !== undefined ? { endpoint: patch.endpoint } : {}),
      ...(patch.defaultUserName !== undefined ? { defaultUserName: patch.defaultUserName } : {}),
      ...(patch.defaultSource !== undefined ? { defaultSource: patch.defaultSource } : {}),
      ...(patch.defaultCountry !== undefined ? { defaultCountry: patch.defaultCountry } : {}),
      ...(rates ? { ratesInr: rates } : {}),
      ...(patch.gstPercent !== undefined ? { gstPercent: patch.gstPercent } : {}),
      ...(patch.repeatDays !== undefined ? { repeatDays: patch.repeatDays } : {}),
      ...(patch.testNumbers !== undefined ? { testNumbers: patch.testNumbers } : {}),
      updatedById: userId,
    },
  });
  await audit({ organizationId, userId }, 'WHATSAPP_SETTINGS_CHANGED', { targetType: 'WhatsAppProvider', targetId: organizationId, metadata: { changed: Object.keys(patch), ...(patch.rates ? { rates: patch.rates } : {}) } });
  return summarise(updated);
}

/** Remembers a number a test was sent to, so it is offered next time (most recent first, at most 5). */
export async function rememberTestNumber(organizationId: string, e164: string): Promise<void> {
  const row = await getProviderRow(organizationId);
  const next = [e164, ...row.testNumbers.filter((n) => n !== e164)].slice(0, 5);
  await prisma.whatsAppProvider.update({ where: { organizationId }, data: { testNumbers: next } });
}

export interface Credentials {
  apiKey: string;
  endpoint: string;
  source: 'campaign' | 'setup' | 'env';
}

/**
 * The key and address one campaign sends with, or null when none is saved anywhere:
 * the campaign's own key first (with its own address when given), else the account key from Setup, else AISENSY_API_KEY in app.env.
 */
export function resolveCredentials(
  campaign: { keyMode: string; apiKeyEnc: string | null; endpoint: string | null } | null,
  provider: Pick<WhatsAppProvider, 'apiKeyEnc' | 'endpoint'>,
  env: Record<string, string | undefined> = process.env,
): Credentials | null {
  const endpoint = provider.endpoint || DEFAULT_ENDPOINT;
  if (campaign?.keyMode === 'OWN' && campaign.apiKeyEnc) {
    return { apiKey: decryptSecret(campaign.apiKeyEnc), endpoint: campaign.endpoint || endpoint, source: 'campaign' };
  }
  if (provider.apiKeyEnc) return { apiKey: decryptSecret(provider.apiKeyEnc), endpoint, source: 'setup' };
  const fromEnv = env.AISENSY_API_KEY?.trim();
  if (fromEnv) return { apiKey: fromEnv, endpoint, source: 'env' };
  return null;
}

// ---- the webhook address token (shown once, kept only as a hash) --------------------------------------------------------------------------

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

/** Makes a new token and stores its hash; the old one stops working. The plain token is returned once and never kept. */
export async function rotateWebhookToken(organizationId: string, userId: string): Promise<string> {
  const token = `whk_${randomBytes(32).toString('base64url')}`;
  await getProviderRow(organizationId);
  await prisma.whatsAppProvider.update({ where: { organizationId }, data: { webhookTokenHash: hashToken(token), updatedById: userId } });
  await audit({ organizationId, userId }, 'WHATSAPP_WEBHOOK_TOKEN_ROTATED', { targetType: 'WhatsAppProvider', targetId: organizationId });
  return token;
}

/** The organisation a webhook token belongs to, or null. The hash is looked up directly and compared in constant time. */
export async function organizationForWebhookToken(token: string | null | undefined): Promise<string | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const hash = hashToken(token);
  const row = await prisma.whatsAppProvider.findFirst({ where: { webhookTokenHash: hash }, select: { organizationId: true, webhookTokenHash: true } });
  if (!row?.webhookTokenHash) return null;
  const a = Buffer.from(row.webhookTokenHash);
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b) ? row.organizationId : null;
}
