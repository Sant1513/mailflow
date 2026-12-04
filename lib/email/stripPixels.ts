/**
 * Our own open pixels (/api/track/rb/… for Recruiter sends, /api/track/open/… for campaigns and
 * Quick Send) travel inside the quoted copy of our email in every reply and bounce notice. Showing
 * such a message in the Inbox loaded the pixel in the reader's own browser, and quoting it in a reply
 * made the recruiter's mail client load it again, each time counting as an "open" of the original:
 * Recruiter sends that got a reply averaged 9 opens against 1.3 for the rest (4 Dec 2026).
 * Removed wherever stored mail is shown or quoted, so reading our own mail never counts as a reader.
 */
const OUR_PIXEL = /<img\b[^>]*\bsrc\s*=\s*["']?[^"'>\s]*\/api\/track\/(?:rb|open)\/[^"'>\s]*["']?[^>]*>/gi;

export function stripTrackingPixels(html: string): string {
  return html.replace(OUR_PIXEL, '');
}
