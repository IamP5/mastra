/**
 * `pdlc init` — the pre-mount bootstrap CLI (ticket 10 §3.1/§3.3, issue 12
 * §2-3). Everything here runs BEFORE a repo exists, so none of it can be a
 * skill (issue 12 §0's chicken-and-egg). This module is deliberately split
 * into pure, unit-testable pieces (answer assembly, flag parsing, default
 * dir, the greeting) and a thin orchestration function that does the actual
 * prompting/scaffolding/chdir — the orchestration is exercised end-to-end in
 * tests via an injected `ask` function, never real readline.
 *
 * `src/main.ts` dispatches to `runInitCommand` the moment it sees
 * `argv[2] === 'init'`, before mount resolution or the headless-flag check —
 * see the risk note there about the SDK's strict:false parser.
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { findRepoRoot } from './mount.js';
import {
  ScaffoldError,
  scaffoldValueStream,
  slugify,
  validateSlug,
  type Author,
  type ScaffoldAnswers,
} from './bootstrap/scaffold.js';

/** Raised for any PM-facing input problem discovered before scaffold.ts runs. Never surfaces git/YAML vocabulary. */
export class InitInputError extends Error {}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

/**
 * Same single-line/no-quotes/no-bare-`---` rule `scaffold.ts`'s internal
 * `requireText` enforces, duplicated here (not exported there) so `pdlc
 * init` can validate — and re-prompt on — bad input before ever touching the
 * filesystem, in PM language instead of scaffold.ts's frontmatter-flavored
 * message.
 */
export function validateAnswerLine(value: string, field: string): string {
  const trimmed = (value ?? '').trim();
  if (trimmed === '') {
    throw new InitInputError(`${field} can't be empty.`);
  }
  if (/[\n\r"]/.test(trimmed)) {
    throw new InitInputError(`${field} needs to be a single line, with no quote marks.`);
  }
  if (trimmed === '---') {
    throw new InitInputError(`${field} can't be exactly "---".`);
  }
  return trimmed;
}

/** Validates a name against the same slug rules scaffold.ts enforces, in PM language. */
export function validateNameForSlug(value: string, field: string, opts: { existing?: Iterable<string> } = {}): string {
  const trimmed = validateAnswerLine(value, field);
  const slug = slugify(trimmed);
  try {
    validateSlug(slug, opts);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (reason.includes('reserved')) {
      throw new InitInputError(`"${trimmed}" is a reserved name — pick something else for ${field}.`);
    }
    if (reason.includes('already exists')) {
      throw new InitInputError(`"${trimmed}" is already in use — pick a different ${field}.`);
    }
    throw new InitInputError(`"${trimmed}" isn't usable as a name for ${field} — try letters, numbers, and spaces.`);
  }
  return trimmed;
}

/** Default location per issue 12 §3.1: `~/ProductStudio/<stream-slug>`. */
export function defaultTargetDir(streamSlug: string, homedir: string = os.homedir()): string {
  return path.join(homedir, 'ProductStudio', streamSlug);
}

export interface InitFlags {
  streamName?: string;
  streamDesc?: string;
  productName?: string;
  productDesc?: string;
  dir?: string;
}

/**
 * Parses the non-interactive form: `pdlc init "Payments" --product Checkout
 * --product-desc "..." --stream-desc "..." --dir <path>`. The first
 * non-flag token (if any) is the stream name; every flag takes exactly one
 * value. Unknown flags are ignored here.
 *
 * `-p`/`--prompt` are also recognized here purely as value-consuming flags
 * (their value is discarded — `selectInitMode` is what actually reads them
 * to pick headless mode): main.ts does NOT pre-strip them before `init`'s
 * argv reaches this parser, so without an explicit case here `-p "hello
 * there team"` would fall through to the positional branch and get
 * misread as the stream name.
 */
export function parseInitArgs(argv: string[]): InitFlags {
  const flags: InitFlags = {};
  let i = 0;
  let sawPositional = false;
  while (i < argv.length) {
    const tok = argv[i];
    if (tok === '--product') {
      flags.productName = argv[++i];
    } else if (tok === '--product-desc') {
      flags.productDesc = argv[++i];
    } else if (tok === '--stream-desc') {
      flags.streamDesc = argv[++i];
    } else if (tok === '--dir') {
      flags.dir = argv[++i];
    } else if (tok === '-p' || tok === '--prompt') {
      i++; // consume and discard the prompt value — never a positional
    } else if (!sawPositional && tok !== undefined && !tok.startsWith('-')) {
      flags.streamName = tok;
      sawPositional = true;
    }
    i++;
  }
  return flags;
}

export interface InitRawAnswers {
  streamName: string;
  streamDesc: string;
  productName: string;
  productDesc: string;
  /** Empty string means "use the default". */
  targetDir: string;
}

/**
 * Pure assembly: validates every field, applies the default location, and
 * returns the exact shape `scaffoldValueStream` expects. Throws
 * `InitInputError` on the first bad field — callers decide whether that
 * means re-prompting (interactive) or exiting (non-interactive flags).
 */
export function assembleAnswers(raw: InitRawAnswers, opts: { homedir?: string } = {}): ScaffoldAnswers {
  const streamName = validateNameForSlug(raw.streamName, 'the value stream name');
  const streamDesc = validateAnswerLine(raw.streamDesc, 'the one-sentence description');
  const productName = validateNameForSlug(raw.productName, 'the product name');
  const productDesc = validateAnswerLine(raw.productDesc, 'the product\'s one-sentence description');

  const streamSlug = slugify(streamName);
  const productSlug = slugify(productName);
  if (productSlug === streamSlug) {
    throw new InitInputError('The product name needs to be different from the value stream name.');
  }

  const trimmedDir = (raw.targetDir ?? '').trim();
  const targetDir = trimmedDir === '' ? defaultTargetDir(streamSlug, opts.homedir) : trimmedDir;

  return { streamName, streamDesc, productName, productDesc, targetDir };
}

/**
 * Sent as `MastraTUI`'s `initialMessage` (a plain user message — no slash
 * expansion, mastra-tui.ts:280) the moment the fresh repo is mounted. Names
 * the `pdlc-init` skill explicitly so the agent picks it up even though
 * nothing expanded the slash for it, and stays in PM vocabulary throughout
 * (never "git", "repo", "commit").
 */
export function buildInitGreeting(): string {
  return [
    'This value stream was just created — there is nothing in it yet besides the first product.',
    '',
    "Run the pdlc-init skill now: grill me briefly on the charter (what this stream is, who it's for, and what metric says it's winning), then ask about the product's vision. After that, offer to build a first competitor benchmark and offer a first discovery — I can skip either.",
  ].join('\n');
}

/**
 * Decides whether `pdlc init`'s post-scaffold boot goes headless or into the
 * interactive TUI. `argvAfterInit` is the same slice `runInitCommand` takes
 * (argv after `init`) — NOT raw `process.argv`, whose `argv[2] === 'init'`
 * token would otherwise be miscounted as a positional prompt by a
 * general-purpose headless-flag scanner and always force headless mode
 * (ticket 10 review finding). Only the two flags that actually select
 * headless mode are checked here.
 */
export function selectInitMode(argvAfterInit: string[], opts: { isTTY?: boolean } = {}): 'headless' | 'tui' {
  const hasPromptFlag = argvAfterInit.some(a => a === '-p' || a === '--prompt');
  const isTTY = opts.isTTY ?? process.stdin.isTTY;
  return hasPromptFlag || !isTTY ? 'headless' : 'tui';
}

/** PM-language refusal shown when `pdlc init` is run inside an existing value stream. Never mentions git/repo. */
export function existingStreamMessage(_repoRoot: string): string {
  return (
    "There's already a value stream here — pdlc init only creates new ones. " +
    "Repairing or reopening this one isn't available yet; run pdlc in this folder to keep working in it."
  );
}

// ---------------------------------------------------------------------------
// orchestration
// ---------------------------------------------------------------------------

export type AskFn = (question: string) => Promise<string>;

export interface RunInitDeps {
  /** Injected prompt function — node:readline/promises in production, a canned responder in tests. */
  ask: AskFn;
  cwd?: string;
  homedir?: string;
  env?: NodeJS.ProcessEnv;
  /** Overridable for tests; defaults to the real repo-root walk. */
  findRepoRoot?: (cwd: string) => string | null;
  /** Overridable for tests; defaults to the real scaffolder. */
  scaffoldValueStream?: typeof scaffoldValueStream;
  print?: (msg: string) => void;
}

/** Exported for src/join.ts, which reuses this same re-prompt-on-error loop for its own identity fallback. */
export async function askUntilValid(ask: AskFn, question: string, validate: (raw: string) => string, print: (msg: string) => void): Promise<string> {
  for (;;) {
    const raw = await ask(question);
    try {
      return validate(raw);
    } catch (err) {
      print(err instanceof Error ? err.message : String(err));
    }
  }
}

/** Exported for src/join.ts, which needs the same global-identity check/fallback for a freshly-cloned repo (ticket 16). */
export function readGlobalGitIdentity(env: NodeJS.ProcessEnv): Author | undefined {
  try {
    const name = execFileSync('git', ['config', '--global', 'user.name'], { stdio: 'pipe', env }).toString().trim();
    const email = execFileSync('git', ['config', '--global', 'user.email'], { stdio: 'pipe', env }).toString().trim();
    if (name && email) return { name, email };
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Collects the three inputs (interactively or from flags), resolves an
 * author without ever saying "git config" to the PM, scaffolds the value
 * stream, and `chdir`s into it. Returns the new repo root for `main.ts` to
 * boot the TUI at (mount = repoRoot explicitly — see the mount-trap risk
 * note in main.ts).
 */
export async function runInitCommand(argvAfterInit: string[], deps: RunInitDeps): Promise<{ repoRoot: string }> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const findRoot = deps.findRepoRoot ?? findRepoRoot;
  const scaffold = deps.scaffoldValueStream ?? scaffoldValueStream;
  const print = deps.print ?? ((msg: string) => process.stderr.write(`${msg}\n`));

  const existing = findRoot(cwd);
  if (existing) {
    throw new InitInputError(existingStreamMessage(existing));
  }

  const flags = parseInitArgs(argvAfterInit);

  const streamName = flags.streamName
    ? validateNameForSlug(flags.streamName, 'the value stream name')
    : await askUntilValid(deps.ask, 'What should we call this value stream? ', v => validateNameForSlug(v, 'the value stream name'), print);
  const streamDesc = flags.streamDesc
    ? validateAnswerLine(flags.streamDesc, 'the one-sentence description')
    : await askUntilValid(deps.ask, 'In one sentence, what is it? ', v => validateAnswerLine(v, 'the one-sentence description'), print);
  const productName = flags.productName
    ? validateNameForSlug(flags.productName, 'the product name', {})
    : await askUntilValid(deps.ask, 'What is the first product in it called? ', v => validateNameForSlug(v, 'the product name'), print);
  const productDesc = flags.productDesc
    ? validateAnswerLine(flags.productDesc, "the product's one-sentence description")
    : await askUntilValid(
        deps.ask,
        'In one sentence, what does it do? ',
        v => validateAnswerLine(v, "the product's one-sentence description"),
        print,
      );

  const defaultDir = defaultTargetDir(slugify(streamName), deps.homedir);
  const targetDir =
    flags.dir !== undefined
      ? flags.dir.trim() === ''
        ? defaultDir
        : flags.dir.trim()
      : (await deps.ask(`Where should it live? [${defaultDir}] `)).trim() || defaultDir;

  const answers = assembleAnswers({ streamName, streamDesc, productName, productDesc, targetDir }, { homedir: deps.homedir });

  let author = readGlobalGitIdentity(env);
  if (!author) {
    const name = await askUntilValid(
      deps.ask,
      'How should your saved work be signed — what name? ',
      v => validateAnswerLine(v, 'your name'),
      print,
    );
    const email = await askUntilValid(
      deps.ask,
      'And an email to go with it? ',
      v => validateAnswerLine(v, 'your email'),
      print,
    );
    author = { name, email };
  }

  let repoRoot: string;
  try {
    ({ repoRoot } = scaffold(answers, { author, env }));
  } catch (err) {
    if (err instanceof ScaffoldError) {
      throw new InitInputError(err.message);
    }
    throw err;
  }

  process.chdir(repoRoot);
  return { repoRoot };
}
