import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/client', () => ({ prisma: {} }));

import { documentState as appDocumentState } from '@/lib/signing/writeback';
import { SIGNING_COLUMNS } from '@/lib/signing/writeback';
import { SIGNING_KEYS, dataFields, documentState } from '../../scripts/data-corrections/restore-signed';

const NOW = new Date('2026-12-14T09:00:00Z');
type M = { status: string; signerOrder: number; sentAt: Date | null; signedAt: Date | null; token: string };
const m = (over: Partial<M>): M => ({ status: 'SENT', signerOrder: 0, sentAt: new Date('2026-09-24T08:06:47Z'), signedAt: null, token: 't0', ...over });

describe('the Data-row status the script writes is the one the app writes', () => {
  const cases: { name: string; members: M[]; group: string | null }[] = [
    { name: 'a single signed request', members: [m({ status: 'SIGNED', signedAt: new Date('2026-09-24T08:10:37Z') })], group: null },
    { name: 'a single request still out', members: [m({})], group: null },
    { name: 'viewed', members: [m({ status: 'VIEWED' })], group: null },
    { name: 'an expired single request', members: [m({ status: 'EXPIRED' })], group: null },
    {
      name: 'a completed three-signer group (the production case, after the restore)',
      members: [
        m({ status: 'SIGNED', signerOrder: 0, signedAt: new Date('2026-09-24T08:10:37Z'), token: 'lead' }),
        m({ status: 'SIGNED', signerOrder: 1, signedAt: new Date('2026-09-24T08:12:00Z'), token: 't1' }),
        m({ status: 'SIGNED', signerOrder: 2, signedAt: new Date('2026-09-24T08:13:37Z'), token: 't2' }),
      ],
      group: 'COMPLETED',
    },
    { name: 'a group half signed', members: [m({ status: 'SIGNED', signedAt: new Date('2026-09-24T08:10:37Z') }), m({ signerOrder: 1, token: 't1' })], group: 'IN_PROGRESS' },
    { name: 'a group with one expired signer', members: [m({ status: 'SIGNED', signedAt: new Date('2026-09-24T08:10:37Z') }), m({ signerOrder: 1, status: 'EXPIRED', token: 't1' })], group: 'IN_PROGRESS' },
    { name: 'a voided group', members: [m({ status: 'VOIDED' }), m({ status: 'VOIDED', signerOrder: 1, token: 't1' })], group: 'VOIDED' },
    { name: 'unsorted members', members: [m({ status: 'SIGNED', signerOrder: 1, signedAt: new Date('2026-09-24T09:00:00Z'), token: 'b' }), m({ status: 'SIGNED', signerOrder: 0, signedAt: new Date('2026-09-24T08:00:00Z'), token: 'a' })], group: null },
  ];
  for (const c of cases) {
    it(c.name, () => expect(documentState(c.members, c.group, NOW)).toEqual(appDocumentState(c.members, c.group, NOW)));
  }
});

describe('the six Data columns', () => {
  it('are exactly the keys lib/signing/writeback.ts maintains', () => {
    expect([...SIGNING_KEYS].sort()).toEqual(Object.values(SIGNING_COLUMNS).map((c) => c.key).sort());
  });

  it('a signed document gets its link and no days-waiting; the link is only written when the app address is known', () => {
    const state = documentState([m({ status: 'SIGNED', signedAt: new Date('2026-09-24T08:10:37Z'), token: 'lead' })], null, NOW);
    expect(dataFields(state, 'Offer', 'https://app.example').signed_document_url).toBe('https://app.example/api/sign/lead/download?format=pdf');
    expect(dataFields(state, 'Offer', null).signed_document_url).toBeNull();
    expect(dataFields(state, 'Offer', 'https://app.example')).toMatchObject({ signing_status: 'Signed', signing_document: 'Offer', signed_at: '2026-09-24T08:10:37.000Z', days_waiting_to_sign: null });
  });
});
