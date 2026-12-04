import { beforeEach, describe, expect, it, vi } from 'vitest';
import { csvCell, csvFileName, parseOpenFilter, toCsv } from '@/lib/export/csv';

/**
 * Opened / not-opened downloads: the CSV is safe to open in Excel, and the recruiter export
 * picks the right people, keeps the uploaded columns (UTM ids) and refuses per-person opens
 * for BCC sends, where one email reaches many recruiters.
 */

describe('csv helper', () => {
  it('quotes every cell, doubles quotes and stops formulas', () => {
    expect(csvCell('a "b" c')).toBe('"a ""b"" c"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+91 99')).toBe(`"'+91 99"`);
    expect(csvCell(null)).toBe('""');
    expect(csvCell(3)).toBe('"3"');
  });
  it('starts with a BOM and uses CRLF rows', () => {
    const out = toCsv(['A', 'B'], [['1', '2']]);
    expect(out.startsWith('﻿"A","B"\r\n"1","2"')).toBe(true);
  });
  it('writes dates in IST', () => {
    expect(csvCell(new Date('2026-11-11T12:56:50Z'))).toContain('06:26');
  });
  it('makes safe file names and reads the filter', () => {
    expect(csvFileName('Dec Drive Invite / First: Email', 'opened')).toBe('Dec Drive Invite First Email - opened.csv');
    expect(parseOpenFilter('opened')).toBe('opened');
    expect(parseOpenFilter('nonsense')).toBe('all');
  });
});

const db = {
  recruiterBlastRecipient: { findMany: vi.fn() },
  recruiterBlastGroup: { findMany: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/audit/log', () => ({ audit: vi.fn(async () => undefined) }));
const blast = { id: 'b1', name: 'Dec Drive Invite', mode: 'INDIVIDUAL', columns: ['Email Id', 'Link'], emailColumn: 'Email Id' };
const access = { requireBlastReader: vi.fn(async () => ({ organizationId: 'o1', workspaceId: 'w1' })), loadBlast: vi.fn(async () => blast as any) };
vi.mock('@/lib/recruiterSend/access', () => access);

const { GET } = await import('@/app/api/recruiter-blasts/[id]/export/route');
const call = (filter: string) => GET(new Request(`http://x/api/recruiter-blasts/b1/export?filter=${filter}`), { params: { id: 'b1' } });

const SENT_AT = new Date('2026-11-11T12:56:50Z');
const at = (seconds: number) => new Date(SENT_AT.getTime() + seconds * 1000);

beforeEach(() => {
  vi.clearAllMocks();
  // g1: a real reader (first hit 13 min after sending). g2: a bounced email a scanner looked at. g3: only a scanner, 8 s after sending.
  db.recruiterBlastGroup.findMany.mockResolvedValue([
    { id: 'g1', fromEmail: 'placements@masaischool.com', status: 'SENT', sentAt: SENT_AT, openCount: 2, firstOpenedAt: at(780), lastOpenedAt: at(1380), error: null },
    { id: 'g2', fromEmail: 'placements@masaischool.com', status: 'SENT', sentAt: SENT_AT, openCount: 4, firstOpenedAt: at(8), lastOpenedAt: at(2000), error: null },
    { id: 'g3', fromEmail: 'placements@masaischool.com', status: 'SENT', sentAt: SENT_AT, openCount: 3, firstOpenedAt: at(8), lastOpenedAt: at(20), error: null },
  ]);
  db.recruiterBlastRecipient.findMany.mockResolvedValue([
    { email: 'hr@acme.com', name: 'Asha', status: 'SENT', skipReason: null, groupId: 'g1', sentAt: SENT_AT, openedAt: at(780), openCount: 2, repliedAt: null, data: { 'Email Id': 'hr@acme.com', Link: 'https://x/?utm_medium=1111_2a' } },
    { email: 'gone@lionbridge.com', name: null, status: 'BOUNCED', skipReason: "Bounced: Address doesn't exist (5.1.10)", groupId: 'g2', sentAt: SENT_AT, openedAt: at(8), openCount: 4, repliedAt: null, data: {} },
    { email: 'scan@corp.com', name: null, status: 'SENT', skipReason: null, groupId: 'g3', sentAt: SENT_AT, openedAt: at(8), openCount: 3, repliedAt: null, data: {} },
  ]);
});

describe('recruiter send export', () => {
  it('opened = counted opens only: a bounced email and a scanner-only email are not openers', async () => {
    const text = await (await call('opened')).text();
    expect(text).toContain('"hr@acme.com"');
    expect(text).not.toContain('gone@lionbridge.com');
    expect(text).not.toContain('scan@corp.com');
  });
  it('not opened = delivered and no counted open (the scanner-only email is in, the bounced one is not)', async () => {
    const text = await (await call('not_opened')).text();
    expect(text).toContain('"scan@corp.com"');
    expect(text).not.toContain('hr@acme.com');
    expect(text).not.toContain('gone@lionbridge.com');
  });
  it('the bounced row exports no open, and the count is the counted one', async () => {
    const lines = (await (await call('all')).text()).replace('﻿', '').split('\r\n');
    const bounced = lines.find((l) => l.includes('gone@lionbridge.com'))!;
    expect(bounced).toContain('"Bounced"');
    expect(bounced).not.toContain('"Yes"');
    expect(bounced).toContain('"0"');
    expect(lines.find((l) => l.includes('hr@acme.com'))).toContain('"1"'); // two hits ten minutes apart = one reading
  });
  it('downloads a CSV with opened, the sending mailbox and the list’s own columns', async () => {
    const res = await call('all');
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toContain('Dec Drive Invite - recruiters all.csv');
    const text = await res.text();
    const [head, row] = text.replace('﻿', '').split('\r\n');
    expect(head).toContain('"Opened"');
    expect(head).toContain('"Link"');
    expect(head).not.toContain('"Email Id"');
    expect(row).toContain('"hr@acme.com"');
    expect(row).toContain('"Yes"');
    expect(row).toContain('"placements@masaischool.com"');
    expect(row).toContain('utm_medium=1111_2a');
  });
  it('refuses opened / not-opened for BCC sends but still exports everyone', async () => {
    access.loadBlast.mockResolvedValueOnce({ ...blast, mode: 'BCC' } as any);
    expect((await call('opened')).status).toBe(400);
    access.loadBlast.mockResolvedValueOnce({ ...blast, mode: 'BCC' } as any);
    const res = await call('all');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Opened (BCC: not tracked per person)');
  });
});
