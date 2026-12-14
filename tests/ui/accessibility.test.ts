import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { trapTarget } from '@/lib/ui/focusTrap';
import { pageTitle } from '@/lib/ui/pageTitle';

/** Package A, item 0.11: VIS-09 contrast, VIS-11 axis, VIS-12 names, VIS-13 hit area, VIS-14 titles + skip link, VIS-15 focus trap. */

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// ── colour maths (WCAG 2.x relative luminance) ──
function hsl(h: number, s: number, l: number): [number, number, number] {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((x) => Math.round(x * 255)) as [number, number, number];
}
const lum = ([r, g, b]: number[]) => {
  const c = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * c(r!) + 0.7152 * c(g!) + 0.0722 * c(b!);
};
const ratio = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const css = src('app/globals.css');
const block = (name: ':root' | '.dark') => {
  const start = css.indexOf(`\n${name} {`);
  return css.slice(start, css.indexOf('\n}', start));
};
const token = (b: string, name: string): [number, number, number] => {
  const m = new RegExp(`--${name}:\\s*(\\d+(?:\\.\\d+)?) (\\d+(?:\\.\\d+)?)% (\\d+(?:\\.\\d+)?)%`).exec(b);
  if (!m) throw new Error(`token --${name} not found`);
  return hsl(Number(m[1]), Number(m[2]), Number(m[3]));
};

describe('VIS-09: caption colour reads on every surface', () => {
  it.each([[':root', ['card', 'background', 'elevated', 'muted']], ['.dark', ['card', 'background', 'elevated', 'muted']]] as const)('%s --faint is at least 4.6:1', (name, surfaces) => {
    const b = block(name);
    const faint = token(b, 'faint');
    for (const s of surfaces) expect(ratio(faint, token(b, s))).toBeGreaterThanOrEqual(4.6);
  });
  it('the campaign series is a solid colour that is at least 3:1 on the card in both themes', () => {
    expect(src('app/(app)/dashboard/page.tsx')).toMatch(/const CAMPAIGN_COLOR = 'hsl\(var\(--primary\)\)';/);
    expect(src('components/dashboard/Widgets.tsx')).not.toContain("'hsl(var(--primary) / 0.5)'");
    expect(ratio(token(block(':root'), 'primary'), token(block(':root'), 'card'))).toBeGreaterThanOrEqual(3);
    expect(ratio(token(block('.dark'), 'primary'), token(block('.dark'), 'card'))).toBeGreaterThanOrEqual(3);
  });
});

describe('VIS-11: the sending chart\'s Y axis is not cut off', () => {
  it('no negative left margin eats the axis labels', () => {
    const w = src('components/dashboard/Widgets.tsx');
    expect(w).not.toMatch(/margin=\{\{[^}]*left: -\d+/);
    expect(w).toMatch(/<YAxis[^>]*width=\{40\}/);
  });
});

describe('VIS-12: form controls have names', () => {
  it('the Performance filters and the Inbox assignee selects carry an aria-label', () => {
    const perf = src('app/(app)/performance/page.tsx');
    for (const l of ['Agent', 'Status', 'Tag']) expect(perf).toContain(`aria-label="${l}"`);
    const inbox = src('app/(app)/inbox/page.tsx');
    expect(inbox).toContain('aria-label="Assignee"');
    expect(inbox).toContain('aria-label="Assign the selected conversations to"');
  });
  it('a drill inside a tile is no longer nested in the tile\'s own drill button', () => {
    const reports = src('app/(app)/reports/page.tsx');
    // The subtitle (which may hold Drills) renders after, not inside, the tile's <Drill block>.
    expect(reports).toMatch(/<Drill spec=\{drill\} block>\{head\}<\/Drill>/);
    const ledger = src('components/admin/SendLedger.tsx');
    expect(ledger).not.toMatch(/role="button" tabIndex=\{0\} onClick=\{toggleType\}/);
    expect(ledger).toContain('aria-pressed={on}');
  });
});

describe('VIS-13: drill numbers have a hit area of at least 24 px', () => {
  it('inline triggers are padded without changing the layout', () => {
    const d = src('components/drill/Drill.tsx');
    expect(d).toContain("export const HIT_AREA = '-mx-1 px-1 py-1.5'");
    expect(d).toContain('${HIT_AREA}');
  });
});

describe('VIS-14: page titles and the skip link', () => {
  it('each page names itself, and a page below a list names the thing', () => {
    expect(pageTitle('/dashboard')).toBe('Dashboard — MailFlow');
    expect(pageTitle('/campaigns')).toBe('Campaigns — MailFlow');
    expect(pageTitle('/campaigns/cmx5r2qu')).toBe('Campaign — MailFlow');
    expect(pageTitle('/documents/analytics')).toBe('Signing analytics — MailFlow');
    expect(pageTitle('/documents/abc123')).toBe('Document — MailFlow');
    expect(pageTitle('/admin/audit-logs/')).toBe('Audit logs — MailFlow');
    expect(pageTitle('/quick-send-follow-up')).toBe('Quick Send follow-up — MailFlow');
    expect(pageTitle('/something-new')).toBe('MailFlow');
    expect(pageTitle(null)).toBe('MailFlow');
  });
  it('titles are distinct across the main pages', () => {
    const paths = ['/dashboard', '/inbox', '/campaigns', '/templates', '/batches', '/reports', '/history', '/performance', '/suppressions', '/admin/users', '/admin/audit-logs', '/settings'];
    expect(new Set(paths.map(pageTitle)).size).toBe(paths.length);
  });
  it('the app shell starts with a skip link to the main region and sets the title', () => {
    const layout = src('app/(app)/layout.tsx');
    expect(layout.indexOf('href="#main-content"')).toBeGreaterThan(-1);
    expect(layout.indexOf('href="#main-content"')).toBeLessThan(layout.indexOf('<AppNav'));
    expect(layout).toContain('<main id="main-content" tabIndex={-1}');
    expect(layout).toContain('<RouteTitle />');
  });
});

describe('VIS-15: Tab stays inside the drill dialog', () => {
  it('wraps from the last control to the first, and Shift+Tab the other way', () => {
    expect(trapTarget(5, 4, false)).toBe(0);
    expect(trapTarget(5, 0, true)).toBe(4);
  });
  it('lets the browser move focus in the middle', () => {
    expect(trapTarget(5, 2, false)).toBeNull();
    expect(trapTarget(5, 2, true)).toBeNull();
  });
  it('pulls focus back in when it is outside the dialog (on the page behind, or the dialog itself)', () => {
    expect(trapTarget(5, -1, false)).toBe(0);
    expect(trapTarget(5, -1, true)).toBe(4);
  });
  it('does nothing for a dialog with no controls', () => {
    expect(trapTarget(0, -1, false)).toBeNull();
  });
  it('the drill panel uses it', () => {
    const d = src('components/drill/Drill.tsx');
    expect(d).toContain("import { trapTab } from '@/lib/ui/focusTrap'");
    expect(d).toContain('trapTab(e, dialogRef.current)');
    expect(d).toContain('ref={dialogRef}');
  });
});
