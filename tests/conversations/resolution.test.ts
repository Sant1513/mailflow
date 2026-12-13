import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isResolvedStatus, resolvedAtFor } from '@/lib/conversations/resolution';

const NOW = new Date('2026-12-14T06:30:00Z');

describe('Conversation.resolvedAt (INS-16)', () => {
  it('stamps the time when a conversation is resolved or closed for the first time', () => {
    expect(resolvedAtFor('RESOLVED', 'OPEN', NOW)).toEqual({ resolvedAt: NOW });
    expect(resolvedAtFor('CLOSED', 'WAITING_FOR_STUDENT', NOW)).toEqual({ resolvedAt: NOW });
    expect(resolvedAtFor('RESOLVED', undefined, NOW)).toEqual({ resolvedAt: NOW });
  });

  it('keeps the original time when it moves between RESOLVED and CLOSED', () => {
    expect(resolvedAtFor('CLOSED', 'RESOLVED', NOW)).toEqual({});
    expect(resolvedAtFor('RESOLVED', 'CLOSED', NOW)).toEqual({});
  });

  it('clears it when the conversation is reopened or any open status is set', () => {
    for (const s of ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_STUDENT']) expect(resolvedAtFor(s, 'RESOLVED', NOW)).toEqual({ resolvedAt: null });
    expect(isResolvedStatus('RESOLVED')).toBe(true);
    expect(isResolvedStatus('OPEN')).toBe(false);
  });
});

/** Every `prisma.conversation.update/updateMany/upsert(...)` call in the app's sources, with its arguments text. */
function conversationWrites(): { file: string; args: string }[] {
  const out: { file: string; args: string }[] = [];
  const roots = ['app', 'lib', 'workers'];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) {
        const src = fs.readFileSync(p, 'utf8');
        const re = /\b(?:prisma|tx)\.conversation\.(?:update|updateMany|upsert)\(/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(src))) {
          let depth = 1;
          let i = m.index + m[0].length;
          while (i < src.length && depth > 0) {
            if (src[i] === '(') depth++;
            else if (src[i] === ')') depth--;
            i++;
          }
          // Only the part that is WRITTEN (data / update / create), not the where-clause that selects the rows.
          const call = src.slice(m.index + m[0].length, i - 1);
          const written = call.search(/\b(?:data|update|create)\s*:/);
          out.push({ file: p.replace(/\\/g, '/'), args: written >= 0 ? call.slice(written) : '' });
        }
      }
    }
  };
  for (const r of roots) if (fs.existsSync(r)) walk(r);
  return out;
}

describe('every write that changes a conversation status also handles resolvedAt', () => {
  // These keep a resolved conversation as it is and otherwise only ever move it to WAITING_FOR_STUDENT (never resolve it),
  // or create it WAITING: resolvedAt stays null for them by construction.
  const NEVER_RESOLVES = ['lib/email/processJob.ts', 'app/api/conversations/[id]/reply/route.ts', 'app/api/cron/scheduled-replies/route.ts'];

  it('has no status write without resolvedAt', () => {
    const offenders = conversationWrites()
      .filter((w) => /\bstatus\s*:/.test(w.args) && !/\bresolvedAt\b|resolvedAtFor\(/.test(w.args))
      .filter((w) => !NEVER_RESOLVES.some((f) => w.file.endsWith(f)))
      .map((w) => w.file);
    expect(offenders).toEqual([]);
  });

  it('finds the sites it is meant to guard (so the scan cannot pass by finding nothing)', () => {
    const withStatus = conversationWrites().filter((w) => /\bstatus\s*:/.test(w.args));
    expect(withStatus.length).toBeGreaterThanOrEqual(6);
    expect(withStatus.filter((w) => /resolvedAt/.test(w.args)).length).toBeGreaterThanOrEqual(5);
  });
});
