import { readFileSync } from 'node:fs';

declare const PDLC_STUDIO_VERSION: string | undefined;

export function getCurrentVersion(): string {
  if (typeof PDLC_STUDIO_VERSION !== 'undefined') {
    return PDLC_STUDIO_VERSION;
  }

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}
