import { istShort } from '@/lib/whatsapp/client';
import { Section, type CampaignHistoryItem } from '@/components/whatsapp/CampaignShared';

/** Every save of the campaign, newest first. A send remembers the version it used, so the past never changes. */
export function CampaignHistory({ history }: { history: CampaignHistoryItem[] }) {
  if (history.length === 0) return null;
  return (
    <Section title="History">
      <ul className="space-y-1.5 text-sm">
        {history.map((h) => (
          <li key={h.version} className="flex flex-wrap gap-x-3">
            <b className="text-foreground">Version {h.version}</b>
            <span className="text-muted-foreground">
              {h.by ?? 'Someone'} · {istShort(h.at)}
            </span>
            <span className="text-foreground">{h.summary}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">Every save is kept. A send always remembers the version it used, so editing a campaign later never changes the past.</p>
    </Section>
  );
}
