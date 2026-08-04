#!/usr/bin/env node
// okf-check.mjs — the pdlc-studio OKF conformance checker.
//
// This file is the single source of truth: it is copied verbatim into every
// value-stream repo's `.pdlc/` directory at bootstrap and IS what a repo runs
// (no app installation required). There is deliberately no second copy of
// this logic anywhere in the pdlc-studio package — see the ticket brief's
// "two-copies drift" risk note.
//
// Zero runtime dependencies: only node:fs, node:path, node:child_process.
// A minimal YAML-subset parser and a frontmatter parser are embedded below
// so `.pdlc/schema/types.yaml` never needs js-yaml/gray-matter.
//
// CLI usage (run from the repo root):
//   node .pdlc/okf-check.mjs [--scope <mount-rel-path>]
//   node .pdlc/okf-check.mjs frontier [discovery-dir] [--scope <mount-rel-path>] [--json]
//
// Default (no subcommand) output: one line per finding —
//   okf-check: L<n> <error|warning> <path> — <msg>
// Exit code: 1 iff any finding is severity "error"; warnings alone exit 0.
//
// `frontier` is a read-only query over a discovery's derived state (phase,
// frontier, refresh trigger) — it never writes anything and always exits 0
// unless the invocation itself is broken (bad path, no registry). Plain mode
// requires a single discovery-dir positional and prints one line per open,
// unblocked question: "NN <title> [question_type]". `--json` works with or
// without the positional and emits per-discovery state objects for use by a
// server route or skill.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const CHECKER_VERSION = '0.3.1';

// ---------------------------------------------------------------------------
// YAML subset parser
//
// Supports exactly what types.yaml (and frontmatter) needs: 2-space indented
// block maps, block lists ("- item"), inline lists ("[a, b]"), inline maps
// ("{ a: b, c: [d, e] }"), quoted/bare scalars, booleans, and integers. No
// anchors, no multi-line scalars, no flow-in-flow edge cases beyond one level
// of nesting deep enough for the registry shape.
// ---------------------------------------------------------------------------

function tokenizeYamlLines(text) {
  return text
    .split('\n')
    .map((raw) => ({ raw, indent: raw.length - raw.trimStart().length, content: raw.trim() }))
    .filter((l) => l.content !== '' && !l.content.startsWith('#'));
}

function splitTopLevel(str, sep) {
  const parts = [];
  let depth = 0;
  let inQuote = null;
  let current = '';
  for (const ch of str) {
    if (inQuote) {
      current += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth--;
      current += ch;
      continue;
    }
    if (ch === sep && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '' || parts.length > 0) parts.push(current);
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

function parseYamlScalar(raw) {
  const s = raw.trim();
  if (s === '') return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?(0|[1-9]\d*)$/.test(s)) return Number(s);
  return s;
}

function parseYamlValue(raw) {
  const s = raw.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1);
    return splitTopLevel(inner, ',').map(parseYamlValue);
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1);
    const obj = {};
    for (const part of splitTopLevel(inner, ',')) {
      const idx = part.indexOf(':');
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      obj[key] = parseYamlValue(val);
    }
    return obj;
  }
  return parseYamlScalar(s);
}

const YAML_KEY_RE = /^([A-Za-z0-9_.-]+):\s?(.*)$/;

function parseYamlBlock(lines, startIndex, indent) {
  const first = lines[startIndex];
  if (first.content.startsWith('- ') || first.content === '-') {
    const arr = [];
    let i = startIndex;
    while (i < lines.length && lines[i].indent === indent && (lines[i].content.startsWith('- ') || lines[i].content === '-')) {
      const rest = lines[i].content === '-' ? '' : lines[i].content.slice(2);
      arr.push(parseYamlValue(rest));
      i++;
    }
    return [arr, i];
  }

  const obj = {};
  let i = startIndex;
  while (i < lines.length && lines[i].indent === indent) {
    const line = lines[i];
    const m = line.content.match(YAML_KEY_RE);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1];
    const rawVal = m[2].trim();
    if (rawVal === '') {
      const next = lines[i + 1];
      if (next && next.indent > indent) {
        const [val, nextI] = parseYamlBlock(lines, i + 1, next.indent);
        obj[key] = val;
        i = nextI;
      } else {
        obj[key] = null;
        i++;
      }
    } else {
      obj[key] = parseYamlValue(rawVal);
      i++;
    }
  }
  return [obj, i];
}

/** Parse the dependency-free YAML subset used by types.yaml and frontmatter. */
export function parseYamlSubset(text) {
  const lines = tokenizeYamlLines(text);
  if (lines.length === 0) return {};
  const [value] = parseYamlBlock(lines, 0, lines[0].indent);
  return value;
}

// ---------------------------------------------------------------------------
// Frontmatter parser
// ---------------------------------------------------------------------------

/** Split a markdown doc into { frontmatter, body }. frontmatter is null when absent. */
export function parseFrontmatter(text) {
  const lines = text.split('\n');
  if (!lines[0] || lines[0].trim() !== '---') {
    return { frontmatter: null, body: text };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { frontmatter: null, body: text };
  const fmText = lines.slice(1, end).join('\n');
  const body = lines.slice(end + 1).join('\n');
  const frontmatter = parseYamlSubset(fmText);
  return { frontmatter, body };
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------

const EXCLUDED_DIRS = new Set(['.git', '.pdlc', 'node_modules']);

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function isPathInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Every bundle root is a directory whose index.md declares okf_version. Returns absolute dir paths. */
export function discoverBundles(root) {
  const bundles = [];
  function walk(dir) {
    const indexPath = path.join(dir, 'index.md');
    if (fs.existsSync(indexPath)) {
      const { frontmatter } = parseFrontmatter(fs.readFileSync(indexPath, 'utf8'));
      if (frontmatter && frontmatter.okf_version) bundles.push(dir);
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || EXCLUDED_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name));
    }
  }
  walk(root);
  return bundles;
}

/** The nearest ancestor bundle (longest-prefix match) containing absFilePath. */
export function homeBundleOf(absFilePath, bundles) {
  const fileDir = path.dirname(absFilePath);
  let best = null;
  for (const b of bundles) {
    if (fileDir === b || isPathInside(fileDir, b)) {
      if (!best || b.length > best.length) best = b;
    }
  }
  return best;
}

function listMarkdownFiles(root) {
  const results = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) results.push(full);
    }
  }
  walk(root);
  return results;
}

function isStrictAncestorDir(a, b) {
  return a !== b && isPathInside(b, a);
}

function matchDirPattern(pattern, dirPath) {
  const p = pattern.split('/');
  const d = dirPath.split('/');
  if (p.length !== d.length) return false;
  return p.every((seg, i) => seg === '*' || seg === d[i]);
}

function relDisplay(root, absPath) {
  return toPosix(path.relative(root, absPath));
}

function finding(layer, severity, root, absPath, msg) {
  return { layer, severity, path: relDisplay(root, absPath), msg };
}

function buildDoc(root, absPath, bundles) {
  const raw = fs.readFileSync(absPath, 'utf8');
  const { frontmatter, body } = parseFrontmatter(raw);
  const home = homeBundleOf(absPath, bundles);
  return {
    absPath,
    frontmatter,
    body: body ?? '',
    home,
    isIndex: path.basename(absPath) === 'index.md',
  };
}

function extractSection(body, heading) {
  const lines = body.split('\n');
  const startIdx = lines.findIndex((l) => l.trim() === heading);
  if (startIdx === -1) return null;
  const rest = lines.slice(startIdx + 1);
  const endOffset = rest.findIndex((l) => /^##\s/.test(l.trim()));
  const sectionLines = endOffset === -1 ? rest : rest.slice(0, endOffset);
  return sectionLines.join('\n').trim();
}

function extractLinks(body) {
  const re = /\[[^\]]*\]\(([^)]+)\)/g;
  const links = [];
  let m;
  while ((m = re.exec(body))) links.push(m[1]);
  return links;
}

// ---------------------------------------------------------------------------
// Git helpers (used only for the L2 immutability warning)
// ---------------------------------------------------------------------------

function isGitRepoWithCommits(root) {
  try {
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function fileHasMultipleCommits(root, absPath) {
  try {
    const relPath = path.relative(root, absPath);
    const out = execFileSync('git', ['log', '--follow', '--format=%H', '--', relPath], {
      cwd: root,
      stdio: 'pipe',
    })
      .toString()
      .trim();
    if (out === '') return false;
    return out.split('\n').length > 1;
  } catch {
    return false;
  }
}

/**
 * The commit hash that first added absPath, and the path it carried at that commit — which may
 * differ from absPath's current path if the doc's directory was renamed afterward. Returns
 * `{ commit: null, originalRelPath: null }` if it has no creating commit (uncommitted/new).
 *
 * Uses `--follow` so a doc whose directory was renamed in an earlier commit still resolves to its
 * true original add-commit rather than the rename commit, and `--name-status` to recover the path
 * as it existed at that commit — `frontmatterAtCommit` must read *that* path, not the current one,
 * or `git show` 404s (the current path didn't exist yet at a pre-rename commit).
 */
function creatingCommitOf(root, absPath) {
  try {
    const relPath = toPosix(path.relative(root, absPath));
    const out = execFileSync(
      'git',
      ['-c', 'core.quotePath=false', 'log', '--follow', '--diff-filter=A', '--name-status', '--format=%x01%H', '--', relPath],
      { cwd: root, stdio: 'pipe' },
    ).toString();
    const blocks = out.split('\x01').filter((b) => b.trim() !== '');
    if (blocks.length === 0) return { commit: null, originalRelPath: null };
    // Oldest add is the last block in `git log` order.
    const lines = blocks[blocks.length - 1].split('\n').filter((l) => l.trim() !== '');
    const commit = lines[0];
    const statusLine = lines.find((l) => /^A\t/.test(l));
    const originalRelPath = statusLine ? toPosix(statusLine.split('\t').slice(1).join('\t')) : relPath;
    return { commit, originalRelPath };
  } catch {
    return { commit: null, originalRelPath: null };
  }
}

/** Map of newPath -> oldPath for renames reported by `git diff <diffArgs> -M --name-status` from `root`. */
function renameMapFromDiff(root, diffArgs) {
  const map = new Map();
  try {
    const out = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', ...diffArgs, '-M', '--name-status'], {
      cwd: root,
      stdio: 'pipe',
    }).toString();
    for (const line of out.split('\n')) {
      if (!line) continue;
      const parts = line.split('\t');
      if (parts[0] && parts[0].startsWith('R') && parts.length >= 3) {
        map.set(toPosix(parts[2]), toPosix(parts[1]));
      }
    }
  } catch {
    // not a git repo, or no diff available — treat as no renames.
  }
  return map;
}

/**
 * `--follow` cannot see a rename that is only staged (or only in the working tree, unstaged).
 * Resolve relPath (posix, relative to root) through a staged rename first, then an unstaged one,
 * to the pre-rename relPath it was renamed from. Returns null if relPath is not a rename target.
 */
function resolveRenameOldPath(root, relPath) {
  const staged = renameMapFromDiff(root, ['--cached']);
  if (staged.has(relPath)) return staged.get(relPath);
  const unstaged = renameMapFromDiff(root, ['HEAD']);
  if (unstaged.has(relPath)) return unstaged.get(relPath);
  return null;
}

/** frontmatter of absPath as it existed at `commit`, or null if unreadable. */
function frontmatterAtCommit(root, absPath, commit) {
  try {
    const relPath = toPosix(path.relative(root, absPath));
    const raw = execFileSync('git', ['show', `${commit}:${relPath}`], { cwd: root, stdio: 'pipe' }).toString();
    return parseFrontmatter(raw).frontmatter;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// L0 — base OKF
// ---------------------------------------------------------------------------

export function checkL0(root, docs, inScope) {
  const findings = [];
  for (const doc of docs) {
    if (!inScope(doc)) continue;
    const base = path.basename(doc.absPath);
    if (base === 'log.md') {
      findings.push(finding(0, 'error', root, doc.absPath, 'log.md is banned — lifecycle lives in git history'));
      continue;
    }
    if (doc.isIndex) {
      if (doc.frontmatter && !('okf_version' in doc.frontmatter)) {
        findings.push(
          finding(0, 'error', root, doc.absPath, 'index.md has frontmatter but does not declare okf_version (only bundle roots may carry frontmatter)'),
        );
      }
      continue;
    }
    if (!doc.frontmatter || doc.frontmatter.type === undefined || String(doc.frontmatter.type).trim() === '') {
      findings.push(finding(0, 'error', root, doc.absPath, 'missing frontmatter or empty type'));
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// L1 — registry membership, dirs/filename conventions, bundle field
// ---------------------------------------------------------------------------

const DISCOVERY_SUBDIR_RE = /^discoveries\/[^/]+\/(questions|solutions|assumptions|experiments)$/;
const DATE_SLUG_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$/;
const NN_SLUG_RE = /^\d{2}-[a-z0-9]+(-[a-z0-9]+)*\.md$/;
const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*\.md$/;

export function checkL1(root, docs, registry, bundles, inScope) {
  const findings = [];
  const types = registry.types || {};

  for (const doc of docs) {
    if (doc.isIndex || path.basename(doc.absPath) === 'log.md') continue;
    if (!inScope(doc)) continue;
    if (!doc.frontmatter || !doc.frontmatter.type) continue; // L0 already flags this
    const type = doc.frontmatter.type;
    const typeDef = types[type];
    if (!typeDef) {
      findings.push(finding(1, 'error', root, doc.absPath, `unregistered type "${type}" — add it to .pdlc/schema/types.yaml first`));
      continue;
    }
    if (!doc.home) {
      findings.push(finding(1, 'error', root, doc.absPath, 'file is not inside any bundle (no ancestor index.md declares okf_version)'));
      continue;
    }

    const relToHome = toPosix(path.relative(doc.home, doc.absPath));
    const fileDir = path.posix.dirname(relToHome);
    const fileName = path.posix.basename(relToHome);
    const dirs = typeDef.dirs || [];
    const dirsOk = dirs.some((pattern) => {
      if (typeDef.entry_file) {
        return matchDirPattern(pattern, fileDir) && fileName === typeDef.entry_file;
      }
      return matchDirPattern(pattern, fileDir);
    });
    if (!dirsOk) {
      findings.push(
        finding(1, 'error', root, doc.absPath, `type ${type} is not allowed at "${relToHome}" (registry dirs: ${dirs.join(', ')})`),
      );
    }

    if (DISCOVERY_SUBDIR_RE.test(fileDir)) {
      if (!NN_SLUG_RE.test(fileName)) {
        findings.push(finding(1, 'error', root, doc.absPath, `expected NN-slug.md naming inside a discovery subdirectory, got "${fileName}"`));
      }
    } else if (fileDir === 'research' || fileDir === 'interviews') {
      if (!DATE_SLUG_RE.test(fileName)) {
        findings.push(finding(1, 'error', root, doc.absPath, `expected YYYY-MM-DD-slug.md naming, got "${fileName}"`));
      }
    } else if (fileDir !== '.') {
      if (!KEBAB_RE.test(fileName)) {
        findings.push(finding(1, 'error', root, doc.absPath, `expected kebab-case filename, got "${fileName}"`));
      }
    }

    const kind = doc.home === root ? 'stream' : 'product';
    if (typeDef.bundle && typeDef.bundle !== 'any' && typeDef.bundle !== kind) {
      findings.push(finding(1, 'error', root, doc.absPath, `type ${type} is bundle: ${typeDef.bundle} but this doc lives in a ${kind} bundle`));
    }
  }

  // "stream" forbidden as a product directory name
  const productsDir = path.join(root, 'products');
  if (fs.existsSync(productsDir)) {
    for (const entry of fs.readdirSync(productsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name === 'stream') {
        findings.push(finding(1, 'error', root, path.join(productsDir, 'stream'), '"stream" is a reserved word and may not be used as a product directory name'));
      }
    }
  }

  // root bundle never contains specs/ or backlog/
  for (const reservedRootDir of ['specs', 'backlog']) {
    const p = path.join(root, reservedRootDir);
    if (fs.existsSync(p)) {
      findings.push(finding(1, 'error', root, p, `the root (stream) bundle may never contain "${reservedRootDir}/" — GPMs do not own backlogs`));
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// L2 — required fields, closed enums, conditionals, immutability
// ---------------------------------------------------------------------------

// Structural (non-enum) keys that can appear on a type definition. Everything
// else whose value is an array of strings is treated as a closed enum set —
// this is derived from the registry rather than hand-maintained so a new
// registry-declared enum (e.g. Discovery.outcome, Evidence.strength) is
// enforced automatically without a checker change.
const TYPE_DEF_STRUCTURAL_KEYS = new Set(['dirs', 'bundle', 'entry_file', 'required', 'links', 'cross_bundle', 'indexed', 'immutable']);

function enumFieldsOf(typeDef) {
  return Object.keys(typeDef).filter((key) => {
    if (TYPE_DEF_STRUCTURAL_KEYS.has(key)) return false;
    const value = typeDef[key];
    return Array.isArray(value) && value.every((v) => typeof v === 'string');
  });
}

function isEmptyValue(v) {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

export function checkL2(root, docs, registry, bundles, inScope) {
  const findings = [];
  const types = registry.types || {};
  const byType = new Map();
  for (const doc of docs) {
    if (!doc.frontmatter || !doc.frontmatter.type) continue;
    const list = byType.get(doc.frontmatter.type) || [];
    list.push(doc);
    byType.set(doc.frontmatter.type, list);
  }

  const gitOk = isGitRepoWithCommits(root);

  for (const doc of docs) {
    if (doc.isIndex || path.basename(doc.absPath) === 'log.md') continue;
    if (!inScope(doc)) continue;
    if (!doc.frontmatter || !doc.frontmatter.type) continue;
    const type = doc.frontmatter.type;
    const typeDef = types[type];
    if (!typeDef) continue; // L1 already flags unregistered types
    const fm = doc.frontmatter;

    for (const field of typeDef.required || []) {
      if (!(field in fm)) {
        findings.push(finding(2, 'error', root, doc.absPath, `missing required field "${field}"`));
      }
    }
    if (!('title' in fm) || String(fm.title || '').trim() === '') {
      findings.push(finding(2, 'error', root, doc.absPath, 'missing required field "title"'));
    }
    if (!('description' in fm) || String(fm.description || '').trim() === '') {
      findings.push(finding(2, 'error', root, doc.absPath, 'missing required field "description"'));
    }

    for (const enumField of enumFieldsOf(typeDef)) {
      if (typeDef[enumField] && fm[enumField] !== undefined && fm[enumField] !== '') {
        if (!typeDef[enumField].includes(fm[enumField])) {
          findings.push(
            finding(2, 'error', root, doc.absPath, `"${enumField}: ${fm[enumField]}" is not in the closed set [${typeDef[enumField].join(', ')}]`),
          );
        }
      }
    }

    // --- conditionals ---
    if (type === 'Experiment' && fm.status === 'concluded') {
      if (isEmptyValue(fm.result)) findings.push(finding(2, 'error', root, doc.absPath, 'concluded Experiment requires "result"'));
      if (isEmptyValue(fm.run_at)) findings.push(finding(2, 'error', root, doc.absPath, 'concluded Experiment requires "run_at"'));
    }

    if (type === 'Discovery') {
      if (fm.status === 'resolved') {
        if (isEmptyValue(fm.outcome)) {
          findings.push(finding(2, 'error', root, doc.absPath, 'resolved Discovery requires "outcome"'));
        } else {
          if (fm.outcome === 'promoted' && isEmptyValue(fm.resolved_into)) {
            findings.push(finding(2, 'error', root, doc.absPath, 'outcome: promoted requires a non-empty "resolved_into"'));
          }
          if (fm.outcome === 'pivoted' && isEmptyValue(fm.superseded_by)) {
            findings.push(finding(2, 'error', root, doc.absPath, 'outcome: pivoted requires "superseded_by"'));
          }
        }
        const discoveryDir = path.dirname(doc.absPath);
        const questionsDir = path.join(discoveryDir, 'questions');
        if (fs.existsSync(questionsDir)) {
          const openQuestions = fs
            .readdirSync(questionsDir)
            .filter((f) => f.endsWith('.md'))
            .filter((f) => {
              const { frontmatter } = parseFrontmatter(fs.readFileSync(path.join(questionsDir, f), 'utf8'));
              return frontmatter && frontmatter.status === 'open';
            });
          if (openQuestions.length > 0) {
            findings.push(finding(2, 'error', root, doc.absPath, `resolved Discovery has ${openQuestions.length} open question(s): ${openQuestions.join(', ')}`));
          }
        }
        const notYetSpecified = extractSection(doc.body, '## Not yet specified');
        if (notYetSpecified && notYetSpecified.trim() !== '') {
          findings.push(finding(2, 'error', root, doc.absPath, 'resolved Discovery must have an empty "## Not yet specified" section'));
        }
      }
      if (fm.status === 'charting' && !isEmptyValue(fm.resolved_into)) {
        findings.push(finding(2, 'error', root, doc.absPath, 'a charting Discovery must have an empty "resolved_into"'));
      }

      // --- opportunity-link immutability: the opportunity: link is a
      // discovery's identity — pivot instead of re-pointing (error, not
      // warning — this must gate kb_commit, unlike the generic `immutable`
      // whole-doc warning below). Uncommitted new discoveries have no
      // creating commit and are skipped by construction.
      if (gitOk) {
        const relPath = toPosix(path.relative(root, doc.absPath));
        // `--follow` alone cannot see a rename that is only staged (or only
        // in the working tree, unstaged) — resolve it ourselves first so
        // `creatingCommitOf` still walks from the doc's true current-or-
        // staged identity.
        const oldRelPath = resolveRenameOldPath(root, relPath);
        const lookupAbsPath = oldRelPath ? path.join(root, oldRelPath) : doc.absPath;
        const { commit: creatingCommit, originalRelPath } = creatingCommitOf(root, lookupAbsPath);
        if (creatingCommit) {
          const originalAbsPath = originalRelPath ? path.join(root, originalRelPath) : lookupAbsPath;
          const originalFm = frontmatterAtCommit(root, originalAbsPath, creatingCommit);
          if (originalFm && !isEmptyValue(originalFm.opportunity) && originalFm.opportunity !== fm.opportunity) {
            findings.push(
              finding(
                2,
                'error',
                root,
                doc.absPath,
                `"opportunity" was re-pointed from "${originalFm.opportunity}" to "${fm.opportunity}" — the opportunity link is a discovery's identity — pivot instead of re-pointing`,
              ),
            );
          }
        }
      }
    }

    if (type === 'BacklogItem' && fm.status === 'pushed') {
      if (isEmptyValue(fm.tracker_url)) {
        findings.push(finding(2, 'error', root, doc.absPath, 'pushed BacklogItem requires "tracker_url"'));
      }
    }

    if (type === 'Solution' && fm.status === 'promoted') {
      const specs = byType.get('Spec') || [];
      const linkedBy = specs.some((spec) => {
        if (!spec.frontmatter || isEmptyValue(spec.frontmatter.solution)) return false;
        const resolved = path.resolve(path.dirname(spec.absPath), spec.frontmatter.solution);
        return resolved === doc.absPath;
      });
      if (!linkedBy) {
        findings.push(finding(2, 'error', root, doc.absPath, 'promoted Solution requires some Spec to link it via "solution"'));
      }
    }

    // --- blocked_by NN siblings resolve ---
    if (!isEmptyValue(fm.blocked_by)) {
      const dir = path.dirname(doc.absPath);
      const siblings = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
      for (const nn of fm.blocked_by) {
        const nnStr = String(nn);
        const matches = siblings.filter((f) => f.startsWith(`${nnStr}-`));
        if (matches.length === 0) {
          findings.push(finding(2, 'error', root, doc.absPath, `blocked_by "${nnStr}" does not resolve to a sibling question`));
        }
      }
    }

    // --- immutability (warning only, silently skipped without git history) ---
    if (typeDef.immutable && gitOk) {
      if (fileHasMultipleCommits(root, doc.absPath)) {
        findings.push(finding(2, 'warning', root, doc.absPath, `${type} is immutable but has been modified since its creating commit`));
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// L3 — index, link, and containment integrity
// ---------------------------------------------------------------------------

function docIndexDir(doc, typeDef) {
  if (typeDef.entry_file) return path.dirname(path.dirname(doc.absPath));
  return path.dirname(doc.absPath);
}

function indexResolvesTo(indexAbsPath, targetAbsPath) {
  if (!fs.existsSync(indexAbsPath)) return { exists: false, count: 0 };
  const raw = fs.readFileSync(indexAbsPath, 'utf8');
  const { body } = parseFrontmatter(raw);
  const links = extractLinks(body ?? raw);
  const indexDir = path.dirname(indexAbsPath);
  let count = 0;
  for (const link of links) {
    const resolved = path.resolve(indexDir, link);
    if (resolved === targetAbsPath) count++;
  }
  return { exists: true, count };
}

function resolveLinkTarget(doc, value) {
  if (isEmptyValue(value)) return null;
  return path.resolve(path.dirname(doc.absPath), String(value));
}

export function checkL3(root, docs, registry, bundles, scope, inScope) {
  const findings = [];
  const types = registry.types || {};
  const byAbsPath = new Map(docs.map((d) => [d.absPath, d]));
  const scopeAbs = scope ? path.resolve(root, scope) : null;

  // --- index integrity: every doc in an indexed dir has exactly one resolving bullet ---
  for (const doc of docs) {
    if (doc.isIndex || path.basename(doc.absPath) === 'log.md') continue;
    if (!inScope(doc)) continue;
    if (!doc.frontmatter || !doc.frontmatter.type) continue;
    const typeDef = types[doc.frontmatter.type];
    if (!typeDef) continue;
    if (typeDef.indexed === false) continue;

    const indexDir = docIndexDir(doc, typeDef);
    const indexPath = path.join(indexDir, 'index.md');
    const { exists, count } = indexResolvesTo(indexPath, doc.absPath);
    if (!exists) {
      findings.push(finding(3, 'error', root, doc.absPath, `no index.md found at "${relDisplay(root, indexPath)}" for this indexed doc`));
    } else if (count === 0) {
      findings.push(finding(3, 'error', root, doc.absPath, `not listed in "${relDisplay(root, indexPath)}"`));
    } else if (count > 1) {
      findings.push(finding(3, 'error', root, doc.absPath, `listed ${count} times in "${relDisplay(root, indexPath)}" (expected exactly one)`));
    }
  }

  // --- dangling index bullets ---
  for (const doc of docs) {
    if (!doc.isIndex) continue;
    if (!inScope(doc)) continue;
    const raw = fs.readFileSync(doc.absPath, 'utf8');
    const { body } = parseFrontmatter(raw);
    const links = extractLinks(body ?? raw);
    const indexDir = path.dirname(doc.absPath);
    for (const link of links) {
      const resolved = path.resolve(indexDir, link);
      if (!fs.existsSync(resolved)) {
        findings.push(finding(3, 'error', root, doc.absPath, `index bullet links to "${link}" which does not exist`));
      }
    }
  }

  // --- link resolution + home-bundle containment + cross_bundle rules ---
  for (const doc of docs) {
    if (doc.isIndex || path.basename(doc.absPath) === 'log.md') continue;
    if (!inScope(doc)) continue;
    if (!doc.frontmatter || !doc.frontmatter.type) continue;
    const type = doc.frontmatter.type;
    const typeDef = types[type];
    if (!typeDef || !doc.home) continue;
    const linkFields = typeDef.links || {};
    const crossBundleFields = new Set(typeDef.cross_bundle || []);

    for (const [field, allowedTypes] of Object.entries(linkFields)) {
      const rawValue = doc.frontmatter[field];
      if (isEmptyValue(rawValue)) continue;
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      for (const value of values) {
        if (isEmptyValue(value)) continue;
        const targetAbs = resolveLinkTarget(doc, value);
        if (!targetAbs) continue;
        const isCrossBundle = crossBundleFields.has(field);
        const targetBundle = homeBundleOf(targetAbs, bundles);
        const targetDoc = byAbsPath.get(targetAbs);

        if (targetBundle === doc.home) {
          // same bundle: must resolve and match declared type
          if (!targetDoc) {
            findings.push(finding(3, 'error', root, doc.absPath, `"${field}" link does not resolve: ${value}`));
          } else if (!allowedTypes.includes(targetDoc.frontmatter?.type)) {
            findings.push(
              finding(3, 'error', root, doc.absPath, `"${field}" must link a doc of type [${allowedTypes.join(', ')}], got ${targetDoc.frontmatter?.type}`),
            );
          }
          continue;
        }

        const isStrictAncestor = targetBundle && doc.home && isStrictAncestorDir(targetBundle, doc.home);
        const isStrictDescendant = targetBundle && doc.home && isStrictAncestorDir(doc.home, targetBundle);

        if (isStrictDescendant && doc.home === root) {
          // Root-bundle docs may legally link downward into product bundles.
          if (!targetDoc) {
            findings.push(finding(3, 'error', root, doc.absPath, `"${field}" downward link does not resolve: ${value}`));
          } else if (!allowedTypes.includes(targetDoc.frontmatter?.type)) {
            findings.push(
              finding(3, 'error', root, doc.absPath, `"${field}" must link a doc of type [${allowedTypes.join(', ')}], got ${targetDoc.frontmatter?.type}`),
            );
          }
          continue;
        }

        if (!isCrossBundle || !isStrictAncestor) {
          // Non-whitelisted escape, or a lateral/wrong-direction escape via a
          // cross_bundle field — always a hard failure, at every scope.
          findings.push(finding(3, 'error', root, doc.absPath, `"${field}" illegally escapes its home bundle: ${value}`));
          continue;
        }

        // cross_bundle field targeting a strict-ancestor bundle.
        if (scopeAbs && !isPathInside(targetBundle, scopeAbs) && targetBundle !== scopeAbs) {
          findings.push(
            finding(3, 'warning', root, doc.absPath, `"${field}" cross_bundle link escapes the mount (not verified in scoped run): ${value}`),
          );
          continue;
        }

        // Root-scope (or in-mount) run: must fully resolve to the declared type.
        if (!targetDoc) {
          findings.push(finding(3, 'error', root, doc.absPath, `"${field}" cross_bundle link does not resolve: ${value}`));
        } else if (!allowedTypes.includes(targetDoc.frontmatter?.type)) {
          findings.push(
            finding(3, 'error', root, doc.absPath, `"${field}" must link a doc of type [${allowedTypes.join(', ')}] in a strict-ancestor bundle, got ${targetDoc.frontmatter?.type}`),
          );
        }
      }
    }
  }

  // --- bundle-root pdlc_schema == schema_version ---
  for (const b of bundles) {
    if (scopeAbs && b !== scopeAbs && b !== root) continue;
    const indexPath = path.join(b, 'index.md');
    const { frontmatter } = parseFrontmatter(fs.readFileSync(indexPath, 'utf8'));
    if (frontmatter && frontmatter.pdlc_schema !== registry.schema_version) {
      findings.push(
        finding(3, 'error', root, indexPath, `pdlc_schema (${frontmatter.pdlc_schema}) does not match registry schema_version (${registry.schema_version})`),
      );
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export function loadRegistry(root) {
  const registryPath = path.join(root, '.pdlc', 'schema', 'types.yaml');
  return parseYamlSubset(fs.readFileSync(registryPath, 'utf8'));
}

/** Run all four layers over `root`, optionally confined to `scope` (a mount-relative path). */
export function runCheck(root, scope) {
  const registry = loadRegistry(root);
  const bundles = discoverBundles(root);
  const files = listMarkdownFiles(root);
  const docs = files.map((f) => buildDoc(root, f, bundles));
  const scopeAbs = scope ? path.resolve(root, scope) : null;
  const inScope = (doc) => !scopeAbs || doc.absPath === scopeAbs || isPathInside(doc.absPath, scopeAbs);

  return [
    ...checkL0(root, docs, inScope),
    ...checkL1(root, docs, registry, bundles, inScope),
    ...checkL2(root, docs, registry, bundles, inScope),
    ...checkL3(root, docs, registry, bundles, scope, inScope),
  ];
}

// ---------------------------------------------------------------------------
// Frontier / phase derivation — the derive-don't-store engine (issue 05 §2, §4)
//
// Every function below is either pure (frontier, phase) or a thin git query
// (refreshTrigger); `deriveDiscoveryState` composes them plus the fs helpers
// already defined above. Docs passed into the pure functions use the same
// `{ path, frontmatter, body }` shape as `finding()`'s root-relative `path` —
// deliberately not `absPath`, so `deriveFrontier`/`derivePhase` never touch
// fs and stay trivially testable against literal fixtures.
// ---------------------------------------------------------------------------

/** doc(absPath-shaped from buildDoc) -> { path, frontmatter, body } (root-relative, posix). */
function toPathDoc(root, doc) {
  return { path: relDisplay(root, doc.absPath), frontmatter: doc.frontmatter, body: doc.body };
}

function readChildDocs(root, discoveryAbsDir, subdir, bundles) {
  const dirAbs = path.join(discoveryAbsDir, subdir);
  if (!fs.existsSync(dirAbs)) return [];
  return listMarkdownFiles(dirAbs).map((f) => toPathDoc(root, buildDoc(root, f, bundles)));
}

/** Resolve a frontmatter-style relative link (e.g. "../solutions/01-x.md") against a root-relative doc path, purely in string space. */
function resolvePathLink(fromPath, value) {
  const dir = path.posix.dirname(fromPath);
  return path.posix.normalize(path.posix.join(dir, String(value)));
}

/**
 * Pure frontier derivation over parsed question docs.
 * questionDocs: [{ path, frontmatter }] — one entry per file in a discovery's questions/ dir.
 * Returns open, unblocked questions as [{ nn, path, title, question_type }], sorted by NN.
 *
 * Mirrors checkL2's blocked_by handling: String(nn) then sibling filename
 * startsWith(`${nn}-`) — YAML `[01]` parses to a string, `[1]` to a number.
 * A blocker resolves when the sibling's status is "resolved" OR "dropped"
 * (dropping a blocker unblocks — issue 05 §2).
 */
export function deriveFrontier(questionDocs) {
  function blockersResolved(blockedBy) {
    if (blockedBy === undefined || blockedBy === null || blockedBy === '') return true;
    const list = Array.isArray(blockedBy) ? blockedBy : [blockedBy];
    if (list.length === 0) return true;
    return list.every((nn) => {
      const nnStr = String(nn);
      const sibling = questionDocs.find((d) => path.posix.basename(d.path).startsWith(`${nnStr}-`));
      if (!sibling) return false;
      const status = sibling.frontmatter?.status;
      return status === 'resolved' || status === 'dropped';
    });
  }

  const items = questionDocs
    .filter((d) => d.frontmatter?.status === 'open' && blockersResolved(d.frontmatter?.blocked_by))
    .map((d) => {
      const base = path.posix.basename(d.path);
      const m = base.match(/^(\d+)-/);
      return {
        nn: m ? m[1] : base,
        path: d.path,
        title: d.frontmatter?.title,
        question_type: d.frontmatter?.question_type,
      };
    });

  items.sort((a, b) => parseInt(a.nn, 10) - parseInt(b.nn, 10));
  return items;
}

const FRAME_QUESTION_RE = /^\d+-frame-/;
const REFRESH_QUESTION_RE = /^\d+-refresh-opportunity-space/;
const ASSUMPTION_CATEGORIES = ['desirability', 'usability', 'feasibility', 'viability', 'ethical'];
const ACTIVE_SOLUTION_STATUSES = new Set(['candidate', 'testing', 'promoted']);
const DECOMPOSABLE_SOLUTION_STATUSES = new Set(['candidate', 'testing']);

/**
 * A Coverage-section line waives a category only when the category token
 * appears at the start of a line (optionally after a Markdown list bullet),
 * immediately followed by a colon — e.g. "ethical: accepted residual, no PII
 * involved." or "- ethical: accepted residual". A category name appearing
 * anywhere else in prose (mid-sentence, without a colon, or not at line
 * start) does not count as a waiver. Matching is case-insensitive on the
 * category token only; the section text itself is not lowercased.
 *
 * @param {string} sectionText raw (not lowercased) "## Coverage" section body
 * @param {string} category the assumption category to test for a waiver
 */
function coverageWaivesCategory(sectionText, category) {
  const escaped = category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const waiverLineRe = new RegExp(`^\\s*(?:[-*+]\\s+)?${escaped}\\s*:`, 'i');
  return sectionText.split('\n').some((line) => waiverLineRe.test(line));
}

/**
 * Pure phase derivation over a discovery's children (issue 05 §4). First
 * match wins, top to bottom. Derived only for status charting|active|parked;
 * resolved|abandoned discoveries have no phase.
 *
 * @param {{ path: string, frontmatter: object, body: string }} discoveryDoc
 * @param {{ opportunityDoc: object|null, questions: object[], solutions: object[], assumptions: object[], refreshFired: boolean }} ctx
 */
export function derivePhase(discoveryDoc, { opportunityDoc, questions, solutions, assumptions, refreshFired }) {
  const status = discoveryDoc.frontmatter?.status;
  if (status !== 'charting' && status !== 'active' && status !== 'parked') return null;

  // 1. framing
  const openFrameQuestion = questions.some(
    (q) => q.frontmatter?.status === 'open' && FRAME_QUESTION_RE.test(path.posix.basename(q.path)),
  );
  const resolvedFrameQuestion = questions.some(
    (q) => q.frontmatter?.status === 'resolved' && FRAME_QUESTION_RE.test(path.posix.basename(q.path)),
  );
  const opportunityEvidenceEmpty = isEmptyValue(opportunityDoc?.frontmatter?.evidence);
  if (openFrameQuestion || (opportunityEvidenceEmpty && !resolvedFrameQuestion)) {
    return 'framing';
  }

  // 2. mapping
  const openRefreshQuestion = questions.some(
    (q) => q.frontmatter?.status === 'open' && REFRESH_QUESTION_RE.test(path.posix.basename(q.path)),
  );
  if (openRefreshQuestion && refreshFired) {
    return 'mapping';
  }

  // 3. solutioning
  const activeSolutionCount = solutions.filter((s) => ACTIVE_SOLUTION_STATUSES.has(s.frontmatter?.status)).length;
  if (activeSolutionCount < 3) {
    return 'solutioning';
  }

  // 4. decomposing
  const decomposableSolutions = solutions.filter((s) => DECOMPOSABLE_SOLUTION_STATUSES.has(s.frontmatter?.status));
  const hasDecomposingGap = decomposableSolutions.some((sol) => {
    const coverage = extractSection(sol.body ?? '', '## Coverage') || '';
    return ASSUMPTION_CATEGORIES.some((category) => {
      if (coverageWaivesCategory(coverage, category)) return false; // waived
      const covered = assumptions.some((a) => {
        if (a.frontmatter?.category !== category) return false;
        if (isEmptyValue(a.frontmatter?.solution)) return false;
        return resolvePathLink(a.path, a.frontmatter.solution) === sol.path;
      });
      return !covered;
    });
  });
  if (hasDecomposingGap) {
    return 'decomposing';
  }

  // 5. testing
  const hasTestingGap = assumptions.some(
    (a) =>
      a.frontmatter?.importance === 'high' &&
      (a.frontmatter?.evidence_strength === 'none' || a.frontmatter?.evidence_strength === 'weak') &&
      (a.frontmatter?.status === 'untested' || a.frontmatter?.status === 'testing'),
  );
  if (hasTestingGap) {
    return 'testing';
  }

  // 6. deciding
  return 'deciding';
}

/**
 * The Torres refresh trigger, derived from git history alone (issue 05 §4):
 * count commits since discovery.md's last commit that touched the home
 * bundle's interviews/ or evidence/ dirs. >=3 => fired. No repo, no HEAD, or
 * discovery.md never committed => { fired: false, count: 0 } (zero-state,
 * timestamp-safe form of the issue's --since one-liner).
 */
export function refreshTrigger(root, discoveryRelDir) {
  if (!isGitRepoWithCommits(root)) return { fired: false, count: 0 };

  const discoveryAbsDir = path.resolve(root, discoveryRelDir);
  const discoveryMdRel = toPosix(path.relative(root, path.join(discoveryAbsDir, 'discovery.md')));

  let lastCommit;
  try {
    lastCommit = execFileSync('git', ['log', '-1', '--format=%H', '--', discoveryMdRel], { cwd: root, stdio: 'pipe' })
      .toString()
      .trim();
  } catch {
    return { fired: false, count: 0 };
  }
  if (!lastCommit) return { fired: false, count: 0 };

  const bundles = discoverBundles(root);
  const bundle = homeBundleOf(path.join(discoveryAbsDir, 'discovery.md'), bundles) || root;
  const interviewsRel = toPosix(path.relative(root, path.join(bundle, 'interviews')));
  const evidenceRel = toPosix(path.relative(root, path.join(bundle, 'evidence')));

  let count = 0;
  try {
    const out = execFileSync(
      'git',
      ['rev-list', '--count', `${lastCommit}..HEAD`, '--', interviewsRel, evidenceRel],
      { cwd: root, stdio: 'pipe' },
    )
      .toString()
      .trim();
    count = parseInt(out, 10) || 0;
  } catch {
    return { fired: false, count: 0 };
  }

  return { fired: count >= 3, count, since_commit: lastCommit };
}

function resolveDiscoveryDir(root, discoveryRelDir) {
  let abs = path.resolve(root, discoveryRelDir);
  if (path.basename(abs) === 'discovery.md') abs = path.dirname(abs);
  return abs;
}

/**
 * Composes deriveFrontier + derivePhase + refreshTrigger for one discovery.
 * Used by the CLI. `scope` is accepted for signature symmetry with the rest
 * of the checker's scope handling; a single discovery's own subtree already
 * fully determines its state, so it is not currently consulted here — repo-
 * wide listing (no positional) is where scope narrows which discoveries run.
 */
export function deriveDiscoveryState(root, discoveryRelDir, scope) {
  void scope;
  const bundles = discoverBundles(root);
  const discoveryAbsDir = resolveDiscoveryDir(root, discoveryRelDir);
  const discoveryAbsPath = path.join(discoveryAbsDir, 'discovery.md');
  if (!fs.existsSync(discoveryAbsPath)) {
    throw new Error(`no discovery.md found at "${relDisplay(root, discoveryAbsDir)}"`);
  }

  const discoveryDoc = toPathDoc(root, buildDoc(root, discoveryAbsPath, bundles));

  let opportunityDoc = null;
  const oppValue = discoveryDoc.frontmatter?.opportunity;
  if (!isEmptyValue(oppValue)) {
    const oppAbs = path.resolve(discoveryAbsDir, String(oppValue));
    if (fs.existsSync(oppAbs)) opportunityDoc = toPathDoc(root, buildDoc(root, oppAbs, bundles));
  }

  const questions = readChildDocs(root, discoveryAbsDir, 'questions', bundles);
  const solutions = readChildDocs(root, discoveryAbsDir, 'solutions', bundles);
  const assumptions = readChildDocs(root, discoveryAbsDir, 'assumptions', bundles);

  const refresh = refreshTrigger(root, relDisplay(root, discoveryAbsDir));
  const frontier = deriveFrontier(questions);
  const status = discoveryDoc.frontmatter?.status;
  const frontierExhausted = frontier.length === 0 && (status === 'charting' || status === 'active');
  const phase = derivePhase(discoveryDoc, { opportunityDoc, questions, solutions, assumptions, refreshFired: refresh.fired });

  return {
    path: discoveryDoc.path,
    status,
    phase,
    frontier,
    frontier_exhausted: frontierExhausted,
    refresh,
  };
}

/** Every dir (repo-wide, any depth) containing a discovery.md, optionally confined to scope. */
function findDiscoveryDirs(root, scope) {
  const scopeAbs = scope ? path.resolve(root, scope) : null;
  const dirs = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || EXCLUDED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const discoveryMd = path.join(full, 'discovery.md');
      if (fs.existsSync(discoveryMd)) {
        const { frontmatter } = parseFrontmatter(fs.readFileSync(discoveryMd, 'utf8'));
        if (frontmatter && frontmatter.type === 'Discovery') {
          if (!scopeAbs || full === scopeAbs || isPathInside(full, scopeAbs)) dirs.push(full);
        }
      }
      walk(full);
    }
  }
  walk(root);
  return dirs;
}

function parseFrontierArgs(args) {
  const opts = { json: false, scope: undefined, discoveryDir: undefined };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') {
      opts.json = true;
    } else if (args[i] === '--scope') {
      opts.scope = args[i + 1];
      i++;
    } else if (opts.discoveryDir === undefined) {
      opts.discoveryDir = args[i];
    }
  }
  return opts;
}

function runFrontierCli(args) {
  const opts = parseFrontierArgs(args);
  const root = process.cwd();

  if (!opts.json) {
    if (!opts.discoveryDir) {
      console.error('okf-check frontier: a discovery-dir positional is required in plain mode (use --json for repo-wide output)');
      process.exit(1);
    }
    let state;
    try {
      state = deriveDiscoveryState(root, opts.discoveryDir, opts.scope);
    } catch (err) {
      console.error(`okf-check frontier: ${err.message}`);
      process.exit(1);
      return;
    }
    for (const q of state.frontier) {
      console.log(`${q.nn} ${q.title} [${q.question_type}]`);
    }
    process.exit(0);
    return;
  }

  let output;
  try {
    if (opts.discoveryDir) {
      output = deriveDiscoveryState(root, opts.discoveryDir, opts.scope);
    } else {
      output = findDiscoveryDirs(root, opts.scope).map((d) => deriveDiscoveryState(root, relDisplay(root, d), opts.scope));
    }
  } catch (err) {
    console.error(`okf-check frontier: ${err.message}`);
    process.exit(1);
    return;
  }
  console.log(JSON.stringify(output));
  process.exit(0);
}

function main() {
  const argv = process.argv.slice(2);

  if (argv[0] === 'frontier') {
    runFrontierCli(argv.slice(1));
    return;
  }

  let scope;
  const idx = argv.indexOf('--scope');
  if (idx !== -1) scope = argv[idx + 1];
  const root = process.cwd();

  const findings = runCheck(root, scope);
  for (const f of findings) {
    console.log(`okf-check: L${f.layer} ${f.severity} ${f.path} — ${f.msg}`);
  }
  const hasError = findings.some((f) => f.severity === 'error');
  process.exit(hasError ? 1 : 0);
}

// The bare `import.meta.url === file://${argv[1]}` check (this file's
// original self-invocation guard) misfires once this module is bundled
// alongside another entry point: bundlers that inline modules into a single
// output chunk (e.g. esbuild, which `mastra build`/@mastra/deployer uses for
// the web entry) rewrite every inlined module's `import.meta.url` to the
// OUTPUT chunk's own URL — so when the web server is booted directly via
// `node index.mjs` (ticket 17's actual boot path: the CI-prebuilt server),
// `import.meta.url` and `argv[1]` both resolve to `index.mjs`, satisfying the
// bare check even though this module is only ever reached here as a library
// import (`mount.ts`'s `resolveMounts` fallback), never as the real entry.
// The `main()` call that followed then ran `okf-check`'s CLI against
// `process.cwd()` and crashed server boot on a missing `.pdlc/schema/types.yaml`.
// Requiring the URL to literally end in this file's own name closes that gap:
// it stays true for genuine standalone invocation (`node .../okf-check.mjs`,
// exercised by `test/okf-check.test.ts`'s `execFileSync` calls and by
// `mastracode/pdlc`'s own tsup build, which marks this module `external` so
// it is never inlined there either) and false once inlined into another
// bundle's differently-named output file.
const invokedDirectly =
  process.argv[1] && import.meta.url === `file://${process.argv[1]}` && import.meta.url.endsWith('/okf-check.mjs');
if (invokedDirectly) {
  main();
}
