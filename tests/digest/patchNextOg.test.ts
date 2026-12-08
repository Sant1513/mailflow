import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript script (also run by npm install and the laptop start-up), no type declarations
import { OG_FILE, patchNextOg, patchOgSource } from '../../scripts/patch-next-og.mjs';

/**
 * Next 14's picture drawing (the Slack report picture) reads its font with fileURLToPath(join(import.meta.url, "../font.ttf")),
 * and on Windows path.join mangles the file:/// address, so no picture could be drawn from the laptop (the report went out
 * as plain text from 3 Dec). The fix rewrites those reads; these tests keep it correct and keep the installed copy fixed.
 */
describe('next/og Windows fix', () => {
  const broken = [
    'var fontData = fs.readFileSync(fileURLToPath(join(import.meta.url, "../noto-sans-v27-latin-regular.ttf")));',
    'var yoga_wasm = fs.readFileSync(fileURLToPath(join(import.meta.url, "../yoga.wasm")));',
    'var resvg_wasm = fs.readFileSync(fileURLToPath(join(import.meta.url, "../resvg.wasm")));',
  ].join('\n');

  it('rewrites each file read to a URL relative to the module, and says how many it changed', () => {
    const { patched, changed } = patchOgSource(`import { join } from "path";\n${broken}\nvar other = join(a, "../b");`);
    expect(changed).toBe(3);
    expect(patched).toContain('fileURLToPath(new URL("./noto-sans-v27-latin-regular.ttf", import.meta.url))');
    expect(patched).toContain('fileURLToPath(new URL("./yoga.wasm", import.meta.url))');
    expect(patched).toContain('fileURLToPath(new URL("./resvg.wasm", import.meta.url))');
    expect(patched).not.toContain('join(import.meta.url');
    expect(patched).toContain('var other = join(a, "../b");'); // other uses of join are left alone
  });

  it('does nothing the second time, or to a file that does not have the problem', () => {
    const once = patchOgSource(broken).patched;
    expect(patchOgSource(once)).toEqual({ patched: once, changed: 0 });
    expect(patchOgSource('var x = 1;').changed).toBe(0);
  });

  it('points at the sibling file of the module, whatever the system (a Windows-style file address included)', () => {
    const win = new URL('./noto-sans-v27-latin-regular.ttf', 'file:///C:/Users/abhis/mailflow/node_modules/next/dist/compiled/@vercel/og/index.node.js');
    expect(fileURLToPath(win).replace(/\\/g, '/')).toMatch(/node_modules\/next\/dist\/compiled\/@vercel\/og\/noto-sans-v27-latin-regular\.ttf$/);
  });

  it('leaves the installed next/og fixed (this is what the report picture needs on the laptop)', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const result = patchNextOg(root);
    expect(result).toMatch(/^(patched \d+ file reads|already fine)/);
    const source = fs.readFileSync(path.join(root, OG_FILE), 'utf8');
    expect(source).not.toMatch(/fileURLToPath\(join\(import\.meta\.url/);
    expect(source).toContain('new URL("./noto-sans-v27-latin-regular.ttf", import.meta.url)');
  });
});
