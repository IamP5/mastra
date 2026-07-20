import { readFileSync } from 'node:fs';

declare const T0_CODE_VERSION: string | undefined;

export function getCurrentVersion(): string {
  if (typeof T0_CODE_VERSION !== 'undefined') {
    return T0_CODE_VERSION;
  }

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}
