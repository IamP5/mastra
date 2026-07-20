import { readFileSync } from 'node:fs';

import { defineConfig } from 'tsup';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

/**
 * The harness assets (skills, commands, instructions.md) are NOT bundled: they
 * live in `harness/` at the package root, next to `dist/`, and ship via the
 * package.json "files" list. Runtime code resolves them relative to
 * `import.meta.url` (see src/config.ts), which works from both `src/` (dev via
 * tsx) and `dist/` (built cli) since both are siblings of `harness/`.
 */
export default defineConfig({
  entry: {
    cli: 'src/main.ts',
  },
  format: ['esm'],
  clean: true,
  dts: false,
  splitting: true,
  treeshake: {
    preset: 'smallest',
  },
  define: {
    T0_CODE_VERSION: JSON.stringify(pkg.version),
  },
  sourcemap: true,
});
