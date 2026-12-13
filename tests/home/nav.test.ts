import { describe, expect, it } from 'vitest';
import { MAIL_NAV, activeNavHref, productForPath } from '@/lib/products';
import { FILTERABLE_PATHS, carryQuery, pickGlobalQuery, withFilterQuery } from '@/lib/home/filters';
import { MAIL_GROUPS, NAV_ICON } from '@/components/nav/navMeta';
import { agoText, fmtPct, istStamp } from '@/components/home/format';

describe('Home and Deliverability & Health in the navigation', () => {
  it('both pages belong to Mail and appear in the sidebar groups, with an icon', () => {
    for (const href of ['/home', '/deliverability-health']) {
      expect(productForPath(href)).toBe('mail');
      expect(MAIL_NAV.some((i) => i.href === href)).toBe(true);
      expect(MAIL_GROUPS.some((g) => g.hrefs.includes(href))).toBe(true);
      expect(NAV_ICON[href]).toBeTruthy();
    }
  });

  it('the new health page does not light up (or get lit by) the old Deliverability item', () => {
    expect(activeNavHref('/deliverability-health', MAIL_NAV)).toBe('/deliverability-health');
    expect(activeNavHref('/deliverability', MAIL_NAV)).toBe('/deliverability');
    expect(activeNavHref('/home', MAIL_NAV)).toBe('/home');
    expect(activeNavHref('/dashboard', MAIL_NAV)).toBe('/dashboard');
  });

  it('every page that carries the filters is a Mail page that exists in the navigation', () => {
    for (const p of FILTERABLE_PATHS) {
      expect(productForPath(p)).toBe('mail');
      expect(MAIL_NAV.some((i) => i.href === p)).toBe(true);
    }
  });

  it('the sidebar adds the filters only to pages that read them, and never twice', () => {
    const q = pickGlobalQuery(new URLSearchParams('days=7&compare=week&scope=ws&channel=quick&q=ignored&page=3'));
    expect(q).toBe('days=7&compare=week&scope=ws&channel=quick');
    expect(withFilterQuery('/home', q)).toBe('/home?days=7&compare=week&scope=ws&channel=quick');
    expect(withFilterQuery('/deliverability-health', q)).toContain('days=7');
    expect(withFilterQuery('/inbox', q)).toBe('/inbox');
    expect(withFilterQuery('/campaigns', q)).toBe('/campaigns');
    expect(withFilterQuery('/home?days=30', q)).toBe('/home?days=30');
    expect(withFilterQuery('/home', '')).toBe('/home');
  });
});

describe('what the sidebar carries', () => {
  const sp = (s: string) => new URLSearchParams(s);
  it('carries only the filters, and only from a page that reads them', () => {
    expect(carryQuery('/home', sp('days=7&channel=quick&tab=x'), { canSeeOrg: false })).toBe('days=7&channel=quick');
    expect(carryQuery('/inbox', sp('days=7'), { canSeeOrg: false })).toBe('');
    expect(carryQuery(null, sp('days=7'), { canSeeOrg: false })).toBe('');
    expect(carryQuery('/home', sp(''), { canSeeOrg: false })).toBe('');
  });
  it('a Super Admin keeps the scope they are looking at, even when the address leaves it out', () => {
    // Home opens on the organization; the Dashboard on the workspace: leaving either must not change what the next page shows.
    expect(carryQuery('/home', sp(''), { canSeeOrg: true })).toBe('scope=org');
    expect(carryQuery('/deliverability-health', sp('days=7'), { canSeeOrg: true })).toBe('days=7&scope=org');
    expect(carryQuery('/dashboard', sp(''), { canSeeOrg: true })).toBe('scope=ws');
    expect(carryQuery('/dashboard', sp('scope=org&days=90'), { canSeeOrg: true })).toBe('days=90&scope=org');
    expect(carryQuery('/home', sp('scope=ws'), { canSeeOrg: true })).toBe('scope=ws');
    expect(carryQuery('/inbox', sp(''), { canSeeOrg: true })).toBe('');
  });
});

describe('display helpers', () => {
  it('formats rates and times in words a person reads', () => {
    expect(fmtPct(null)).toBe('—');
    expect(fmtPct(5)).toBe('5%');
    expect(fmtPct(13.3)).toBe('13.3%');
    const now = '2026-12-14T10:00:00.000Z';
    expect(agoText(null, now)).toBe('never');
    expect(agoText('2026-12-14T09:59:30.000Z', now)).toBe('just now');
    expect(agoText('2026-12-14T09:20:00.000Z', now)).toBe('40 min ago');
    expect(agoText('2026-12-14T04:00:00.000Z', now)).toBe('6 h ago');
    expect(agoText('2026-12-09T10:00:00.000Z', now)).toBe('5 days ago');
    expect(istStamp('2026-12-14T10:00:00.000Z')).toMatch(/3:30/);
    expect(istStamp(null)).toBe('—');
  });
});
