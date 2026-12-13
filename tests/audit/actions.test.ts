import { describe, expect, it } from 'vitest';
import { actionCategory, actionFilter, actionLabel, describeAudit, humanizeAction, HOUSEKEEPING_ACTIONS } from '@/lib/audit/actions';

describe('audit action table (ADM-17, ADM-18)', () => {
  it('hides exactly the automatic housekeeping rows by default and keeps everything else, including unknown codes', () => {
    const f = actionFilter(undefined) as { notIn: string[] };
    expect(f.notIn).toEqual(HOUSEKEEPING_ACTIONS);
    for (const code of ['RECRUITER_SEND_LIST_EDIT', 'GMAIL_SYNC', 'CAMPAIGN_APPROVAL_EMAIL', 'BATCH_DRAIN', 'CONVERSATION_NOTIFY', 'RECRUITER_SEND_REPEAT_REVIEW']) {
      expect(f.notIn).toContain(code);
    }
    // a decision, a security event and a code nobody has described yet all stay visible
    for (const code of ['CAMPAIGN_SEND', 'ROLE_CHANGE', 'ADMIN_VIEW_WORKSPACE_ENTER', 'SOME_NEW_FEATURE_THING']) expect(f.notIn).not.toContain(code);
  });

  it('"all" applies no filter; a group shows only its own codes; "other" shows everything not in the table', () => {
    expect(actionFilter('all')).toBeNull();
    const sending = actionFilter('sending') as { in: string[] };
    expect(sending.in).toContain('CAMPAIGN_SEND');
    expect(sending.in).not.toContain('GMAIL_SYNC');
    expect((actionFilter('other') as { notIn: string[] }).notIn).toContain('CAMPAIGN_SEND');
    expect((actionFilter('nonsense') as { notIn: string[] }).notIn).toEqual(HOUSEKEEPING_ACTIONS);
  });

  it('labels known codes in plain words and makes a readable fallback for new ones', () => {
    expect(actionLabel('CAMPAIGN_SEND')).toBe('Sent a campaign');
    expect(actionLabel('GMAIL_SYNC')).toBe('Mailbox synced');
    expect(actionLabel('SOME_NEW_FEATURE_THING')).toBe('Some new feature thing');
    expect(humanizeAction('X')).toBe('X');
    expect(actionCategory('DATA_CORRECTION_SCANNER_BACKFILL')).toBe('data');
    expect(actionCategory('SOME_NEW_FEATURE_THING')).toBe('other');
  });

  it('describes a row from its metadata instead of an 8-character id', () => {
    expect(describeAudit('ROLE_CHANGE', { from: 'OPERATOR', to: 'ADMIN' })).toBe('OPERATOR → ADMIN');
    expect(describeAudit('GMAIL_CONNECTED', { emailAddress: 'a@b.example' })).toBe('a@b.example');
    expect(describeAudit('CAMPAIGN_SEND', { queued: 120, skipped: 3 })).toBe('120 queued');
    expect(describeAudit('CAMPAIGN_APPROVED', { remarks: 'ok to go' })).toBe('“ok to go”');
    expect(describeAudit('X', null)).toBe('');
  });
});
