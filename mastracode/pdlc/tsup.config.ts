import { readFileSync } from 'node:fs';

import { defineConfig } from 'tsup';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

/**
 * The harness assets (skills, commands, instructions.md) and the repo-template
 * payload are NOT bundled: they live in `harness/` and `repo-template/` at the
 * package root, next to `dist/`, and ship via the package.json "files" list.
 * Runtime code resolves them relative to `import.meta.url` (see src/config.ts
 * and src/bootstrap/scaffold.ts), which works from both `src/` (dev via tsx)
 * and `dist/` (built cli) since both are siblings of `harness/`/`repo-template/`.
 *
 * `src/mount.ts` statically imports `../repo-template/pdlc/okf-check.mjs` for
 * its `discoverBundles`/`parseFrontmatter` exports. That file is also a
 * standalone CLI (it self-invokes when `import.meta.url === file://<argv[1]>`)
 * — bundling it into `dist/cli.js` would make that self-check spuriously true
 * whenever `dist/cli.js` itself is the entry point, running the checker's
 * `main()` against the wrong cwd. Marking it external keeps the import a real
 * runtime `import(dist/../repo-template/...)`, resolved the same way as the
 * harness assets above.
 */
export default defineConfig({
  entry: {
    cli: 'src/main.ts',
  },
  format: ['esm'],
  clean: true,
  dts: false,
  splitting: true,
  external: ['../repo-template/pdlc/okf-check.mjs'],
  treeshake: {
    preset: 'smallest',
  },
  define: {
    PDLC_STUDIO_VERSION: JSON.stringify(pkg.version),
  },
  sourcemap: true,
});
