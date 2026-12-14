import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// A stand-in database that records every query, so we can check each number's list is filtered the way the number is.
const db = vi.hoisted(() => {
  const calls: Record<string, unknown[]> = {};
  const answers: Record<string, unknown> = {};
  const model = (name: string) =>
    new Proxy({}, {
      get: (_t, method) => (arg: unknown) => {
        const key = `${name}.${String(method)}`;
        (calls[key] ??= []).push(arg);
        if (key in answers) return Promise.resolve(answers[key]);
        if (method === 'count') return Promise.resolve(0);
        if (method === 'findFirst' || method === 'findUnique') return Promise.resolve(null);
        return Promise.resolve([]);
      },
    });
  const prisma = new Proxy({}, {
    get: (_t, name) => {
      if (name === '$queryRaw') return () => Promise.resolve([]);
      return model(String(name));
    },
  });
  return { calls, answers, prisma };
});
vi.mock('@/lib/db/client', () => ({ prisma: db.prisma }));

import { recruiterRepliedWhere } from '@/lib/metrics/recruiter';
import { DRILL_KINDS, DrillError, deviceOf, drillCsv, loadDrill, type DrillQuery, type DrillResult } from '@/lib/analytics/drill';

const query = (over: Partial<DrillQuery> = {}): DrillQuery => ({
  kind: 'emails-sent',
  scope: { workspaceId: 'w1' },
  organizationId: 'o1',
  isSuperAdmin: false,
  isAdmin: false,
  page: 1,
  skip: 0,
  take: 25,
  withBody: false,
  params: new URLSearchParams(),
  ...over,
});
/** The `where` of the last query of this kind. */
const last = (key: string) => ((db.calls[key] ?? []).at(-1) as { where?: Record<string, any> } | undefined)?.where;

beforeEach(() => {
  for (const k of Object.keys(db.calls)) delete db.calls[k];
  for (const k of Object.keys(db.answers)) delete db.answers[k];
});

describe('loadDrill: who may open what', () => {
  it('rejects a list that does not exist', async () => {
    await expect(loadDrill(query({ kind: 'nope' }))).rejects.toBeInstanceOf(DrillError);
  });

  it('keeps the organization-wide lists for a Super Admin', async () => {
    for (const kind of ['users', 'workspaces', 'audit-actions', 'ledger', 'ledger-replies', 'ledger-opens', 'ledger-senders', 'ledger-mailboxes']) {
      const err = await loadDrill(query({ kind, scope: { organizationId: 'o1' }, isSuperAdmin: false, isAdmin: true })).catch((e) => e);
      expect(err, kind).toBeInstanceOf(DrillError);
      expect((err as DrillError).status, kind).toBe(403);
    }
  });

  it('a workspace member cannot ask for another scope: the lists are cut to the workspace', async () => {
    await loadDrill(query({ kind: 'emails-sent' }));
    expect(last('emailJob.count')?.campaign).toMatchObject({ workspaceId: 'w1' });
  });

  it('opens a mailbox only for an Admin, or a workspace member within the workspace', async () => {
    const asking = (over: Partial<DrillQuery>) => loadDrill(query({ kind: 'mailbox-sends', params: new URLSearchParams({ accountId: 'acc1' }), ...over }));
    await asking({ scope: { organizationId: 'o1' }, isAdmin: false }).then(
      () => { throw new Error('should have been refused'); },
      (e) => expect((e as DrillError).status).toBe(403),
    );
    // Not found in the workspace: refused, and the lookup was limited to the workspace.
    await asking({ isAdmin: false }).catch(() => undefined);
    expect(last('emailProviderAccount.findFirst')).toMatchObject({ id: 'acc1', organizationId: 'o1', workspaceId: 'w1' });
    // An Admin may look at any mailbox of the organization.
    await asking({ isAdmin: true }).catch(() => undefined);
    const adminWhere = last('emailProviderAccount.findFirst') as Record<string, unknown>;
    expect(adminWhere).toMatchObject({ id: 'acc1', organizationId: 'o1' });
    expect(adminWhere).not.toHaveProperty('workspaceId');
  });

  it('needs a mailbox / a Recruiter send to be named', async () => {
    await expect(loadDrill(query({ kind: 'mailbox-sends', isAdmin: true }))).rejects.toBeInstanceOf(DrillError);
    await expect(loadDrill(query({ kind: 'recruiter-recipients' }))).rejects.toBeInstanceOf(DrillError);
    await expect(loadDrill(query({ kind: 'recruiter-messages' }))).rejects.toBeInstanceOf(DrillError);
  });

  it('refuses a mailbox id that is not an id', async () => {
    await expect(loadDrill(query({ kind: 'mailbox-sends', isAdmin: true, params: new URLSearchParams({ accountId: "x'; DROP TABLE" }) }))).rejects.toBeInstanceOf(DrillError);
  });
});

describe('loadDrill: each list matches how its number is counted', () => {
  it('emails sent: sent mails inside the window, newest first', async () => {
    const since = '2026-11-01T00:00:00.000Z';
    await loadDrill(query({ since }));
    const where = last('emailJob.count');
    expect(where).toMatchObject({ status: 'SENT', sentAt: { gte: new Date(since) } });
  });

  it('emails failed / pending / skipped / all pick the matching statuses', async () => {
    await loadDrill(query({ kind: 'emails-failed' }));
    expect(last('emailJob.count')).toMatchObject({ status: 'FAILED' });
    await loadDrill(query({ kind: 'emails-pending' }));
    expect(last('emailJob.count')?.status).toEqual({ in: ['QUEUED', 'SENDING'] });
    await loadDrill(query({ kind: 'emails-skipped' }));
    expect(last('emailJob.count')).toMatchObject({ status: 'SKIPPED' });
    await loadDrill(query({ kind: 'emails-all' }));
    expect(last('emailJob.count')).not.toHaveProperty('status');
  });

  it('one campaign, one send (batch) and one mailbox narrow the emails', async () => {
    await loadDrill(query({ campaignId: 'c1', batchId: 'b1', params: new URLSearchParams({ accountId: 'a1' }) }));
    const where = last('emailJob.count');
    expect(where?.campaign).toMatchObject({ workspaceId: 'w1', id: 'c1' });
    expect(where).toMatchObject({ batchId: 'b1', emailProviderAccountId: 'a1' });
  });

  it('"not opened" means sent with no open by a person', async () => {
    await loadDrill(query({ params: new URLSearchParams({ engagement: 'unopened' }) }));
    expect(last('emailJob.count')?.trackingEvents).toEqual({ none: { type: 'OPEN', automated: false } });
  });

  it('"opened" and "clicked" date the open or click, not the send (as Deliverability counts)', async () => {
    const since = '2026-11-01T00:00:00.000Z';
    await loadDrill(query({ kind: 'emails-all', since, params: new URLSearchParams({ engagement: 'opened' }) }));
    const where = last('emailJob.count');
    expect(where?.trackingEvents).toEqual({ some: { type: 'OPEN', automated: false, createdAt: { gte: new Date(since) } } });
    expect(where).not.toHaveProperty('sentAt');
    await loadDrill(query({ kind: 'emails-all', params: new URLSearchParams({ engagement: 'clicked' }) }));
    expect(last('emailJob.count')?.trackingEvents).toEqual({ some: { type: 'CLICK', automated: false } });
  });

  it('opens and clicks leave out link scanners', async () => {
    await loadDrill(query({ kind: 'opens' }));
    expect(last('emailTrackingEvent.count')).toMatchObject({ automated: false, type: 'OPEN' });
    await loadDrill(query({ kind: 'clicks' }));
    expect(last('emailTrackingEvent.count')).toMatchObject({ automated: false, type: 'CLICK' });
  });

  it('bounces are counted as the campaign page counts them (a bounce notice of a campaign)', async () => {
    await loadDrill(query({ kind: 'suppressions', campaignId: 'c1', view: 'bounced' }));
    expect(last('emailSuppression.count')).toMatchObject({ workspaceId: 'w1', source: 'BOUNCE', campaignId: 'c1' });
    await loadDrill(query({ kind: 'suppressions', view: 'bounced' }));
    expect(last('emailSuppression.count')?.campaignId).toEqual({ not: null });
    await loadDrill(query({ kind: 'suppressions', view: 'unsubscribed' }));
    expect(last('emailSuppression.count')).toMatchObject({ reason: 'UNSUBSCRIBED' });
  });

  it('a Recruiter send lists its own recruiters by view, within the workspace', async () => {
    db.answers['recruiterBlast.findFirst'] = { id: 'r1', name: 'Fall drive', subject: 'Hello', mode: 'INDIVIDUAL', plainText: 'Hi {{Name}}' };
    for (const [view, expected] of [
      ['sent', { status: 'SENT' }],
      ['accepted', { status: { in: ['SENT', 'BOUNCED'] } }],
      ['delivered', { status: 'SENT' }],
      ['problems', { status: { in: ['SKIPPED', 'FAILED', 'BOUNCED'] } }],
    ] as const) {
      await loadDrill(query({ kind: 'recruiter-recipients', blastId: 'r1', view }));
      expect(last('recruiterBlast.findFirst')).toMatchObject({ id: 'r1', workspaceId: 'w1' });
      expect(last('recruiterBlastRecipient.count'), view).toMatchObject({ blastId: 'r1', ...expected });
    }
  });

  it('the Replied recruiters are the delivered recruiter rows whose own address wrote back, the rows the tile counts (owner decision: per recruiter)', async () => {
    db.answers['recruiterBlast.findFirst'] = { id: 'r1', name: 'Fall drive', subject: 'Hello', mode: 'INDIVIDUAL', plainText: 'Hi', rootBlastId: null };
    await loadDrill(query({ kind: 'recruiter-recipients', blastId: 'r1', view: 'replied' }));
    // no reply conversations found by thread: a reply from a colleague's address is not on this list (it is in the Inbox)
    expect(db.calls['conversation.count'] ?? []).toHaveLength(0);
    expect(last('recruiterBlastRecipient.count')).toMatchObject({ blastId: 'r1', ...recruiterRepliedWhere });
  });

  it('the opened list holds the recruiters the "Recruiters who opened" tile counts, not every row with a stored hit (REC-01)', async () => {
    db.answers['recruiterBlast.findFirst'] = { id: 'r1', name: 'Fall drive', subject: 'Hello', mode: 'INDIVIDUAL', plainText: 'Hi' };
    const sent = new Date('2026-12-01T05:00:00Z');
    const at = (sec: number) => new Date(sent.getTime() + sec * 1000);
    const row = (id: string, over: Record<string, unknown>) => ({ id, email: id + '@x.com', name: null, status: 'SENT', skipReason: null, skipKind: null, sentAt: sent, repliedAt: null, openedAt: at(3600), openCount: 2, data: null, group: { seq: 1, fromEmail: 'a@x.com', sentAt: sent, lastOpenedAt: at(7200) }, ...over });
    db.answers['recruiterBlastRecipient.findMany'] = [
      row('real', {}),
      row('scanner', { openedAt: at(10), openCount: 3, group: { seq: 1, fromEmail: 'a@x.com', sentAt: sent, lastOpenedAt: at(30) } }), // every hit inside the first minute
      row('bounced', { status: 'BOUNCED' }), // hits on a bounced email
      row('quiet', { openCount: 0, openedAt: null }),
    ];
    const res = await loadDrill(query({ kind: 'recruiter-recipients', blastId: 'r1', view: 'opened' }));
    expect(res.total).toBe(1);
    expect(res.rows.map((r) => r.id)).toEqual(['real']);
    // The candidates are read with the stored counter only to narrow the query; membership is decided by countedOpens().
    expect(last('recruiterBlastRecipient.findMany')).toMatchObject({ blastId: 'r1' });
  });

  it('a Recruiter send that is not in the workspace is not found', async () => {
    const err = await loadDrill(query({ kind: 'recruiter-messages', blastId: 'other' })).catch((e) => e);
    expect((err as DrillError).status).toBe(404);
  });

  it('Recruiter emails sent (the chart colours): admins only, cut by first send / follow-up, scope and window', async () => {
    const forbidden = await loadDrill(query({ kind: 'recruiter-emails-sent' })).catch((e) => e);
    expect((forbidden as DrillError).status).toBe(403);

    const admin = { isAdmin: true, kind: 'recruiter-emails-sent' } as const;
    await loadDrill(query({ ...admin, view: 'first', since: '2026-12-01', until: '2026-12-03' }));
    const first = last('recruiterBlastRecipient.count');
    // a recruiter whose address later bounced was still emailed: the chart counts them, so the list does
    expect(first).toMatchObject({ status: { in: ['SENT', 'BOUNCED'] }, group: { status: 'SENT', blast: { workspaceId: 'w1', parentBlastId: null } } });
    expect(first?.group.sentAt.gte).toEqual(new Date('2026-12-01T00:00:00+05:30'));
    expect(first?.group.sentAt.lt).toEqual(new Date('2026-12-04T00:00:00+05:30')); // the To day is included whole

    await loadDrill(query({ ...admin, view: 'follow-up' }));
    expect(last('recruiterBlastRecipient.count')?.group.blast).toMatchObject({ workspaceId: 'w1', parentBlastId: { not: null } });

    await loadDrill(query({ ...admin, scope: { organizationId: 'o1' } }));
    const all = last('recruiterBlastRecipient.count')?.group.blast;
    expect(all).toEqual({ organizationId: 'o1' }); // both kinds, the whole organization
  });

  it('every list the pages ask for exists', () => {
    // Every `kind: '…'` and every drill helper call in the pages names a list that is registered.
    const roots = ['app', 'components'];
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name)) files.push(p);
      }
    };
    for (const r of roots) walk(path.join(process.cwd(), r));
    const used = new Map<string, string>();
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      if (!src.includes('drill/Drill')) continue;
      for (const m of src.matchAll(/\bkind:\s*'([a-z-]+)',\s*title/g)) used.set(m[1]!, f);
      for (const m of src.matchAll(/\b(?:drill|ld|rd|cd|qd|dd)\('([a-z-]+)'/g)) used.set(m[1]!, f);
    }
    expect(used.size).toBeGreaterThan(10);
    const missing = [...used].filter(([k]) => !DRILL_KINDS.includes(k));
    expect(missing).toEqual([]);
  });
});

describe('drillCsv', () => {
  const res: DrillResult = {
    kind: 'x', title: 'T', description: 'D', total: 2, page: 1, pageSize: 25,
    rows: [
      { id: '1', title: 'a@x.com', subtitle: 'Hello, "world"', badge: { text: 'Sent', tone: 'good' }, at: '4 Dec 2026', fields: [{ label: 'Campaign', value: 'Fall' }, { label: 'Mailbox', value: 'me@x.com' }] },
      { id: '2', title: 'b@x.com', fields: [{ label: 'Campaign', value: 'Line one\nline two' }] },
    ],
  };
  it('writes one line per row with every detail as a column, and escapes quotes and line breaks', () => {
    const lines = drillCsv(res).split('\r\n');
    expect(lines[0]).toBe('Item,Details,Status,When,Campaign,Mailbox');
    expect(lines[1]).toBe('a@x.com,"Hello, ""world""",Sent,4 Dec 2026,Fall,me@x.com');
    expect(drillCsv(res)).toContain('"Line one\nline two"');
  });
  it('stops a name that starts like a formula from running in a spreadsheet (DASH-14)', () => {
    const evil: DrillResult = { ...res, total: 1, rows: [{ id: '1', title: '=HYPERLINK("http://evil")', subtitle: '+91 99', fields: [{ label: 'Note', value: '@SUM(1)' }] }] };
    const line = drillCsv(evil).split('\r\n')[1]!;
    expect(line).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(line).toContain("'+91 99");
    expect(line).toContain("'@SUM(1)");
  });
  it('says in the file when it holds only the first rows of a longer list (CAMP-12)', () => {
    const csv = drillCsv({ ...res, total: 148_003 });
    expect(csv).toContain('NOTE: this file has only the first 2 of 1,48,003 rows');
    expect(drillCsv(res)).not.toContain('NOTE:');
  });
});

describe('deviceOf', () => {
  it('names the browser and system, and spots the Gmail image proxy', () => {
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36')).toBe('Chrome on Windows');
    expect(deviceOf('Mozilla/5.0 (via ggpht.com GoogleImageProxy)')).toBe('Gmail image proxy');
    expect(deviceOf(null)).toBeNull();
  });
});
