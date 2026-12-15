import type { Prisma } from '@prisma/client';
import type { AppSession } from '@/lib/auth/session';
import { resolveWorkspaceId } from '@/lib/permissions/workspace';
import { ownersSharingWith, teamScope } from '@/lib/conversations/access';

/**
 * Which conversations an Inbox request looks at, in one place for the list (app/api/inbox) and its sender suggestions
 * (app/api/inbox/senders), so the two can never disagree.
 *
 * scope=mine (default): this workspace's conversations, plus any assigned to me from another inbox. scope=shared: the inboxes
 * teammates shared with me (Settings → Inbox sharing). scope=team (admins only): every reply that landed in any mailbox of the
 * admin's organisation (Super Admin: the whole company), optionally one mailbox owner (?ownerId=).
 */
export interface InboxScope {
  workspaceId: string;
  scope: 'mine' | 'shared' | 'team';
  team: Prisma.ConversationWhereInput | null;
  sharingOwners: string[];
  where: Prisma.ConversationWhereInput;
}

export async function inboxScope(session: AppSession, url: URL): Promise<InboxScope> {
  const workspaceId = await resolveWorkspaceId(session, url.searchParams.get('workspaceId'));
  const team = teamScope(session);
  const wanted = url.searchParams.get('scope');
  const scope: 'mine' | 'shared' | 'team' = wanted === 'shared' ? 'shared' : wanted === 'team' && team ? 'team' : 'mine';
  const sharingOwners = await ownersSharingWith(session);
  const ownerFilter = url.searchParams.get('ownerId');
  const where: Prisma.ConversationWhereInput =
    scope === 'team'
      ? { AND: [team!, ...(ownerFilter ? [{ ownerId: ownerFilter }] : [])] }
      : scope === 'shared'
      ? { ownerId: { in: sharingOwners }, workspaceId: { not: workspaceId } }
      : workspaceId === session.workspaceId
        ? { OR: [{ workspaceId }, { assigneeId: session.userId }] }
        : { workspaceId };
  return { workspaceId, scope, team, sharingOwners, where };
}
