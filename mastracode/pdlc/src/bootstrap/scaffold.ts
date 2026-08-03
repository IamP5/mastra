// scaffold.ts — the deterministic value-stream scaffolder (ticket 04).
//
// Two call sites share one template function (copyDir/stampTree from
// ./template.js): scaffoldValueStream bootstraps a brand-new repo via
// tmp+rename atomicity; addProduct mounts the same product/ template into an
// existing repo. Neither invents prose — every written string is either
// structural or a verbatim wizard answer.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKER_VERSION, parseFrontmatter, parseYamlSubset } from '../../repo-template/pdlc/okf-check.mjs';
import { copyDir, stampTree } from './template.js';

const repoTemplateDir = fileURLToPath(new URL('../../repo-template', import.meta.url));
const packageRoot = fileURLToPath(new URL('../..', import.meta.url));

export class ScaffoldError extends Error {}

/** Thrown when the copied, committed `.pdlc/okf-check.mjs` gate exits red. */
export class GateRedError extends Error {
  constructor(
    public readonly root: string,
    output: string,
  ) {
    super(`okf-check gate is red at "${root}" — this indicates a scaffolder bug, not a user error:\n${output}`);
    this.name = 'GateRedError';
  }
}

export interface Author {
  name: string;
  email: string;
}

export interface ScaffoldOptions {
  /** The PM's commit author. Never invented — resolveAuthor falls back only to already-set global git config. */
  author?: Author;
  /** Passed through to every git/node subprocess call, merged over process.env (opts.env wins). */
  env?: NodeJS.ProcessEnv;
}

export interface ScaffoldAnswers {
  streamName: string;
  streamDesc: string;
  productName: string;
  productDesc: string;
  targetDir: string;
}

export interface ScaffoldResult {
  repoRoot: string;
}

const COMMITTER_NAME = 'pdlc-studio';
const COMMITTER_EMAIL = 'pdlc-studio@localhost';

// ---------------------------------------------------------------------------
// slug helpers
// ---------------------------------------------------------------------------

const RESERVED_SLUGS = new Set(['stream', 'index']);

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function validateSlug(slug: string, opts: { existing?: Iterable<string> } = {}): void {
  if (slug === '') {
    throw new ScaffoldError('slug must not be empty');
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    throw new ScaffoldError(`slug "${slug}" is not kebab-case`);
  }
  if (RESERVED_SLUGS.has(slug)) {
    throw new ScaffoldError(`"${slug}" is a reserved slug`);
  }
  if (opts.existing) {
    for (const existing of opts.existing) {
      if (existing === slug) {
        throw new ScaffoldError(`slug "${slug}" already exists`);
      }
    }
  }
}

function requireText(value: string, field: string): string {
  const trimmed = (value ?? '').trim();
  if (trimmed === '') {
    throw new ScaffoldError(`"${field}" must not be empty`);
  }
  // Answers are stamped verbatim into quoted YAML frontmatter scalars and
  // markdown body/link text. A newline or embedded quote can corrupt
  // frontmatter (parseFrontmatter stops at the first `---` line) while the
  // gate stays green, so we reject rather than escape.
  if (/[\n\r"]/.test(trimmed)) {
    throw new ScaffoldError(`"${field}" must be a single-line answer without quotes or line breaks`);
  }
  // Defense in depth: a bare "---" would still be indistinguishable from a
  // frontmatter delimiter even though it contains no newline/quote itself.
  if (trimmed === '---') {
    throw new ScaffoldError(`"${field}" must not be exactly "---"`);
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// git identity + subprocess helpers
// ---------------------------------------------------------------------------

function mergedEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  return { ...process.env, ...(env ?? {}) };
}

function readGlobalGitConfig(key: string, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const out = execFileSync('git', ['config', '--global', key], { stdio: 'pipe', env }).toString().trim();
    return out === '' ? undefined : out;
  } catch {
    return undefined;
  }
}

function resolveAuthor(opts: ScaffoldOptions, env: NodeJS.ProcessEnv): Author {
  if (opts.author) return opts.author;
  const name = readGlobalGitConfig('user.name', env);
  const email = readGlobalGitConfig('user.email', env);
  if (!name || !email) {
    throw new ScaffoldError(
      'no author identity available: pass opts.author, or set git config --global user.name/user.email',
    );
  }
  return { name, email };
}

function assertGitAvailable(env: NodeJS.ProcessEnv): void {
  try {
    execFileSync('git', ['--version'], { stdio: 'pipe', env });
  } catch {
    throw new ScaffoldError('git is required but not available (git --version failed)');
  }
}

function buildCommitEnv(env: NodeJS.ProcessEnv, author: Author): NodeJS.ProcessEnv {
  return {
    ...env,
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: COMMITTER_EMAIL,
  };
}

/** Runs the committed `.pdlc/okf-check.mjs` inside `root` — the exact copy a joiner would run, not in-process runCheck(). */
function runGate(root: string, env: NodeJS.ProcessEnv): void {
  try {
    execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: root, stdio: 'pipe', env });
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    const output = [e.stdout?.toString(), e.stderr?.toString()].filter(Boolean).join('\n');
    throw new GateRedError(root, output);
  }
}

// ---------------------------------------------------------------------------
// manifest generation — .pdlc/manifest.yaml is generated, never templated
// ---------------------------------------------------------------------------

function sha256File(absPath: string): string {
  return createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function writeManifest(root: string): void {
  const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { version: string };
  const registry = parseYamlSubset(fs.readFileSync(path.join(root, '.pdlc', 'schema', 'types.yaml'), 'utf8')) as {
    schema_version: string | number;
  };
  const assets = [
    { assetPath: '.pdlc/okf-check.mjs', sha256: sha256File(path.join(root, '.pdlc', 'okf-check.mjs')) },
    { assetPath: '.pdlc/pdlc-sync.mjs', sha256: sha256File(path.join(root, '.pdlc', 'pdlc-sync.mjs')) },
    { assetPath: '.pdlc/hooks.json', sha256: sha256File(path.join(root, '.pdlc', 'hooks.json')) },
    {
      assetPath: '.pdlc/hooks/session-init.sh',
      sha256: sha256File(path.join(root, '.pdlc', 'hooks', 'session-init.sh')),
    },
  ];
  const lines = [
    'manifest_version: 1',
    `dist_version: ${pkg.version}`,
    `checker_version: ${CHECKER_VERSION}`,
    `schema_version: ${String(registry.schema_version)}`,
    'assets:',
    ...assets.map((a) => `  - { path: ${a.assetPath}, sha256: ${a.sha256} }`),
    '',
  ];
  fs.writeFileSync(path.join(root, '.pdlc', 'manifest.yaml'), lines.join('\n'));
}

// ---------------------------------------------------------------------------
// scaffoldValueStream
// ---------------------------------------------------------------------------

export function scaffoldValueStream(answers: ScaffoldAnswers, opts: ScaffoldOptions): ScaffoldResult {
  const env = mergedEnv(opts.env);

  // (1) validate slugs/answers
  const streamTitle = requireText(answers.streamName, 'streamName');
  const streamDesc = requireText(answers.streamDesc, 'streamDesc');
  const productTitle = requireText(answers.productName, 'productName');
  const productDesc = requireText(answers.productDesc, 'productDesc');
  const streamSlug = slugify(answers.streamName);
  validateSlug(streamSlug);
  const productSlug = slugify(answers.productName);
  validateSlug(productSlug);
  if (productSlug === streamSlug) {
    throw new ScaffoldError(`product slug "${productSlug}" must not equal the stream slug`);
  }
  const targetDir = path.resolve(requireText(answers.targetDir, 'targetDir'));

  // (2) preflight
  assertGitAvailable(env);
  if (fs.existsSync(targetDir)) {
    const stat = fs.statSync(targetDir);
    if (!stat.isDirectory()) {
      throw new ScaffoldError(`target "${targetDir}" exists and is not a directory`);
    }
    if (fs.readdirSync(targetDir).length > 0) {
      throw new ScaffoldError(`target "${targetDir}" exists and is not empty`);
    }
  }
  const author = resolveAuthor(opts, env);

  // (3) assemble+stamp into a sibling tmp dir (same filesystem as target, for renameSync)
  const tmpDir = `${targetDir}.tmp-${process.pid}`;
  fs.rmSync(tmpDir, { recursive: true, force: true });

  try {
    copyDir(path.join(repoTemplateDir, 'value-stream'), tmpDir);
    copyDir(path.join(repoTemplateDir, 'product'), path.join(tmpDir, 'products', productSlug));
    copyDir(path.join(repoTemplateDir, 'pdlc'), path.join(tmpDir, '.pdlc'));

    const registry = parseYamlSubset(
      fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'schema', 'types.yaml'), 'utf8'),
    ) as { schema_version: string | number };
    const schemaVersion = String(registry.schema_version);

    stampTree(tmpDir, {
      __STREAM_TITLE__: streamTitle,
      __STREAM_DESC__: streamDesc,
      __PRODUCT_TITLE__: productTitle,
      __PRODUCT_SLUG__: productSlug,
      __PRODUCT_DESC__: productDesc,
      __SCHEMA_VERSION__: schemaVersion,
    });

    writeManifest(tmpDir);

    // (4) git init + repo-local config
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpDir, stdio: 'pipe', env });
    execFileSync('git', ['config', 'pull.rebase', 'true'], { cwd: tmpDir, stdio: 'pipe', env });
    execFileSync('git', ['config', 'rebase.autoStash', 'false'], { cwd: tmpDir, stdio: 'pipe', env });
    execFileSync('git', ['config', 'push.default', 'current'], { cwd: tmpDir, stdio: 'pipe', env });
    if (!readGlobalGitConfig('user.name', env)) {
      execFileSync('git', ['config', 'user.name', author.name], { cwd: tmpDir, stdio: 'pipe', env });
    }
    if (!readGlobalGitConfig('user.email', env)) {
      execFileSync('git', ['config', 'user.email', author.email], { cwd: tmpDir, stdio: 'pipe', env });
    }

    // (5) Gate 1 — exercise the committed checker, not in-process runCheck()
    runGate(tmpDir, env);

    // (6) exactly one commit
    execFileSync('git', ['add', '-A'], { cwd: tmpDir, stdio: 'pipe', env });
    execFileSync(
      'git',
      ['commit', '-m', `pdlc(stream): bootstrap valuestream ${streamSlug}`],
      { cwd: tmpDir, stdio: 'pipe', env: buildCommitEnv(env, author) },
    );

    // (7) rename tmp -> target
    if (fs.existsSync(targetDir)) {
      fs.rmdirSync(targetDir);
    }
    fs.renameSync(tmpDir, targetDir);

    return { repoRoot: targetDir };
  } catch (err) {
    if (err instanceof GateRedError) {
      // Red = scaffolder bug: keep the tmp dir for inspection.
      throw err;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// addProduct — same template function, second call site, root mount only
// ---------------------------------------------------------------------------

export interface AddProductAnswers {
  productName: string;
  productDesc: string;
}

export interface AddProductResult {
  productSlug: string;
}

export function addProduct(repoRoot: string, answers: AddProductAnswers, opts: ScaffoldOptions = {}): AddProductResult {
  const root = path.resolve(repoRoot);
  const env = mergedEnv(opts.env);

  assertGitAvailable(env);

  let status: string;
  try {
    status = execFileSync('git', ['status', '--porcelain'], { cwd: root, stdio: 'pipe', env }).toString();
  } catch {
    throw new ScaffoldError(`"${root}" is not a git repository (git status failed)`);
  }
  if (status.trim() !== '') {
    throw new ScaffoldError('addProduct requires a clean working tree (git status --porcelain must be empty)');
  }

  const productTitle = requireText(answers.productName, 'productName');
  const productDesc = requireText(answers.productDesc, 'productDesc');
  const productSlug = slugify(answers.productName);

  const productsDir = path.join(root, 'products');
  const existingSlugs = fs.existsSync(productsDir)
    ? fs
        .readdirSync(productsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  validateSlug(productSlug, { existing: existingSlugs });

  const rootIndexPath = path.join(root, 'index.md');
  const { frontmatter: rootFrontmatter } = parseFrontmatter(fs.readFileSync(rootIndexPath, 'utf8'));
  const pdlcSchema = rootFrontmatter?.pdlc_schema;
  if (pdlcSchema === undefined || pdlcSchema === null || String(pdlcSchema) === '') {
    throw new ScaffoldError(`root "${rootIndexPath}" has no pdlc_schema — not a valid value-stream bundle root`);
  }

  const productsIndexPath = path.join(productsDir, 'index.md');
  const priorProductsIndex = fs.readFileSync(productsIndexPath, 'utf8');
  const productDir = path.join(productsDir, productSlug);
  if (fs.existsSync(productDir)) {
    throw new ScaffoldError(`"${productDir}" already exists`);
  }

  const rollback = () => {
    fs.writeFileSync(productsIndexPath, priorProductsIndex);
    fs.rmSync(productDir, { recursive: true, force: true });
    // Also unstage anything `git add` staged before the failure (e.g. Gate 1
    // ran green but the commit failed, such as a rejecting pre-commit hook).
    // The clean-tree precondition above guarantees nothing else was staged,
    // so this scoped reset cannot clobber unrelated user state. Tolerate
    // failure so rollback never masks the original error (e.g. when the
    // failure happened before any staging, or this isn't a git repo).
    try {
      execFileSync(
        'git',
        ['reset', '--', path.relative(root, productDir), path.relative(root, productsIndexPath)],
        { cwd: root, stdio: 'pipe', env },
      );
    } catch {
      // ignore — best-effort index cleanup
    }
  };

  try {
    copyDir(path.join(repoTemplateDir, 'product'), productDir);
    stampTree(productDir, {
      __PRODUCT_TITLE__: productTitle,
      __PRODUCT_DESC__: productDesc,
      __SCHEMA_VERSION__: String(pdlcSchema),
    });

    const bullet = `* [${productTitle}](./${productSlug}/index.md) - ${productDesc}\n`;
    const separator = priorProductsIndex.length === 0 || priorProductsIndex.endsWith('\n') ? '' : '\n';
    fs.writeFileSync(productsIndexPath, `${priorProductsIndex}${separator}${bullet}`);

    // Gate 1 — exercise the committed checker over the whole repo (index/link integrity spans the mount).
    runGate(root, env);

    const author = resolveAuthor(opts, env);
    execFileSync(
      'git',
      ['add', '--', path.relative(root, productDir), path.relative(root, productsIndexPath)],
      { cwd: root, stdio: 'pipe', env },
    );
    execFileSync(
      'git',
      ['commit', '-m', `pdlc(stream): add product ${productSlug}`],
      { cwd: root, stdio: 'pipe', env: buildCommitEnv(env, author) },
    );

    return { productSlug };
  } catch (err) {
    // Restores the exact prior products/index.md bytes, removes the new dir,
    // and unstages any partial git add (best-effort).
    rollback();
    throw err;
  }
}
