// Makes Next.js's picture drawing (next/og, used for the Slack daily and weekly report picture) work on Windows.
//
// Next 14's og module reads its font and wasm files with  fileURLToPath(join(import.meta.url, "../file"))  where
// `join` is path.join. On Windows path.join turns the file:/// address into ".\file:\C:\..." and the read fails with
// "Invalid URL", so no picture can be drawn (the report then goes out as plain text). This swaps that for
// new URL("./file", import.meta.url), which means the same thing on every system. Safe to run any number of times,
// and a no-op when the file is missing or already fixed. Runs after `npm install` and before the laptop builds.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OG_FILE = 'node_modules/next/dist/compiled/@vercel/og/index.node.js';
const BROKEN = /fileURLToPath\(join\(import\.meta\.url, "\.\.\/([^"]+)"\)\)/g;

/** The og source with each file read made system-independent; `changed` says whether anything was replaced. */
export function patchOgSource(source) {
  let changed = 0;
  const patched = source.replace(BROKEN, (_all, file) => {
    changed++;
    return `fileURLToPath(new URL("./${file}", import.meta.url))`;
  });
  return { patched, changed };
}

export function patchNextOg(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  const file = path.join(root, OG_FILE);
  if (!existsSync(file)) return 'skipped: next/og is not installed';
  const { patched, changed } = patchOgSource(readFileSync(file, 'utf8'));
  if (!changed) return 'already fine: nothing to change';
  writeFileSync(file, patched);
  return `patched ${changed} file reads in ${OG_FILE}`;
}

// Run directly (npm postinstall, the laptop's start-up): never fail the caller over this.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(`next/og Windows fix: ${patchNextOg()}`);
  } catch (err) {
    console.warn(`next/og Windows fix skipped: ${err?.message ?? err}`);
  }
}
