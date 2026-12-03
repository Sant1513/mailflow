import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Uploads on the laptop running alone: no Supabase Storage, so the files go to its own folder.
vi.mock('@/lib/db/client', () => ({ prisma: {} }));
vi.mock('@/lib/system/serverState', () => ({ controlDb: () => ({ systemState: { findUnique: async () => null } }) }));
const { putFile, readRef, localFilesEnabled, storageEnabled, isOwnAttachmentRef } = await import('@/lib/storage/files');

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailflow-files-'));
  process.env.ARCHIVE_DIR = dir;
});
afterEach(() => {
  delete process.env.ARCHIVE_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('files on the laptop disk', () => {
  it('is available only where ARCHIVE_DIR is set (the laptop), never on the cloud', () => {
    expect(localFilesEnabled()).toBe(true);
    expect(storageEnabled()).toBe(false);
    delete process.env.ARCHIVE_DIR;
    expect(localFilesEnabled()).toBe(false);
  });

  it('stores an upload under the files folder and reads it back', async () => {
    const ref = await putFile('signing-attachments/ws1/1-offer.pdf', Buffer.from('%PDF-1.7 hello'), 'application/pdf');
    expect(ref).toBe('archive:signing-attachments/ws1/1-offer.pdf');
    expect(fs.readFileSync(path.join(dir, 'signing-attachments', 'ws1', '1-offer.pdf')).toString()).toBe('%PDF-1.7 hello');
    expect((await readRef(ref))?.toString()).toBe('%PDF-1.7 hello');
    expect(fs.readdirSync(path.join(dir, 'signing-attachments', 'ws1'))).toEqual(['1-offer.pdf']); // no .partial left behind
    expect(isOwnAttachmentRef(ref, 'ws1')).toBe(true);
    expect(isOwnAttachmentRef(ref, 'ws2')).toBe(false);
  });

  it('refuses a path that would leave the files folder', async () => {
    await expect(putFile('../escape.pdf', Buffer.from('x'), 'application/pdf')).rejects.toThrow();
    expect(await readRef('archive:../escape.pdf')).toBeNull();
    expect(await readRef('archive:signing-attachments/ws1/missing.pdf')).toBeNull();
  });
});
