import { describe, expect, it } from 'vitest';
import { hasResults, resolveTab, resolveView, showPreSendReview, viewQuery } from '@/lib/campaigns/pageView';

describe('which campaigns have results', () => {
  it('finished campaigns always do', () => {
    for (const s of ['COMPLETED', 'PARTIALLY_FAILED', 'FAILED']) expect(hasResults(s, 0)).toBe(true);
  });
  it('running, paused and cancelled campaigns do once something has gone out (the rendered check: cp4, paused with 50 sent)', () => {
    expect(hasResults('PAUSED', 50)).toBe(true);
    expect(hasResults('RUNNING', 1)).toBe(true);
    expect(hasResults('CANCELLED', 12)).toBe(true);
    expect(hasResults('RUNNING', 0)).toBe(false);
  });
  it('campaigns that have not started do not', () => {
    for (const s of ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'REJECTED']) expect(hasResults(s, 0)).toBe(false);
    expect(hasResults(undefined, 5)).toBe(false);
  });
});

describe('the view is in the address', () => {
  it('a campaign with results opens on its results; ?view=details opens the settings', () => {
    expect(resolveView(null, true)).toBe('analytics');
    expect(resolveView('analytics', true)).toBe('analytics');
    expect(resolveView('details', true)).toBe('details');
  });
  it('a campaign without results can only show its details, whatever the address says', () => {
    expect(resolveView('analytics', false)).toBe('details');
    expect(resolveView(null, false)).toBe('details');
  });
  it('unknown tabs fall back to the overview', () => {
    expect(resolveTab('read')).toBe('read');
    expect(resolveTab('nope')).toBe('overview');
    expect(resolveTab(null)).toBe('overview');
  });
  it('the query round-trips', () => {
    expect(viewQuery('analytics', 'overview', true)).toBe('');
    expect(viewQuery('analytics', 'read', true)).toBe('?tab=read');
    expect(viewQuery('details', 'overview', true)).toBe('?view=details');
    expect(viewQuery('details', 'read', false)).toBe('');
    const q = new URLSearchParams(viewQuery('analytics', 'failed', true));
    expect(resolveView(q.get('view'), true)).toBe('analytics');
    expect(resolveTab(q.get('tab'))).toBe('failed');
  });
});

describe('the pre-send review', () => {
  it('is shown only before anything has gone out', () => {
    expect(showPreSendReview(false, 'DRAFT')).toBe(true);
    expect(showPreSendReview(false, 'SCHEDULED')).toBe(true);
    expect(showPreSendReview(true, 'COMPLETED')).toBe(false);
    expect(showPreSendReview(false, 'COMPLETED')).toBe(false);
    expect(showPreSendReview(false, 'RUNNING')).toBe(false);
  });
});
