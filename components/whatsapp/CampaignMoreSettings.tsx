'use client';

import type { CampaignForm } from '@/components/whatsapp/CampaignForm';
import { LIMITS } from '@/components/whatsapp/CampaignForm';
import { Field, INPUT, INPUT_MONO } from '@/components/whatsapp/CampaignShared';
import { ToneBadge } from '@/components/whatsapp/Badges';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';

const REPEAT_CHOICES: Array<[number, string]> = [
  [0, 'Do not warn (used daily)'],
  [3, 'Warn if within 3 days'],
  [7, 'Warn if within 7 days'],
  [14, 'Warn if within 14 days'],
  [30, 'Warn if within 30 days'],
];

/**
 * Step 4 of the editor, folded away because most campaigns never need it: which AiSensy key to use, the sender label, the source label,
 * the contact tag and the "same person again" warning. The key is write-only: a saved one only ever shows its last 4 characters.
 */
export function CampaignMoreSettings({
  form,
  onChange,
  provider,
  savedKeyLast4,
  replacingKey,
  onReplacingKey,
  open,
  onToggle,
}: {
  form: CampaignForm;
  onChange: (patch: Partial<CampaignForm>) => void;
  provider: ProviderSummary;
  /** The last 4 characters of the key already saved for this campaign, or null. */
  savedKeyLast4: string | null;
  replacingKey: boolean;
  onReplacingKey: (v: boolean) => void;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const own = form.keyMode === 'OWN';
  const hasSaved = !!savedKeyLast4;
  const askForKey = own && (!hasSaved || replacingKey);
  const choices = REPEAT_CHOICES.some(([v]) => v === form.repeatDays) ? REPEAT_CHOICES : [...REPEAT_CHOICES, [form.repeatDays, `Warn if within ${form.repeatDays} days`] as [number, string]].sort((a, b) => a[0] - b[0]);

  return (
    <details open={open} onToggle={(e) => onToggle((e.currentTarget as HTMLDetailsElement).open)} className="panel p-4 sm:p-5">
      <summary className="cursor-pointer font-heading text-sm font-semibold text-foreground">4. More settings <span className="ml-1 text-xs font-normal text-muted-foreground">(key, sender name, tag, repeat warning)</span>{own ? <span className="ml-2 text-xs font-normal text-muted-foreground">· uses its own key</span> : null}</summary>

      <div className="mt-4 space-y-5">
        <div>
          <div className="mb-1 text-xs font-medium text-foreground">AiSensy key</div>
          <div className="space-y-2">
            <label className={`block cursor-pointer rounded-lg border p-3 ${!own ? 'border-faint bg-muted/40' : ''}`}>
              <span className="flex items-start gap-2">
                <input type="radio" name="campaign-keymode" className="mt-1" checked={!own} onChange={() => onChange({ keyMode: 'DEFAULT' })} />
                <span>
                  <span className="block text-sm font-medium text-foreground">Use the AiSensy key saved in Setup</span>
                  <span className="block text-xs text-muted-foreground">
                    {provider.connected ? (
                      <>
                        <ToneBadge tone="success">Connected</ToneBadge> key ends in <code>{provider.last4 ?? '····'}</code> · one key for the whole account, nothing to paste here
                      </>
                    ) : (
                      <>
                        <ToneBadge tone="warning">No key yet</ToneBadge> a Super Admin adds the account key under Setup
                      </>
                    )}
                  </span>
                </span>
              </span>
            </label>

            <label className={`block cursor-pointer rounded-lg border p-3 ${own ? 'border-faint bg-muted/40' : ''}`}>
              <span className="flex items-start gap-2">
                <input type="radio" name="campaign-keymode" className="mt-1" checked={own} onChange={() => onChange({ keyMode: 'OWN' })} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-foreground">Use a different key for this campaign</span>
                  <span className="block text-xs text-muted-foreground">Only if this campaign lives in another AiSensy project or WhatsApp number.</span>
                </span>
              </span>
            </label>

            {own ? (
              <div className="space-y-3 rounded-lg border border-dashed p-3">
                {hasSaved && !replacingKey ? (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="text-foreground">Own key ends <code className="rounded bg-muted px-1">{savedKeyLast4}</code></span>
                    <button type="button" className="btn-secondary !px-3 !py-1 text-xs" onClick={() => onReplacingKey(true)}>Replace key</button>
                  </div>
                ) : null}
                {askForKey ? (
                  <Field
                    label={hasSaved ? 'New key for this campaign' : 'Key for this campaign'}
                    htmlFor="campaign-own-key"
                    hint="Stored encrypted and never shown again (only its last 4 characters). Changing it puts the campaign back to Not tested yet."
                  >
                    <div className="flex gap-2">
                      <input
                        id="campaign-own-key"
                        name="campaign-own-key"
                        type="password"
                        autoComplete="new-password"
                        spellCheck={false}
                        className={INPUT_MONO}
                        value={form.apiKey}
                        placeholder="Paste the key here"
                        onChange={(e) => onChange({ apiKey: e.target.value })}
                      />
                      {hasSaved ? (
                        <button type="button" className="btn-secondary shrink-0 !px-3 !py-1 text-xs" onClick={() => { onChange({ apiKey: '' }); onReplacingKey(false); }}>Keep the saved key</button>
                      ) : null}
                    </div>
                  </Field>
                ) : null}
                <Field label="Address (optional)" htmlFor="campaign-endpoint" hint="Leave empty to use the address from Setup. Only an own-key campaign can have its own.">
                  <input id="campaign-endpoint" className={INPUT_MONO} value={form.endpoint} maxLength={300} placeholder={provider.endpoint} onChange={(e) => onChange({ endpoint: e.target.value })} />
                </Field>
              </div>
            ) : null}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name shown in WhatsApp" htmlFor="campaign-username" hint="AiSensy’s own label for the contact. The person still sees your approved business name.">
            <input id="campaign-username" className={INPUT} value={form.userName} maxLength={LIMITS.userName} placeholder={`${provider.defaultUserName} (the default in Setup)`} onChange={(e) => onChange({ userName: e.target.value })} />
          </Field>
          <Field label="Source label sent to AiSensy (optional)" htmlFor="campaign-source" hint="AiSensy shows it on the contact.">
            <input id="campaign-source" className={INPUT} value={form.source} maxLength={LIMITS.source} placeholder={provider.defaultSource ?? 'e.g. landing-page form'} onChange={(e) => onChange({ source: e.target.value })} />
          </Field>
          <Field label="Same campaign to the same number again" htmlFor="campaign-repeat" hint={<>A person who already got the <b>exact same message</b> is always skipped, whatever you choose here.</>}>
            <select id="campaign-repeat" className={INPUT} value={form.repeatDays} onChange={(e) => onChange({ repeatDays: Number(e.target.value) })}>
              {choices.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </Field>
        </div>

        <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
          <input type="checkbox" className="mt-1" checked={form.tagSend} onChange={(e) => onChange({ tagSend: e.target.checked })} />
          <span>
            Also tag the person’s contact in AiSensy with the send’s name
            <span className="block text-xs text-faint">So you can find who got which send inside AiSensy too. Off by default because it adds a tag to every contact.</span>
          </span>
        </label>
      </div>
    </details>
  );
}
