import { describe, expect, it } from 'vitest';
import { stripTrackingPixels } from '@/lib/email/stripPixels';
import { buildQuotedTrail } from '@/lib/email/mime';
import { splitMessageBody } from '@/lib/conversations/messageView';

/**
 * Reading our own mail must not count as a recruiter opening it: Recruiter sends that got a reply
 * averaged 9 opens against 1.3 for the rest, because the reply quotes our email with its pixel and
 * the Inbox (and our own reply's quote) loaded it again.
 */
const PIXEL = '<img src="https://mailflowbymasai.vercel.app/api/track/rb/cmx8mbf1t097nopd4xu4nhdd1.0123456789abcdef0123" width="1" height="1" alt="" style="display:none;width:1px;height:1px;border:0;" />';
const CAMPAIGN_PIXEL = '<img src="https://mailflowbymasai.vercel.app/api/track/open/eyJjIjoiYSJ9.abc" width="1" height="1" alt="">';
const LOGO = '<img src="https://cdn.example.com/logo.png" alt="logo">';

describe('stripTrackingPixels', () => {
  it('removes our Recruiter send and campaign pixels and nothing else', () => {
    const out = stripTrackingPixels(`<p>Hi</p>${LOGO}${PIXEL}${CAMPAIGN_PIXEL}<p>Bye</p>`);
    expect(out).toBe(`<p>Hi</p>${LOGO}<p>Bye</p>`);
  });
  it('handles unquoted and single-quoted attributes, and other casing', () => {
    expect(stripTrackingPixels(`<IMG width=1 SRC='http://x.test/api/track/rb/abc.def' height=1>done`)).toBe('done');
    expect(stripTrackingPixels('<img src=http://x.test/api/track/open/t.s>ok')).toBe('ok');
  });
  it('leaves click links and similar-looking paths alone', () => {
    const html = '<a href="https://x.test/api/track/click/abc?u=1">link</a><img src="https://x.test/api/tracking/rb/zzz">';
    expect(stripTrackingPixels(html)).toBe(html);
  });
});

describe('where it is applied', () => {
  it('the quote in our reply no longer carries the pixel (the recruiter’s client would load it again)', () => {
    const trail = buildQuotedTrail([{ senderEmail: 'hr@acme.com', senderName: 'Asha', htmlBody: `<p>Thanks, interested.</p><blockquote>${PIXEL}<p>Original</p></blockquote>`, receivedAt: new Date('2026-12-04T05:00:00Z') }]);
    expect(trail).not.toContain('/api/track/');
    expect(trail).toContain('Thanks, interested.');
    expect(trail).toContain('Original');
  });
  it('the Inbox does not render the quoted pixel', () => {
    const { main, quoted } = splitMessageBody({ htmlBody: `<p>Sounds good.</p><div class="gmail_quote"><blockquote>${PIXEL}<p>Our email</p></blockquote></div>` });
    expect(`${main}${quoted ?? ''}`).not.toContain('/api/track/');
    expect(`${main}${quoted ?? ''}`).toContain('Our email');
  });
});
