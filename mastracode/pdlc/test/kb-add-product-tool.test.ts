// kb-add-product-tool.test.ts — ticket 10 deliverable 4: root-mount success
// over a real scaffoldValueStream fixture repo (bundle green, `.pdlc/**` and
// root `index.md` byte-identical, only `products/index.md` + the new bundle
// in the commit), product-mount refusal (no writes), and dirty-tree refusal.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GateRedError, scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { buildKbAddProductTool, translateAddProductError } from '../src/tools/kb-add-product-tool.js';

type ToolExecute = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

const fixedOpts = {
  author: { name: 'PM Test', email: 'pm@example.com' },
  env: {
    ...process.env,
    GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
  },
};

let workDir: string;
let repoRoot: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-kb-add-product-'));
  const scaffolded = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(workDir, 'payments'),
    },
    fixedOpts,
  );
  repoRoot = scaffolded.repoRoot;
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('kb_add_product — root mount success', () => {
  it('adds the product bundle, one commit, .pdlc and root index.md byte-identical', async () => {
    const before = {
      pdlcOkfCheck: fs.readFileSync(path.join(repoRoot, '.pdlc/okf-check.mjs'), 'utf8'),
      rootIndex: fs.readFileSync(path.join(repoRoot, 'index.md'), 'utf8'),
    };
    const beforeCommits = execFileSync('git', ['log', '--format=%H'], { cwd: repoRoot }).toString().trim().split('\n');

    const tool = buildKbAddProductTool({ repoRoot, mount: repoRoot });
    const execute = tool.execute as unknown as ToolExecute;

    const result = await execute({ productName: 'Payouts', productDesc: 'The payouts product.' });
    expect(result.state).toBe('ok');
    expect(String(result.message)).not.toMatch(/\bgit\b|commit|branch|rebase/i);

    expect(fs.readFileSync(path.join(repoRoot, '.pdlc/okf-check.mjs'), 'utf8')).toBe(before.pdlcOkfCheck);
    expect(fs.readFileSync(path.join(repoRoot, 'index.md'), 'utf8')).toBe(before.rootIndex);

    execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: repoRoot });

    const log = execFileSync('git', ['log', '--format=%s'], { cwd: repoRoot }).toString().trim().split('\n');
    expect(log[0]).toBe('pdlc(stream): add product payouts');
    expect(log.length).toBe(beforeCommits.length + 1);

    const diffStat = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], { cwd: repoRoot })
      .toString()
      .trim()
      .split('\n')
      .sort();
    expect(diffStat).toEqual(['products/index.md', 'products/payouts/index.md', 'products/payouts/product.md'].sort());

    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');
  });
});

describe('kb_add_product — product-mount refusal', () => {
  it('writes nothing and returns a needs-you PM message from a product mount', async () => {
    const mount = path.join(repoRoot, 'products', 'checkout');
    const beforeCommits = execFileSync('git', ['log', '--format=%H'], { cwd: repoRoot }).toString().trim().split('\n');

    const tool = buildKbAddProductTool({ repoRoot, mount });
    const execute = tool.execute as unknown as ToolExecute;
    const result = await execute({ productName: 'Payouts', productDesc: 'The payouts product.' });

    expect(result.state).toBe('needs-you');
    expect(String(result.message)).toMatch(/all-products/);
    expect(fs.existsSync(path.join(repoRoot, 'products', 'payouts'))).toBe(false);
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');
    const afterCommits = execFileSync('git', ['log', '--format=%H'], { cwd: repoRoot }).toString().trim().split('\n');
    expect(afterCommits).toEqual(beforeCommits);
  });
});

describe('kb_add_product — dirty-tree refusal', () => {
  it('translates the clean-tree precondition into PM language and writes nothing', async () => {
    fs.writeFileSync(path.join(repoRoot, 'stream.md'), 'dirty edit');

    const tool = buildKbAddProductTool({ repoRoot, mount: repoRoot });
    const execute = tool.execute as unknown as ToolExecute;
    const result = await execute({ productName: 'Payouts', productDesc: 'The payouts product.' });

    expect(result.state).toBe('needs-you');
    expect(String(result.message)).not.toMatch(/\bgit\b|working tree|porcelain/i);
    expect(fs.existsSync(path.join(repoRoot, 'products', 'payouts'))).toBe(false);
  });
});

describe('kb_add_product — repo-local identity fallback', () => {
  it('succeeds using repo-local git identity when --global is unset (resolveAuthor would throw)', async () => {
    // Force a global-identity-unset bootstrap (GIT_CONFIG_GLOBAL points at
    // an empty file), regardless of the host machine's own config, so
    // scaffoldValueStream deterministically falls back to setting
    // repo-local user.name/user.email (its own documented behavior). The
    // tool must then read that repo-local identity itself, never `--global`
    // (which `resolveAuthor` would throw on for a repo like this one).
    const localWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-kb-add-product-local-identity-'));
    const emptyGlobal = path.join(localWorkDir, 'empty-global-gitconfig');
    fs.writeFileSync(emptyGlobal, '');
    const forcedEnv = { ...fixedOpts.env, GIT_CONFIG_GLOBAL: emptyGlobal };

    try {
      const { repoRoot: localRepoRoot } = scaffoldValueStream(
        {
          streamName: 'Payments',
          streamDesc: 'One value stream for every payments product.',
          productName: 'Checkout',
          productDesc: 'The checkout product.',
          targetDir: path.join(localWorkDir, 'payments'),
        },
        { author: fixedOpts.author, env: forcedEnv },
      );

      // scaffold set repo-local identity because --global was unset.
      const localName = execFileSync('git', ['config', 'user.name'], { cwd: localRepoRoot, env: forcedEnv }).toString().trim();
      expect(localName).toBe(fixedOpts.author.name);

      const originalGlobal = process.env.GIT_CONFIG_GLOBAL;
      process.env.GIT_CONFIG_GLOBAL = emptyGlobal;
      try {
        const tool = buildKbAddProductTool({ repoRoot: localRepoRoot, mount: localRepoRoot });
        const execute = tool.execute as unknown as ToolExecute;
        const result = await execute({ productName: 'Payouts', productDesc: 'The payouts product.' });
        expect(result.state).toBe('ok');
      } finally {
        if (originalGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
        else process.env.GIT_CONFIG_GLOBAL = originalGlobal;
      }
    } finally {
      fs.rmSync(localWorkDir, { recursive: true, force: true });
    }
  });
});

describe('translateAddProductError — invariant 7 (never leak git/YAML vocabulary or the raw Error.message)', () => {
  it('translates a "no author identity" reason into PM language with zero git vocabulary', () => {
    const message = translateAddProductError(
      new Error('no author identity available: pass opts.author, or set git config --global user.name/user.email'),
    );
    expect(message).not.toMatch(/git|config|commit/i);
    expect(message).toMatch(/name.*email|email.*name/i);
  });

  it('falls back to a fixed PM-safe message that never contains the underlying Error.message', () => {
    const raw = 'ENOENT: some obscure internal path /var/x/y/z failed unexpectedly';
    const message = translateAddProductError(new Error(raw));
    expect(message).not.toContain(raw);
    expect(message).toBe("Couldn't add that product — nothing was changed. Try again, and if it keeps happening something needs a developer's eyes.");
  });
});

describe('kb_add_product — GateRedError propagates out of execute (invariant 7: a red gate is a scaffolder bug, not a chat message)', () => {
  it('throws instead of returning a needs-you message when the committed okf-check gate exits red', async () => {
    // Corrupt the committed gate script itself so runGate deterministically
    // fails, the same way a real scaffolder bug would — without needing to
    // know okf-check.mjs's internal validation rules.
    const gatePath = path.join(repoRoot, '.pdlc', 'okf-check.mjs');
    fs.writeFileSync(gatePath, 'process.exit(1);\n');
    execFileSync('git', ['add', '-A'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'test: corrupt gate to force red'], { cwd: repoRoot, env: fixedOpts.env });

    const tool = buildKbAddProductTool({ repoRoot, mount: repoRoot });
    const execute = tool.execute as unknown as ToolExecute;

    await expect(execute({ productName: 'Payouts', productDesc: 'The payouts product.' })).rejects.toThrow(GateRedError);
  });
});
