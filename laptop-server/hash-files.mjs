/**
 * Lists every file under a folder with its size and SHA-256, sorted, one per line:
 *
 *   node hash-files.mjs <folder>
 *
 * Run it on both servers on the files folder and compare the two outputs (they must be identical)
 * to prove the files were moved without loss. An empty or missing folder prints nothing.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

export function hashFolder(root) {
  if (!fs.existsSync(root)) return [];
  return [...walk(root)]
    .map((p) => `${createHash('sha256').update(fs.readFileSync(p)).digest('hex')}  ${fs.statSync(p).size}  ${path.relative(root, p).split(path.sep).join('/')}`)
    .sort();
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node hash-files.mjs <folder>');
    process.exit(1);
  }
  for (const line of hashFolder(dir)) console.log(line);
}
