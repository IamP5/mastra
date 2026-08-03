import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import type { Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Runs `resolvePdlcFold()` in a throwaway `tsx` subprocess and returns its
 * `runtimeConfig` (or `undefined`).
 *
 * This is NOT a plain `import('./pdlc-fold.js')`: pdlc-fold.ts transitively
 * pulls in the pdlc package's `okf-check.mjs` (a `#!/usr/bin/env node`
 * script), and Vite's OWN config loader bundles this config module's entire
 * static (and statically-analyzable dynamic) import graph into one file via
 * esbuild to eval it — that bundling step chokes on the mid-file shebang
 * once inlined. Running it out-of-process sidesteps Vite's config bundling
 * entirely; result is memoized per dev-server run since the fold is fixed
 * for the process lifetime (repo root, mounts, active mount don't change
 * without a restart). Any failure degrades to `undefined` — never breaks
 * `vite dev`.
 */
let pdlcRuntimeConfigCache: object | undefined | 'unresolved' = 'unresolved';
function resolvePdlcRuntimeConfigSync(env: NodeJS.ProcessEnv): object | undefined {
  if (pdlcRuntimeConfigCache !== 'unresolved') return pdlcRuntimeConfigCache;
  try {
    const tsxBin = resolve(here, '../../node_modules/.bin/tsx');
    const script = resolve(here, 'pdlc-fold-print.ts');
    const out = execFileSync(tsxBin, [script], {
      // Matches the cwd `t0HarnessDir`/`resolveHarnessDir` assume in
      // src/mastra/index.ts / pdlc-fold.ts: the package root (mastracode/web).
      cwd: resolve(here, '../..'),
      // `web:dev` wraps only the API server in `varlock run --`; this Vite
      // process runs bare, so .env-only vars (PDLC_STUDIO, PDLC_REPO_ROOT,
      // etc. — see .env.schema) never reach `process.env` on their own. Pass
      // the same merged `loadEnv(mode) + process.env` object the caller
      // already built for `authEnabled`, so the subprocess sees them too.
      env: { ...env, ...process.env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed: unknown = JSON.parse(out.trim() || 'null');
    pdlcRuntimeConfigCache = parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    // PDLC_STUDIO unset, tsx missing, or the fold threw (no repo found, etc.)
    // — dev parity is best-effort; never blocks `vite dev` startup.
    pdlcRuntimeConfigCache = undefined;
  }
  return pdlcRuntimeConfigCache;
}

/**
 * Dev-only injection of `window.__MASTRACODE_CONFIG__` into index.html, from
 * the same WORKOS env vars the server reads (`isWebAuthEnabled()` in auth.ts),
 * merged with the pdlc-studio fold's runtime config (see pdlc-fold.ts) when
 * `PDLC_STUDIO` is set — dev parity with the prod SPA static middleware.
 * `web:dev` only passes the package-root `.env` to the API server, so the
 * plugin loads that file itself via `loadEnv`. Production builds are untouched
 * (`apply: 'serve'`) — the statically hosted SPA has no flag and falls back to
 * probing `/auth/me` (see ui/runtime-config.ts).
 */
function runtimeConfigPlugin(mode: string): Plugin {
  return {
    name: 'mastracode-runtime-config',
    apply: 'serve',
    transformIndexHtml() {
      const env = { ...loadEnv(mode, resolve(here, '../..'), ''), ...process.env };
      const authEnabled = Boolean(env.WORKOS_API_KEY && env.WORKOS_CLIENT_ID);
      const pdlcRuntimeConfig = resolvePdlcRuntimeConfigSync(env);
      return [
        {
          tag: 'script',
          children: `window.__MASTRACODE_CONFIG__ = ${JSON.stringify({ authEnabled, ...pdlcRuntimeConfig })};`,
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

/**
 * Vite config for the MastraCode web UI.
 *
 * In dev, `pnpm web:dev` runs `mastra dev` (the API server from
 * `src/mastra/index.ts` on :4111) and Vite (:5173) side by side; API paths are
 * proxied to that server so the browser uses same-origin requests in dev.
 *
 * The production build outputs the static SPA to `src/mastra/public/ui`.
 * `mastra build` copies the `public/` dir next to the Mastra entry into
 * `.mastra/output/` automatically, so the build output is self-contained and
 * the API server serves the SPA same-origin at `/` (see src/web/spa-static.ts).
 * Hosting the SPA separately (static host / CDN, cross-origin via
 * MASTRACODE_ALLOWED_ORIGINS) remains possible.
 */
export default defineConfig(({ mode }) => ({
  root: resolve(here, 'ui'),
  plugins: [react(), tailwindcss(), runtimeConfigPlugin(mode)],
  resolve: {
    // Monorepo packages arrive via `link:` and would otherwise resolve their
    // own react copy from the monorepo store — force a single copy from here.
    dedupe: ['react', 'react-dom', '@tanstack/react-query'],
  },
  build: {
    outDir: resolve(here, '../mastra/public/ui'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4111',
        changeOrigin: true,
      },
      // Web surface routes (fs/config/github) live under `/web/*` on the API
      // server after the `/api/web` → `/web` path migration. Proxy them so the
      // dev UI (:5173) can reach them on :4111.
      '/web': {
        target: 'http://localhost:4111',
        changeOrigin: true,
      },
      // Optional WorkOS auth routes live on the API server too; proxy them so
      // the dev UI (:5173) can reach login/callback/logout/me on :4111.
      //
      // Match only the `/auth/<route>` paths — NOT a bare `/auth` prefix.
      // A plain `'/auth'` key prefix-matches Vite module requests like
      // `/auth.ts` (the client auth module) and wrongly proxies them to the
      // API server, which 401s / ECONNREFUSEs. The trailing-slash regex keeps
      // module imports on Vite while still forwarding real auth routes.
      '^/auth/': {
        target: 'http://localhost:4111',
        changeOrigin: true,
      },
    },
  },
}));
