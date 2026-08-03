// template.ts — the single copy+stamp code path used by every scaffolder call
// site (scaffoldValueStream's three copyDir calls, addProduct's one). Do not
// duplicate this logic elsewhere — see ticket 04's "two-copies drift" note.

import fs from 'node:fs';
import path from 'node:path';

// repo-template/ masters can't carry literal `.gitignore`/`.gitattributes`
// files (that would alter the mastra monorepo's own git behavior for this
// subtree, and npm strips `.gitignore` at pack time). They're authored as
// `dot.<name>` and renamed to their real dotfile name during assembly.
const RENAME_MAP: Record<string, string> = {
  'dot.gitignore': '.gitignore',
  'dot.gitattributes': '.gitattributes',
};

/** Recursively copy `src` into `dest`, applying the dot.-prefix rename map to file names. */
export function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const destName = RENAME_MAP[entry.name] ?? entry.name;
    const d = path.join(dest, destName);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

/**
 * Recursively rewrite every file under `dir`, substituting each `__TOKEN__`
 * key in `tokens` for its value. `hooks/session-init.sh` must remain
 * executable after being rewritten — writeFileSync does not reliably
 * preserve the source file's mode bits, so the executable bit is
 * (re)applied here, once, for every consumer of stampTree.
 */
export function stampTree(dir: string, tokens: Record<string, string>): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      stampTree(full, tokens);
      continue;
    }
    let content = fs.readFileSync(full, 'utf8');
    for (const [token, value] of Object.entries(tokens)) {
      content = content.split(token).join(value);
    }
    fs.writeFileSync(full, content);
    if (entry.name === 'session-init.sh') {
      fs.chmodSync(full, 0o755);
    }
  }
}
