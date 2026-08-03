/**
 * `.pdlc/manifest.yaml` — generation and parsing (ticket 19, extracted from
 * `src/bootstrap/scaffold.ts:175-203`). The manifest is never templated: it
 * is always generated deterministically from the actual bytes on disk, so
 * `pdlc doctor` (ticket 19) can compare a dist-owned asset's on-disk sha256
 * against what was shipped and decide restore-vs-report.
 *
 * `parseYamlSubset` (okf-check.mjs) cannot parse the manifest's inline-map
 * asset lines (`- { path: X, sha256: Y }`) — it only handles one level of
 * flow nesting inside a block *value*, not a block-list-of-flow-maps at the
 * top level combined with scalar siblings the way this fixed shape needs.
 * `parseManifest` is a dedicated line parser for exactly the shape
 * `writeManifest` emits — not a general YAML parser.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CHECKER_VERSION, parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

export interface ManifestAsset {
  path: string;
  sha256: string;
}

export interface Manifest {
  manifestVersion: number;
  distVersion: string;
  checkerVersion: string;
  schemaVersion: string;
  assets: ManifestAsset[];
}

export function sha256File(absPath: string): string {
  return createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

/** Writes `<root>/.pdlc/manifest.yaml` from the actual on-disk bytes of every dist-owned asset. */
export function writeManifest(root: string): void {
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
    ...assets.map(a => `  - { path: ${a.assetPath}, sha256: ${a.sha256} }`),
    '',
  ];
  fs.writeFileSync(path.join(root, '.pdlc', 'manifest.yaml'), lines.join('\n'));
}

const ASSET_LINE_RE = /^-\s*\{\s*path:\s*([^,]+?)\s*,\s*sha256:\s*([0-9a-fA-F]+)\s*\}\s*$/;
const SCALAR_LINE_RE = /^([a-z_]+):\s*(.*)$/;

/** Parses the fixed generated shape `writeManifest` emits — a line-regex parser, never a general YAML parser (see file header). */
export function parseManifest(text: string): Manifest {
  const manifest: Manifest = { manifestVersion: 1, distVersion: '', checkerVersion: '', schemaVersion: '', assets: [] };
  let inAssets = false;

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;

    if (inAssets) {
      if (line.startsWith('-')) {
        const m = ASSET_LINE_RE.exec(line);
        if (m) manifest.assets.push({ path: m[1]!.trim(), sha256: m[2]!.trim() });
        continue;
      }
      inAssets = false;
    }

    if (line === 'assets:') {
      inAssets = true;
      continue;
    }

    const kv = SCALAR_LINE_RE.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    switch (key) {
      case 'manifest_version':
        manifest.manifestVersion = Number(value);
        break;
      case 'dist_version':
        manifest.distVersion = value!.trim();
        break;
      case 'checker_version':
        manifest.checkerVersion = value!.trim();
        break;
      case 'schema_version':
        manifest.schemaVersion = value!.trim();
        break;
      default:
        break;
    }
  }

  return manifest;
}

/** Reads and parses `<root>/.pdlc/manifest.yaml`. */
export function readManifest(root: string): Manifest {
  return parseManifest(fs.readFileSync(path.join(root, '.pdlc', 'manifest.yaml'), 'utf8'));
}
