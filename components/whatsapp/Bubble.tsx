import type { ReactNode } from 'react';
import { formatPieces } from '@/lib/whatsapp/render';
import type { CampaignParam } from '@/lib/whatsapp/values';

/**
 * A WhatsApp message bubble: the one place MailFlow uses WhatsApp's own green (light and dark). Used for previews in the campaign editor, the
 * check table and the send detail, so everyone sees the message the way the person will.
 */
export function Bubble({ header, children, footer, button, time }: { header?: string | null; children: ReactNode; footer?: string | null; button?: string | null; time?: string }) {
  return (
    <div className="max-w-[340px]">
      <div className="relative whitespace-pre-wrap break-words rounded-[10px] rounded-bl-[2px] bg-[#d9fdd3] px-2.5 pb-1.5 pt-2 text-[14px] leading-[1.4] text-[#111b21] shadow-[0_1px_1px_rgba(0,0,0,.13)] dark:bg-[#005c4b] dark:text-[#e9edef]">
        {header ? <span className="mb-1 block font-bold">{header}</span> : null}
        {children}
        {footer ? <span className="mt-1.5 block text-[12.5px] text-[#667781] dark:text-[#8696a0]">{footer}</span> : null}
        <span className="mt-0.5 block text-right text-[11px] text-[#667781] dark:text-[#8696a0]">{time ?? '6:03 PM'}</span>
      </div>
      {button ? <div className="mt-1 rounded-[10px] bg-[#d9fdd3] py-1.5 text-center text-[13.5px] font-medium text-[#027eb5] shadow-[0_1px_1px_rgba(0,0,0,.13)] dark:bg-[#005c4b] dark:text-[#53bdeb]">{button}</div> : null}
    </div>
  );
}

const LINK = 'text-[#027eb5] underline dark:text-[#53bdeb]';

/** Text the way WhatsApp shows it: *bold*, _italic_, ~strike~, ```mono``` and links. */
export function FormattedText({ text }: { text: string }) {
  return (
    <>
      {formatPieces(text).map((p, i) =>
        p.kind === 'bold' ? <strong key={i}>{p.text}</strong>
        : p.kind === 'italic' ? <em key={i}>{p.text}</em>
        : p.kind === 'strike' ? <s key={i}>{p.text}</s>
        : p.kind === 'mono' ? <code key={i} className="font-mono text-[13px]">{p.text}</code>
        : p.kind === 'link' ? <span key={i} className={LINK}>{p.text}</span>
        : <span key={i}>{p.text}</span>,
      )}
    </>
  );
}

/** The approved text with each {{n}} replaced by its value; `highlight` marks the filled values (yellow) and missing ones (red). */
export function BodyWithValues({ bodyText, values, highlight = false }: { bodyText: string; values: Array<{ n: number; label: string; value: string; empty: boolean }>; highlight?: boolean }) {
  const parts = bodyText.split(/(\{\{\s*\d+\s*\}\})/g);
  return (
    <>
      {parts.map((part, i) => {
        const m = /^\{\{\s*(\d+)\s*\}\}$/.exec(part);
        if (!m) return <FormattedText key={i} text={part} />;
        const v = values.find((x) => x.n === Number(m[1]));
        if (!v) return <mark key={i} className="rounded-[3px] bg-[#ffc9c9] px-0.5 italic text-[#8a1c1c]">{part}</mark>;
        const shown = v.empty ? `[${v.label} missing]` : v.value;
        const link = !v.empty && /^https?:\/\//i.test(v.value);
        const inner = link ? <span className={LINK}>{shown}</span> : shown;
        if (!highlight) return <span key={i}>{inner}</span>;
        return <mark key={i} className={`rounded-[3px] px-0.5 text-inherit ${v.empty ? 'bg-[#ffc9c9] italic text-[#8a1c1c]' : 'bg-[#fff3a8] dark:bg-[rgba(255,226,102,.28)]'}`}>{inner}</mark>;
      })}
    </>
  );
}

/** The value slots of a campaign filled from its examples (for the preview next to the editor). */
export function exampleValues(params: CampaignParam[]): Array<{ n: number; label: string; value: string; empty: boolean }> {
  return params.map((p) => ({ n: p.n, label: p.label || `Value ${p.n}`, value: p.example || '', empty: !p.example }));
}
