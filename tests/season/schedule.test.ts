import { describe, expect, it } from 'vitest';
import { SEASONS, SEASON_IDS, SEASON_OFF_KEY, SEASON_PREVIEW_KEY, activeSeason, countdownTo, NEW_YEAR_MIDNIGHT_IST, resolveSeason, seasonInitScript } from '@/lib/season/schedule';

/** 20 Dec 2026 at the given India clock time. */
const ist = (ymd: string, hm = '12:00') => new Date(`${ymd}T${hm}:00+05:30`);

describe('which festive look is on', () => {
  it('runs one look after the other, from today (20 Dec) to 4 Jan, and is normal from 5 Jan', () => {
    expect(activeSeason(ist('2026-12-19', '23:59'))).toBeNull();
    expect(activeSeason(ist('2026-12-20', '00:00'))?.id).toBe('evergreen');
    expect(activeSeason(ist('2026-12-26', '23:59'))?.id).toBe('evergreen');
    expect(activeSeason(ist('2026-12-27', '00:00'))?.id).toBe('frost');
    expect(activeSeason(ist('2026-12-29', '23:59'))?.id).toBe('frost');
    expect(activeSeason(ist('2026-12-30', '00:00'))?.id).toBe('midnight');
    expect(activeSeason(ist('2027-01-01', '23:59'))?.id).toBe('midnight');
    expect(activeSeason(ist('2027-01-02', '00:00'))?.id).toBe('aqua');
    expect(activeSeason(ist('2027-01-04', '23:59'))?.id).toBe('aqua');
    expect(activeSeason(ist('2027-01-05', '00:00'))).toBeNull();
  });

  it('goes by India days: late evening UTC on 26 Dec is already 27 Dec in India', () => {
    expect(activeSeason(new Date('2026-12-26T18:29:59Z'))?.id).toBe('evergreen');
    expect(activeSeason(new Date('2026-12-26T18:30:00Z'))?.id).toBe('frost');
    expect(activeSeason(new Date('2027-01-04T18:29:59Z'))?.id).toBe('aqua');
    expect(activeSeason(new Date('2027-01-04T18:30:00Z'))).toBeNull();
  });

  it('removes itself: no look is on for any day after 4 Jan 2027 or before 20 Dec 2026', () => {
    for (let d = 5; d <= 31; d++) expect(activeSeason(ist(`2027-01-${String(d).padStart(2, '0')}`))).toBeNull();
    expect(activeSeason(ist('2027-06-15'))).toBeNull();
    expect(activeSeason(ist('2027-12-25'))).toBeNull();
    expect(activeSeason(ist('2026-12-01'))).toBeNull();
  });

  it('has no gaps and no overlaps between the looks', () => {
    const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
    for (let i = 0; i < SEASONS.length; i++) {
      const s = SEASONS[i]!;
      expect(s.from <= s.to).toBe(true);
      if (i > 0) expect(days(SEASONS[i - 1]!.to, s.from)).toBe(1);
    }
    expect(SEASON_IDS).toEqual(['evergreen', 'frost', 'midnight', 'aqua']);
  });
});

describe('which look is painted', () => {
  it('is the date look, a preview of this tab, or nothing when the person switched it off', () => {
    expect(resolveSeason('evergreen', null, false)).toBe('evergreen');
    expect(resolveSeason('evergreen', 'aqua', false)).toBe('aqua');
    expect(resolveSeason('evergreen', 'nonsense', false)).toBe('evergreen');
    expect(resolveSeason('evergreen', 'aqua', true)).toBeNull();
    // after the last day nothing is active, so a leftover preview or setting shows nothing
    expect(resolveSeason(null, 'aqua', false)).toBeNull();
  });
});

describe('the first-paint script', () => {
  /** Runs the script against a fake page and says what it set. */
  function run(active: 'evergreen' | 'frost' | 'midnight' | 'aqua', opts: { url?: string; off?: boolean; preview?: string } = {}) {
    const attrs = new Map<string, string>();
    const session = new Map<string, string>(opts.preview ? [[SEASON_PREVIEW_KEY, opts.preview]] : []);
    const local = new Map<string, string>(opts.off ? [[SEASON_OFF_KEY, 'off']] : []);
    const storage = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    const document = { documentElement: { setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k) } };
    const location = { search: opts.url ?? '' };
    new Function('document', 'location', 'sessionStorage', 'localStorage', 'URLSearchParams', seasonInitScript(active))(document, location, storage(session), storage(local), URLSearchParams);
    return { attrs: Object.fromEntries(attrs), session };
  }

  it('paints the date look and remembers which look is active', () => {
    expect(run('frost').attrs).toEqual({ 'data-season-active': 'frost', 'data-season': 'frost' });
  });
  it('paints nothing for a person who switched it off, but still says which look is active', () => {
    expect(run('frost', { off: true }).attrs).toEqual({ 'data-season-active': 'frost' });
  });
  it('previews another look from ?season= for this tab, and ?season=clear goes back', () => {
    const a = run('frost', { url: '?season=aqua' });
    expect(a.attrs['data-season']).toBe('aqua');
    expect(a.session.get(SEASON_PREVIEW_KEY)).toBe('aqua');
    expect(run('frost', { preview: 'midnight' }).attrs['data-season']).toBe('midnight');
    expect(run('frost', { preview: 'midnight', url: '?season=clear' }).attrs['data-season']).toBe('frost');
    expect(run('frost', { url: '?season=bogus' }).attrs['data-season']).toBe('frost');
  });
});

describe('the midnight countdown', () => {
  it('counts down to 00:00 on 1 Jan in India and stops at zero', () => {
    const c = countdownTo(NEW_YEAR_MIDNIGHT_IST, ist('2026-12-30', '22:58'));
    expect(c).toEqual({ days: 1, hours: 1, minutes: 2, seconds: 0, done: false });
    expect(countdownTo(NEW_YEAR_MIDNIGHT_IST, ist('2026-12-31', '23:59')).seconds).toBe(0);
    expect(countdownTo(NEW_YEAR_MIDNIGHT_IST, ist('2027-01-01', '00:00')).done).toBe(true);
    expect(countdownTo(NEW_YEAR_MIDNIGHT_IST, ist('2027-01-01', '10:00')).done).toBe(true);
  });
});
