import { readFileSync } from 'node:fs';

declare const PDLC_STUDIO_VERSION: string | undefined;

export function getCurrentVersion(): string {
  if (typeof PDLC_STUDIO_VERSION !== 'undefined') {
    return PDLC_STUDIO_VERSION;
  }

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

/**
 * Like `getCurrentVersion`, but returns `undefined` instead of throwing when
 * no package.json exists next to the executing module. That happens whenever
 * this file is bundled into another package's output (the web fold's `mastra
 * build` emits it into `.mastra/output/`) — a context where "this package's
 * version" has no on-disk anchor and callers must degrade explicitly.
 */
export function tryGetCurrentVersion(): string | undefined {
  try {
    return getCurrentVersion();
  } catch {
    return undefined;
  }
}
