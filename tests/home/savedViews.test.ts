import { describe, expect, it } from 'vitest';
import { MAX_VIEWS, NAME_MAX, addView, removeView, sanitizeQuery, validateNewView } from '@/lib/home/savedViews';
import { parseOrgSettings } from '@/lib/settings/org-schema';

describe('saved views: what the browser may send', () => {
  it('keeps only the global filter keys with valid values, in a fixed order', () => {
    expect(sanitizeQuery('channel=recruiter&days=7&campaignId=abc&compare=week&scope=org&evil=1')).toBe('days=7&compare=week&scope=org&channel=recruiter');
    expect(sanitizeQuery('?from=2026-12-01&to=2026-12-10')).toBe('from=2026-12-01&to=2026-12-10');
  });

  it('drops values it does not know instead of storing them', () => {
    expect(sanitizeQuery('days=13&compare=yearly&scope=everyone&channel=sms')).toBe('');
    expect(sanitizeQuery('from=yesterday&to=<script>')).toBe('');
    expect(sanitizeQuery('channel=all')).toBe('');
  });

  it('a custom range wins over a preset', () => {
    expect(sanitizeQuery('days=7&from=2026-12-01&to=2026-12-05')).toBe('from=2026-12-01&to=2026-12-05');
  });

  it('validates the name and the page', () => {
    expect(validateNewView({ name: '   ', path: '/home', query: '' })).toMatchObject({ ok: false });
    expect(validateNewView({ name: 'x'.repeat(NAME_MAX + 1), path: '/home', query: '' })).toMatchObject({ ok: false });
    expect(validateNewView({ name: 'Weekly', path: '/admin/users', query: '' })).toMatchObject({ ok: false });
    expect(validateNewView({ name: 'Weekly', path: 'https://evil.example/home', query: '' })).toMatchObject({ ok: false });
    expect(validateNewView({ name: '  Last   week  ', path: '/home', query: 'days=7&x=1' })).toEqual({ ok: true, view: { name: 'Last week', path: '/home', query: 'days=7' } });
  });
});

describe('saved views: the list', () => {
  const at = new Date('2026-12-14T10:00:00Z');
  const v = (name: string, path = '/home') => ({ name, path, query: 'days=7' });

  it('adds, and replaces a view of the same name on the same page', () => {
    const a = addView([], v('Weekly'), 'v1', at);
    expect(a.ok && a.views.map((x) => x.id)).toEqual(['v1']);
    const b = addView(a.ok ? a.views : [], { ...v('weekly'), query: 'days=30' }, 'v2', at);
    expect(b.ok && b.views).toEqual([{ id: 'v2', name: 'weekly', path: '/home', query: 'days=30', createdAt: at.toISOString() }]);
    const c = addView(b.ok ? b.views : [], v('Weekly', '/reports'), 'v3', at);
    expect(c.ok && c.views.length).toBe(2);
  });

  it('stops at the limit and says why', () => {
    let list: ReturnType<typeof removeView> = [];
    for (let i = 0; i < MAX_VIEWS; i++) {
      const r = addView(list, v(`View ${i}`), `v${i}`, at);
      if (!r.ok) throw new Error('should fit');
      list = r.views;
    }
    const over = addView(list, v('One too many'), 'vx', at);
    expect(over).toMatchObject({ ok: false });
    // Replacing a name is still allowed at the limit.
    expect(addView(list, v('View 3'), 'vy', at)).toMatchObject({ ok: true });
  });

  it('removes by id and leaves the rest', () => {
    const list = [{ id: 'a', name: 'A', path: '/home', query: '', createdAt: '' }, { id: 'b', name: 'B', path: '/home', query: '', createdAt: '' }];
    expect(removeView(list, 'a').map((x) => x.id)).toEqual(['b']);
    expect(removeView(list, 'zzz')).toEqual(list);
  });
});

describe('saved views in the organisation settings', () => {
  it('survive a settings parse, so a settings save does not drop them', () => {
    const views = { user1: [{ id: 'v1', name: 'Weekly', path: '/home', query: 'days=7', createdAt: '2026-12-14T10:00:00.000Z' }] };
    expect(parseOrgSettings({ savedViews: views }).savedViews).toEqual(views);
  });

  it('default to none for an organisation that never saved one', () => {
    expect(parseOrgSettings({}).savedViews).toEqual({});
    expect(parseOrgSettings(null).savedViews).toEqual({});
  });

  it('a malformed stored value falls back to defaults rather than breaking every settings read', () => {
    expect(parseOrgSettings({ savedViews: 'nope' }).savedViews).toEqual({});
  });
});
