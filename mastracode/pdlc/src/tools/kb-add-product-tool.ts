/**
 * `kb_add_product` — the tool `pdlc-new-product` (ticket 10 §8/issue 12 §8)
 * calls once the PM has named a new product. Closes over the pre-resolved
 * `{repoRoot, mount}` exactly like kb_status/kb_commit; at a product mount it
 * refuses with a needs-you PM message instead of writing anything (adding a
 * product touches `products/index.md`, a root-bundle file — outside every
 * product mount's confinement, issue 12 §8).
 *
 * Reads git identity from `repoRoot` itself (`git config user.name/email`,
 * no `--global`) — `resolveAuthor`/`addProduct` only ever check `--global`
 * and would throw on a repo whose identity `scaffoldValueStream` set
 * repo-locally because global was unset at bootstrap time (ticket 10 risk
 * note). This tool must never surface that throw to the PM as a crash.
 */
import { execFileSync } from 'node:child_process';

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { addProduct, GateRedError, type Author } from '../bootstrap/scaffold.js';
import { refuseReadOnly, type KbToolPaths } from './kb-shared.js';

export const kbAddProductOutputSchema = z.looseObject({
  state: z.string(),
  message: z.string(),
});

function readLocalGitIdentity(repoRoot: string): Author | undefined {
  try {
    const name = execFileSync('git', ['config', 'user.name'], { cwd: repoRoot, stdio: 'pipe' }).toString().trim();
    const email = execFileSync('git', ['config', 'user.email'], { cwd: repoRoot, stdio: 'pipe' }).toString().trim();
    if (name && email) return { name, email };
    return undefined;
  } catch {
    return undefined;
  }
}

/** Translates a scaffold.ts refusal (dirty tree, slug collision, reserved slug) into PM language — never "git"/"slug"/"commit". */
export function translateAddProductError(err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  if (/clean working tree/.test(reason)) {
    return 'There is unsaved work in this value stream — finish or save that first, then try adding the product again.';
  }
  if (/already exists/.test(reason)) {
    return 'A product with that name already exists here — try a different name.';
  }
  if (/reserved/.test(reason)) {
    return 'That name is reserved — try something else.';
  }
  if (/not a git repository/.test(reason)) {
    return "This doesn't look like a value stream I can add a product to.";
  }
  if (/no author identity/.test(reason)) {
    return "I don't know whose name to save this work under yet — finish setting up your name and email first, then try again.";
  }
  return "Couldn't add that product — nothing was changed. Try again, and if it keeps happening something needs a developer's eyes.";
}

export function buildKbAddProductTool({ repoRoot, mount, readOnly }: KbToolPaths) {
  return createTool({
    id: 'kb_add_product',
    description:
      "Add a new product to this value stream. Only works from the all-products session (root mount) — from inside a single product's session it returns a needs-you message instead of writing anything, since a new product is stream-scope, not product-scope.",
    inputSchema: z.object({
      productName: z.string().describe('The product name.'),
      productDesc: z.string().describe('One sentence describing the product.'),
    }),
    outputSchema: kbAddProductOutputSchema,
    execute: async ({ productName, productDesc }) => {
      if (readOnly) return refuseReadOnly(readOnly);
      if (mount !== repoRoot) {
        return {
          state: 'needs-you',
          message:
            'Adding a product needs the all-products session — switch to it (the ⌂ all-products entry, or `pdlc --mount .`) and ask again from there.',
        };
      }

      const author = readLocalGitIdentity(repoRoot);
      try {
        const { productSlug } = addProduct(repoRoot, { productName, productDesc }, author ? { author } : {});
        return { state: 'ok', message: `Added ${productName} (${productSlug}) to this value stream.` };
      } catch (err) {
        // A red gate documents itself as a scaffolder bug (see scaffold.ts) —
        // downgrading it to a needs-you chat message would both hide that bug
        // class and leak raw gate stdout to the PM. Let it crash loudly.
        if (err instanceof GateRedError) throw err;
        // Never put the raw Error.message in front of the PM (invariant 7) —
        // it's git/YAML vocabulary. Keep it out of the chat surface entirely
        // and only log it where a developer would look.
        console.error('[kb_add_product] addProduct failed:', err);
        return { state: 'needs-you', message: translateAddProductError(err) };
      }
    },
  });
}
