import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { NOW, stateUpdate } from '../../laptop-server/switch-sql.mjs';

describe('laptop server: the statement that changes the server switch', () => {
  it('numbers its placeholders with a dollar sign, in order', () => {
    // The exact change that finishes a switch to the laptop.
    const { text, params } = stateUpdate(`"switchTo" = 'laptop'`, {
      activeServer: 'laptop',
      switchTo: null,
      switchStartedAt: null,
      lastSyncAt: NOW,
      note: 'Switched to the laptop.',
    });
    expect(text).toBe(
      `UPDATE "SystemState" SET "activeServer" = $1, "switchTo" = $2, "switchStartedAt" = $3, "lastSyncAt" = now(), "note" = $4, "updatedAt" = now() WHERE id = 'main' AND "switchTo" = 'laptop'`,
    );
    expect(params).toEqual(['laptop', null, null, 'Switched to the laptop.']);
  });

  it('writes times with the database clock, never a value from this machine', () => {
    const { text, params } = stateUpdate('true', { lastSyncAt: NOW });
    expect(text).toContain(`"lastSyncAt" = now()`);
    expect(params).toEqual([]);
  });

  it('every placeholder has a value and every value a placeholder', () => {
    const { text, params } = stateUpdate('true', { a: 1, b: NOW, c: 'x', d: null });
    const numbers = [...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(numbers).toEqual(params.map((_: unknown, i: number) => i + 1));
  });
});
