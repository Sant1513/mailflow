import { describe, expect, it, vi } from 'vitest';
import { DRILL_CSV_ROWS, csvCapNotice, csvCapText, csvCell, toCsv } from '@/lib/export/csvCore';
import { csvResponse } from '@/lib/export/csv';

/** One CSV writer for every export (DASH-14, CAMP-12, INS-15, INS-32, ADM-28): formulas stopped, "first N of M" said out loud. */

describe('formula guard', () => {
  it.each(['=1+1', '+91 99999', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd'])('prefixes an apostrophe to %j', (v) => {
    expect(csvCell(v)).toMatch(/^"'/);
  });
  it('leaves ordinary text, real numbers and empty cells alone', () => {
    expect(csvCell('Asha Rao')).toBe('"Asha Rao"');
    expect(csvCell(-5)).toBe('"-5"');
    expect(csvCell(undefined)).toBe('""');
  });
  it('guards every cell of a file, header cells included', () => {
    const out = toCsv(['=Name'], [['=cmd|calc'], ['ok']]);
    expect(out).toContain(`"'=Name"`);
    expect(out).toContain(`"'=cmd|calc"`);
    expect(out).toContain('"ok"');
  });
});

describe('capped exports say so', () => {
  it('names what the file holds against what exists', () => {
    expect(csvCapText(5000, 148_003)).toBe('first 5,000 of 1,48,003 rows');
    expect(csvCapText(200, null, 'sends')).toBe('first 200 sends, there are more');
  });
  it('says nothing when the file holds the whole list', () => {
    expect(csvCapText(40, 40)).toBeNull();
    expect(csvCapNotice(40, 40)).toBeNull();
    expect(csvCapNotice(5000, 5000)).toBeNull();
  });
  it('appends the notice after a blank row, so a spreadsheet user sees it at the bottom', () => {
    const out = toCsv(['A'], [['1']], { notice: csvCapNotice(1, 9) });
    const lines = out.split('\r\n');
    expect(lines[0]).toContain('"A"');
    expect(lines[2]).toBe('');
    expect(lines[3]).toContain('NOTE: this file has only the first 1 of 9 rows');
  });
  it('the response carries the same fact in headers (for a client that never opens the file)', () => {
    const res = csvResponse('x', 'a.csv', { shown: DRILL_CSV_ROWS, total: 12_000 });
    expect(res.headers.get('X-Export-Partial')).toBe('1');
    expect(res.headers.get('X-Export-Rows')).toBe('5000');
    expect(res.headers.get('X-Export-Total')).toBe('12000');
    const full = csvResponse('x', 'a.csv', { shown: 3, total: 3 });
    expect(full.headers.get('X-Export-Partial')).toBe('0');
  });
});

// Reports > signing export: the same writer, India-day bounds, hours with a decimal.
const db = { signingRequest: { count: vi.fn(), findMany: vi.fn() } };
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/auth/session', () => ({ requireSession: vi.fn(async () => ({ workspaceId: 'w1', organizationId: 'o1', role: 'ADMIN' })) }));

describe('Reports signing export (INS-15)', () => {
  it('stops formulas, writes IST, counts through the To day and says when it is partial', async () => {
    const { GET } = await import('@/app/api/reports/export/route');
    db.signingRequest.count.mockResolvedValue(3);
    db.signingRequest.findMany.mockResolvedValue([
      { id: 's1', title: '=HYPERLINK("x")', recipientName: '+91 Asha', recipientEmail: 'a@x.com', status: 'SIGNED', sentAt: new Date('2026-12-01T00:00:00Z'), signedAt: new Date('2026-12-01T00:24:00Z'), reminderCount: 0 },
      { id: 's2', title: 'Offer', recipientName: 'B', recipientEmail: 'b@x.com', status: 'SENT', sentAt: new Date('2026-12-02T10:00:00Z'), signedAt: null, reminderCount: 2 },
    ]);
    const res = await GET(new Request('http://x/api/reports/export?from=2026-12-01&to=2026-12-09'), {} as never);
    const where = db.signingRequest.findMany.mock.calls[0]![0].where;
    expect(where.sentAt.gte.toISOString()).toBe('2026-11-30T18:30:00.000Z'); // 1 Dec 00:00 IST
    expect(where.sentAt.lt.toISOString()).toBe('2026-12-09T18:30:00.000Z'); // the whole of 9 Dec
    const body = await res.text();
    expect(body).toContain(`"'=HYPERLINK(""x"")"`);
    expect(body).toContain(`"'+91 Asha"`);
    expect(body).toContain('"0.4"'); // 24 minutes, not a rounded 0
    expect(body).toContain('01 Dec 2026');
    expect(body).toContain('NOTE: this file has only the first 2 of 3 documents');
    expect(res.headers.get('X-Export-Partial')).toBe('1');
  });
});
