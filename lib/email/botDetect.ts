/**
 * Telling people from machines in open/click tracking. Corporate and college mail systems run
 * link scanners (Microsoft Safe Links, Mimecast, Proofpoint, Barracuda…) that "click" every link
 * the moment a message arrives, and chat apps fetch links to build previews. Counted as real,
 * they make a campaign look far more engaging than it is. Every hit is still stored; automated
 * ones are flagged and left out of open/click numbers.
 *
 * Gmail's image proxy ("GoogleImageProxy") is NOT a bot: Gmail fetches images when the person
 * opens the email, so it is a real open (unless it lands in the first minute after sending).
 *
 * What this app's own tracking data showed (4 Dec 2026, 4,900 campaign opens with user agent and
 * address): Microsoft's mail-security fleet fetches the pixel 3-60 s after sending with an ordinary
 * Windows Chrome user agent (Chrome/109) or an "Edge/12" one, from cloud addresses, so the old
 * "seconds" test (5 s) and the user-agent list missed almost all of it; and Apple Mail Privacy
 * Protection loads every image through a relay with the bare user agent "Mozilla/5.0" whether or not
 * the email is read. Both are flagged here.
 */

const AUTOMATED_AGENTS: [RegExp, string][] = [
  [/safelinks|microsoft office|ms-office|outlook-ios-linkpreview|bingpreview|microsoft-?defender/i, 'Microsoft link scanner'],
  [/barracuda|proofpoint|urldefense|mimecast|symantec|trend ?micro|fortiguard|forcepoint|sophos|ironport|cisco|zscaler|checkpoint|cloudmark|spamhaus/i, 'email security scanner'],
  [/slackbot|facebookexternalhit|whatsapp|telegrambot|skypeuripreview|discordbot|linkedinbot|twitterbot|embedly|iframely/i, 'chat app link preview'],
  [/Edge\/12\.246/, 'Microsoft Defender scanner'],
  [/headlesschrome|phantomjs|puppeteer|playwright|selenium/i, 'headless browser'],
  [/python-requests|python-urllib|aiohttp|curl\/|wget|go-http-client|java\/|okhttp|apache-httpclient|axios|node-fetch|undici|libwww|httpclient/i, 'script or server'],
  [/\b(bot|crawler|spider|scanner|preview|monitor|checker|validator)\b/i, 'bot'],
];

/** A click this soon after the email was sent is a scanner, not a person. */
export const CLICK_TOO_FAST_MS = 15_000;
/**
 * An open this soon after sending is a prefetch or a mail-security scanner, not a reader. Measured
 * on 38,000 first opens of Recruiter sends: 67% arrived 5-30 s after sending and the rate falls off
 * a cliff after one minute (53 per second before, 3 per second after).
 */
export const OPEN_TOO_FAST_MS = 60_000;
/** Opens of one email closer together than this are one reading (images are fetched again on every view). */
export const OPEN_SESSION_GAP_MS = 30 * 60_000;
/** Microsoft's scanner fleet comes back for a second pass within this long. */
const SCANNER_SECOND_PASS_MS = 10 * 60_000;
const WINDOWS_SCANNER_UA = /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/109\.0\.0\.0 Safari\/537\.36$/;
const APPLE_MPP_REASON = 'Apple Mail Privacy Protection (loads images without the email being read)';
/** Different links clicked within this window: a scanner clicking everything. */
export const CLICK_BURST_MS = 5_000;

export interface TrackingHit {
  type: 'OPEN' | 'CLICK';
  userAgent: string | null;
  /** When the email was sent; null if unknown. */
  sentAt: Date | null;
  at: Date;
}

/** Returns the reason the hit looks automated, or null for a person. */
export function automatedReason(hit: TrackingHit): string | null {
  const ua = hit.userAgent?.trim() ?? '';
  if (!ua) return 'no browser identification';
  const gmailProxy = /googleimageproxy/i.test(ua); // Gmail opening images for the reader
  if (!gmailProxy) {
    for (const [pattern, reason] of AUTOMATED_AGENTS) if (pattern.test(ua)) return reason;
    if (hit.type === 'OPEN' && ua === 'Mozilla/5.0') return APPLE_MPP_REASON;
  }
  if (hit.sentAt) {
    const age = hit.at.getTime() - hit.sentAt.getTime();
    if (hit.type === 'CLICK' && age >= 0 && age < CLICK_TOO_FAST_MS) return 'clicked within seconds of delivery';
    // A hit just before the send was stamped is a scanner too; one long before means a wrong send time, so it is left alone.
    if (hit.type === 'OPEN' && age > -OPEN_TOO_FAST_MS && age < OPEN_TOO_FAST_MS) return 'opened within a minute of sending';
    if (hit.type === 'OPEN' && !gmailProxy && age >= 0 && age < SCANNER_SECOND_PASS_MS && WINDOWS_SCANNER_UA.test(ua)) return 'Microsoft Defender scanner';
  }
  return null;
}

/** Where open/click numbers count people only. Spread into Prisma `where` clauses. */
export const HUMAN_ONLY = { automated: false } as const;
