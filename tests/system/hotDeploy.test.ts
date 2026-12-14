import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module without types
import { blockedFiles } from '../../laptop-server/hot-deploy.mjs';

describe('hot deploy: what it refuses', () => {
  it('lets a change to the app itself through', () => {
    expect(blockedFiles(['app/(app)/dashboard/page.tsx', 'components/home/ExceptionsStrip.tsx', 'lib/home/exceptions.ts', 'middleware.ts', 'docs/x.md'])).toEqual([]);
  });

  it('refuses database changes, package changes and the supervisor files', () => {
    const files = [
      'prisma/schema.prisma',
      'prisma/migrations/20261214100000_x/migration.sql',
      'package.json',
      'package-lock.json',
      'laptop-server/start.mjs',
      'laptop-server/schedule.mjs',
      'laptop-server/failover.mjs',
      'laptop-server/recruiter-runner.ts',
      'scripts/patch-next-og.mjs',
    ];
    expect(blockedFiles(files)).toEqual(files);
  });

  it('lets the hot-deploy script and the server README change without a full restart', () => {
    expect(blockedFiles(['laptop-server/hot-deploy.mjs', 'laptop-server/README.md'])).toEqual([]);
  });

  it('does not mistake look-alike names for protected files', () => {
    expect(blockedFiles(['app/prisma-notes/page.tsx', 'lib/package.json.ts', 'docs/laptop-server/notes.md'])).toEqual([]);
  });
});
