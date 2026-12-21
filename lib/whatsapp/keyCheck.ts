import { randomBytes } from 'node:crypto';
import { getProviderRow, resolveCredentials } from '@/lib/whatsapp/providerConfig';
import { defaultAdapter } from '@/lib/whatsapp/worker';
import type { ProviderAdapter } from '@/lib/whatsapp/provider';

/**
 * "Check key (sends nothing)" in Setup (docs/whatsapp-sender/DESIGN.md, 9.4): asks AiSensy for a campaign that cannot exist. A wrong key answers
 * 401; a right key gets past the key check and answers "campaign doesn't exist" (406) or similar. No message can be sent because no such campaign
 * exists. Runs only when a Super Admin presses the button; tests use the mock adapter.
 */
export interface KeyCheck {
  ok: boolean | null;
  message: string;
}

export async function checkKey(organizationId: string, adapter: ProviderAdapter = defaultAdapter()): Promise<KeyCheck> {
  const provider = await getProviderRow(organizationId);
  if (!adapter.requiresKey) return { ok: true, message: 'Test mode: nothing is sent, so there is no key to check.' };
  const creds = resolveCredentials(null, provider);
  if (!creds) return { ok: false, message: 'No key is saved yet.' };
  const out = await adapter.send({
    endpoint: creds.endpoint,
    apiKey: creds.apiKey,
    campaignName: `mailflow-key-check-${randomBytes(6).toString('hex')}`,
    destination: '+910000000000',
    userName: 'MailFlow key check',
    templateParams: [],
  });
  if (out.kind === 'PAUSE_KEY') return { ok: false, message: 'AiSensy refused this key. Copy it again from AiSensy (Manage > API key).' };
  if (out.kind === 'UNCERTAIN') return { ok: null, message: 'Could not reach AiSensy just now. Try again in a minute.' };
  if (out.kind === 'OK') return { ok: true, message: 'AiSensy accepted the key.' };
  // Any other answer (campaign not found, invalid number, ...) means the key itself was accepted.
  return { ok: true, message: 'AiSensy accepted the key (it answered about the made-up campaign, as expected). Nothing was sent.' };
}
