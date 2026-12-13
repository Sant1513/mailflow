import { beforeEach, describe, expect, it, vi } from 'vitest';

// ADM-10 / ADM-11: "view as" is inspection, not impersonation. A Super Admin looking at a
// teammate's inbox must not clear that teammate's unread flags, and must not delete their notes.
const session = {
  userId: 'sa1', organizationId: 'o1', workspaceId: 'w-owner', homeWorkspaceId: 'w-sa', role: 'SUPER_ADMIN', status: 'ACTIVE',
  email: 'sa@x.com', name: 'Super', viewingAs: undefined as undefined | Record<string, string>,
};
const VIEWING = { workspaceId: 'w-owner', workspaceName: 'Owner', ownerName: 'Owner', ownerEmail: 'owner@x.com' };

const tx = vi.fn(async () => []);
const prisma = {
  $transaction: tx,
  conversation: { update: vi.fn(() => ({})) },
  conversationMessage: { updateMany: vi.fn(() => ({})) },
  record: { updateMany: vi.fn(() => ({})) },
  internalNote: {
    findUnique: vi.fn(async () => ({ id: 'n1', authorId: 'someone', conversation: { workspaceId: 'w-owner', ownerId: 'owner', assigneeId: null } })),
    delete: vi.fn(async () => ({})),
  },
};
const audit = vi.fn(async () => undefined);
vi.mock('@/lib/db/client', () => ({ prisma }));
vi.mock('@/lib/audit/log', () => ({ audit }));
vi.mock('@/lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session').catch(() => null);
  class ForbiddenError extends Error {}
  class UnauthorizedError extends Error {}
  class OrgLockedError extends Error { code = 'ORG_LOCKED'; }
  return { ...(actual ?? {}), ForbiddenError, UnauthorizedError, OrgLockedError, requireSession: async () => session };
});
vi.mock('@/lib/conversations/access', () => ({
  loadConversationForSession: async () => ({ id: 'c1', contactId: 'ct1', access: 'FULL' }),
  accessFor: async () => 'FULL',
  atLeast: () => true,
}));

const { POST: markRead } = await import('@/app/api/conversations/[id]/read/route');
const { DELETE: deleteNote } = await import('@/app/api/conversations/[id]/notes/[noteId]/route');

const read = () => markRead(new Request('https://mailflow.test/x', { method: 'POST', body: JSON.stringify({ read: true }) }), { params: { id: 'c1' } });
const del = () => deleteNote(new Request('https://mailflow.test/x', { method: 'DELETE' }), { params: { id: 'c1', noteId: 'n1' } });

describe('view as is read-only', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.viewingAs = undefined;
  });

  it('opening a conversation while viewing as someone leaves their unread flags alone', async () => {
    session.viewingAs = VIEWING;
    const res = await read();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, unchanged: true });
    expect(tx).not.toHaveBeenCalled();
  });

  it('the owner opening their own conversation still clears the unread flags', async () => {
    const res = await read();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, unread: false });
    expect(tx).toHaveBeenCalledOnce();
  });

  it('deleting a note while viewing as someone is refused with 403 and deletes nothing', async () => {
    session.viewingAs = VIEWING;
    const res = await del();
    expect(res.status).toBe(403);
    expect(prisma.internalNote.delete).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('an admin outside view-as can still delete a note and it is audited', async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(prisma.internalNote.delete).toHaveBeenCalledWith({ where: { id: 'n1' } });
    expect(audit).toHaveBeenCalledWith(session, 'CONVERSATION_NOTE_DELETE', expect.objectContaining({ targetId: 'n1' }));
  });
});
