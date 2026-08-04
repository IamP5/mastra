// init.test.ts — pure-function tests for `pdlc init` (ticket 10 §1): answer
// assembly, default location, flag parsing, the refuse-inside-repo message,
// and the greeting content. Never spins up real readline; interactive flows
// are exercised through `runInitCommand` with a canned `ask` function.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import {
  assembleAnswers,
  buildInitGreeting,
  defaultTargetDir,
  existingStreamMessage,
  InitInputError,
  parseInitArgs,
  runInitCommand,
  selectInitMode,
  validateAnswerLine,
  validateNameForSlug,
} from '../src/init.js';

describe('defaultTargetDir', () => {
  it('defaults to ~/ProductStudio/<stream-slug>', () => {
    expect(defaultTargetDir('payments', '/home/pm')).toBe(path.join('/home/pm', 'ProductStudio', 'payments'));
  });
});

describe('selectInitMode', () => {
  it('picks the TUI path for `pdlc init` with a TTY and no flags (argv after "init" is empty)', () => {
    // Regression for the ticket 10 review finding: a naive scan of raw
    // process.argv (['node', 'pdlc', 'init']) would miscount "init" itself
    // as a positional prompt and always select headless. selectInitMode only
    // ever sees argv *after* init.
    expect(selectInitMode([], { isTTY: true })).toBe('tui');
  });

  it('picks headless when `-p`/`--prompt` is passed after init, TTY or not', () => {
    expect(selectInitMode(['-p', 'hello'], { isTTY: true })).toBe('headless');
    expect(selectInitMode(['--prompt', 'hello'], { isTTY: true })).toBe('headless');
  });

  it('picks headless when stdin is not a TTY, even with no flags', () => {
    expect(selectInitMode([], { isTTY: false })).toBe('headless');
  });

  it('picks the TUI path when other, unrelated init flags are present with a TTY', () => {
    expect(selectInitMode(['Payments', '--product', 'Checkout'], { isTTY: true })).toBe('tui');
  });
});

describe('parseInitArgs', () => {
  it('parses the positional stream name plus every flag', () => {
    const flags = parseInitArgs([
      'Payments',
      '--product',
      'Checkout',
      '--product-desc',
      'The checkout product.',
      '--stream-desc',
      'One stream for payments.',
      '--dir',
      '/tmp/payments',
    ]);
    expect(flags).toEqual({
      streamName: 'Payments',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      streamDesc: 'One stream for payments.',
      dir: '/tmp/payments',
    });
  });

  it('returns an empty object with no args (fully interactive)', () => {
    expect(parseInitArgs([])).toEqual({});
  });

  it('parses flags with no positional stream name', () => {
    const flags = parseInitArgs(['--product', 'Checkout']);
    expect(flags.streamName).toBeUndefined();
    expect(flags.productName).toBe('Checkout');
  });

  it('consumes -p/--prompt and their value so neither is ever misread as the positional stream name', () => {
    expect(parseInitArgs(['-p', 'hello there team']).streamName).toBeUndefined();
    expect(parseInitArgs(['--prompt', 'hello there team']).streamName).toBeUndefined();
  });

  it('still reads a preceding positional stream name when -p/--prompt follows it', () => {
    const flags = parseInitArgs(['Payments', '-p', 'msg']);
    expect(flags.streamName).toBe('Payments');
  });
});

describe('validateAnswerLine', () => {
  it('rejects empty, multi-line, quoted, and bare "---" answers, in PM language', () => {
    expect(() => validateAnswerLine('', 'the description')).toThrow(InitInputError);
    expect(() => validateAnswerLine('line one\nline two', 'the description')).toThrow(InitInputError);
    expect(() => validateAnswerLine('has "quotes"', 'the description')).toThrow(InitInputError);
    expect(() => validateAnswerLine('---', 'the description')).toThrow(InitInputError);
    for (const bad of ['', 'a\nb', 'a"b', '---']) {
      try {
        validateAnswerLine(bad, 'the description');
        expect.fail('expected throw');
      } catch (err) {
        expect(String((err as Error).message)).not.toMatch(/git|yaml|frontmatter/i);
      }
    }
  });

  it('trims and accepts a clean single-line answer', () => {
    expect(validateAnswerLine('  Payments  ', 'the name')).toBe('Payments');
  });
});

describe('validateNameForSlug', () => {
  it('rejects a reserved name in PM language', () => {
    expect(() => validateNameForSlug('Stream', 'the value stream name')).toThrow(InitInputError);
  });

  it('rejects a name colliding with an existing slug', () => {
    expect(() => validateNameForSlug('Checkout', 'the product name', { existing: ['checkout'] })).toThrow(InitInputError);
  });

  it('accepts a normal name', () => {
    expect(validateNameForSlug('Checkout', 'the product name')).toBe('Checkout');
  });
});

describe('assembleAnswers', () => {
  const base = { streamName: 'Payments', streamDesc: 'One stream.', productName: 'Checkout', productDesc: 'The checkout product.', targetDir: '' };

  it('applies the default target dir when none is given', () => {
    const answers = assembleAnswers(base, { homedir: '/home/pm' });
    expect(answers.targetDir).toBe(path.join('/home/pm', 'ProductStudio', 'payments'));
    expect(answers).toMatchObject({
      streamName: 'Payments',
      streamDesc: 'One stream.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
    });
  });

  it('keeps an explicit target dir', () => {
    const answers = assembleAnswers({ ...base, targetDir: '/tmp/somewhere' }, { homedir: '/home/pm' });
    expect(answers.targetDir).toBe('/tmp/somewhere');
  });

  it('rejects a product name equal to the stream name (slug collision)', () => {
    expect(() => assembleAnswers({ ...base, productName: 'Payments' }, { homedir: '/home/pm' })).toThrow(InitInputError);
  });

  it('rejects any missing field before touching the filesystem', () => {
    expect(() => assembleAnswers({ ...base, streamDesc: '' }, { homedir: '/home/pm' })).toThrow(InitInputError);
  });
});

describe('existingStreamMessage', () => {
  it('never mentions git/repo vocabulary', () => {
    const msg = existingStreamMessage('/home/pm/ProductStudio/payments');
    expect(msg).not.toMatch(/\bgit\b|\brepo\b|\.pdlc\b/);
    expect(msg.length).toBeGreaterThan(0);
  });
});

describe('buildInitGreeting', () => {
  it('names the pdlc-init skill and stays PM-language', () => {
    const greeting = buildInitGreeting();
    expect(greeting).toMatch(/pdlc-init/);
    expect(greeting).not.toMatch(/\bgit\b|\bcommit\b|\brepo\b/i);
    expect(greeting.length).toBeGreaterThan(0);
  });
});

describe('runInitCommand — refuse inside an existing stream', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-init-refuse-'));
  });
  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('throws InitInputError without prompting or scaffolding when already inside a value stream', async () => {
    const target = path.join(workDir, 'payments');
    scaffoldValueStream(
      { streamName: 'Payments', streamDesc: 'One stream.', productName: 'Checkout', productDesc: 'The checkout product.', targetDir: target },
      { author: { name: 'PM Test', email: 'pm@example.com' } },
    );

    const ask = async () => {
      throw new Error('must not prompt when refusing');
    };

    await expect(
      runInitCommand([], {
        ask,
        cwd: target,
        homedir: workDir,
      }),
    ).rejects.toThrow(InitInputError);
  });
});

describe('runInitCommand — non-interactive flags, full run', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-init-run-'));
  });
  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('scaffolds from flags alone, never calling ask, and chdirs into the new repo', async () => {
    const target = path.join(workDir, 'payments');
    const originalCwd = process.cwd();
    const ask = async () => {
      throw new Error('must not prompt when every field is flagged and identity is provided');
    };

    // Force a deterministic --global identity via GIT_CONFIG_GLOBAL (git
    // >=2.32) so this test never depends on the host machine's own config.
    const globalConfigPath = path.join(workDir, 'gitconfig-global');
    fs.writeFileSync(globalConfigPath, '[user]\n\tname = PM Test\n\temail = pm@example.com\n');

    try {
      const { repoRoot } = await runInitCommand(
        ['Payments', '--stream-desc', 'One stream.', '--product', 'Checkout', '--product-desc', 'The checkout product.', '--dir', target],
        {
          ask,
          cwd: workDir,
          homedir: workDir,
          env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: globalConfigPath,
            GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
            GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
          },
          findRepoRoot: () => null,
        },
      );
      expect(repoRoot).toBe(target);
      expect(fs.existsSync(path.join(target, 'index.md'))).toBe(true);
      expect(process.cwd()).toBe(fs.realpathSync(target));
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe('runInitCommand — headless-aware `ask` (main.ts runInitDispatch shape)', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-init-headless-'));
  });
  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('surfaces an InitInputError naming the missing field when `ask` throws (headless, partial flags)', async () => {
    // Mirrors what runInitDispatch now wires up for a headless invocation:
    // `ask` immediately throws instead of reading from a readline that
    // would otherwise hang forever on a non-TTY stdin.
    const ask = async (question: string) => {
      throw new InitInputError(`non-interactive init needs an answer for "${question.trim()}" — pass it as a flag (e.g. --stream-desc)`);
    };

    // streamName + productName are flagged; streamDesc is missing, so the
    // first ask() call (for the one-sentence description) is the one that
    // throws.
    await expect(
      runInitCommand(['Payments', '--product', 'Checkout', '--product-desc', 'The checkout product.'], {
        ask,
        cwd: workDir,
        homedir: workDir,
        findRepoRoot: () => null,
      }),
    ).rejects.toThrow(InitInputError);
    await expect(
      runInitCommand(['Payments', '--product', 'Checkout', '--product-desc', 'The checkout product.'], {
        ask,
        cwd: workDir,
        homedir: workDir,
        findRepoRoot: () => null,
      }),
    ).rejects.toThrow(/stream-desc/);
  });
});
