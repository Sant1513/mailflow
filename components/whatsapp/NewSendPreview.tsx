'use client';

import type { CampaignView } from '@/lib/whatsapp/campaign';
import { CATEGORY_LABEL } from '@/lib/whatsapp/campaign';
import type { CheckedRowDTO } from '@/lib/whatsapp/sends';
import type { ReactNode } from 'react';
import { formatPieces, renderBody } from '@/lib/whatsapp/render';
import { Bubble, FormattedText } from '@/components/whatsapp/Bubble';

const TONE_TEXT = { ok: 'text-success', warn: 'text-warning', bad: 'text-primary' } as const;

const LINK = 'text-[#027eb5] underline dark:text-[#53bdeb]';
const OPEN = '\uE000';
const CLOSE = '\uE001';

/**
 * The text with every {{n}} filled, the values marked (yellow = from the list, red = missing), and WhatsApp's own formatting kept: a value
 * inside *stars* is still bold. (Bubble's BodyWithValues splits at each {{n}} first, so formatting that wraps a value is lost there.)
 */
function MarkedBody({ bodyText, values }: { bodyText: string; values: CheckedRowDTO['values'] }) {
  const marked = bodyText.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n: string) => `${OPEN}${n}${CLOSE}`);
  const fill = (text: string): ReactNode[] =>
    text.split(new RegExp(`${OPEN}(\\d+)${CLOSE}`)).map((part, i) => {
      if (i % 2 === 0) return part;
      const v = values.find((x) => x.n === Number(part));
      if (!v) return <mark key={i} className="rounded-[3px] bg-[#ffc9c9] px-0.5 italic text-[#8a1c1c]">{`{{${part}}}`}</mark>;
      const shown = v.empty ? `[${v.label} missing]` : v.value;
      const link = !v.empty && /^https?:\/\//i.test(v.value);
      return (
        <mark key={i} className={`rounded-[3px] px-0.5 text-inherit ${v.empty ? 'bg-[#ffc9c9] italic text-[#8a1c1c]' : 'bg-[#fff3a8] dark:bg-[rgba(255,226,102,.28)]'}`}>
          {link ? <span className={LINK}>{shown}</span> : shown}
        </mark>
      );
    });
  return (
    <>
      {formatPieces(marked).map((p, i) =>
        p.kind === 'bold' ? <strong key={i}>{fill(p.text)}</strong>
        : p.kind === 'italic' ? <em key={i}>{fill(p.text)}</em>
        : p.kind === 'strike' ? <s key={i}>{fill(p.text)}</s>
        : p.kind === 'mono' ? <code key={i} className="font-mono text-[13px]">{fill(p.text)}</code>
        : p.kind === 'link' ? <span key={i} className={LINK}>{fill(p.text)}</span>
        : <span key={i}>{fill(p.text)}</span>,
      )}
    </>
  );
}

/** The final message of one checked row, in a WhatsApp bubble, with what will happen to it underneath. */
export function NewSendPreview({ row, campaign, highlight, onHighlight, compact = false }: { row: CheckedRowDTO | null; campaign: CampaignView | null; highlight: boolean; onHighlight: (on: boolean) => void; compact?: boolean }) {
  if (!row) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        Click a row in the table to see its message exactly as the person will get it.
      </div>
    );
  }
  const note = row.willSend ? row.notes : [];
  const params: string[] = [];
  for (const v of row.values) params[v.n - 1] = v.empty ? `[${v.label} missing]` : v.value;
  return (
    <div>
      {!compact && <div className="mb-2 text-sm font-semibold text-foreground">Message for row {row.rowNo}</div>}
      {campaign ? (
        <>
          <label className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={highlight} onChange={(e) => onHighlight(e.target.checked)} />
            Highlight what came from your list
          </label>
          <Bubble header={campaign.header} footer={campaign.footer} button={campaign.buttonText}>
            {highlight ? <MarkedBody bodyText={campaign.bodyText} values={row.values} /> : <FormattedText text={renderBody(campaign.bodyText, params)} />}
          </Bubble>
          <div className="mt-2 text-xs text-muted-foreground">
            {campaign.name} · {CATEGORY_LABEL[campaign.category]}
            {row.e164 ? <> · goes to <span className="whitespace-nowrap font-medium text-foreground">{row.phoneShown}</span></> : null}
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No message to show: no campaign was found for this row.</div>
      )}
      <div className={`mt-2 text-xs font-medium ${TONE_TEXT[row.state]}`}>{row.willSend ? 'Will send' : row.message}</div>
      {note.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {note.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
    </div>
  );
}
