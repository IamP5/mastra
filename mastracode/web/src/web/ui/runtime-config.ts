/**
 * Reader for the runtime config injected into index.html as
 * `window.__MASTRACODE_CONFIG__` (in dev by the runtimeConfigPlugin in
 * src/web/vite.config.ts; in prod by the SPA static middleware,
 * src/web/spa-static.ts, when the pdlc-studio fold is enabled).
 *
 * The flag is optional on purpose: when it is absent (static prod build,
 * tests) the app falls back to probing `/auth/me` and degrading gracefully,
 * exactly as it did before the flag existed.
 *
 * Parsing is deliberately lenient: unlike a strict whitelist reader, unknown
 * top-level keys are NOT stripped. `getStorageKey`/`getAppName`/
 * `isPdlcEnabled` below read straight off the object `getRuntimeConfig()`
 * returns, so widening this shape never silently drops a field a caller
 * reads directly.
 */

export interface PdlcRuntimeConfig {
  repoRoot: string;
  mounts: { path: string; kind: 'stream' | 'product' }[];
  activeMount: string;
  onboarded: boolean;
  appName: string;
}

export interface RuntimeConfig {
  /** Whether the server has WorkOS auth configured. Absent = unknown. */
  authEnabled?: boolean;
  /** localStorage key prefix for this distribution. Absent = stock 'mastracode'. */
  storagePrefix?: string;
  /**
   * Present only when the pdlc-studio fold is enabled — this IS the feature
   * flag every pdlc-only UI point gates on (tickets 12–16); there is no
   * separate feature-flag array.
   */
  pdlc?: PdlcRuntimeConfig;
}

declare global {
  interface Window {
    __MASTRACODE_CONFIG__?: RuntimeConfig;
  }
}

export function getRuntimeConfig(): RuntimeConfig {
  if (typeof window === 'undefined') return {};
  const config = window.__MASTRACODE_CONFIG__;
  if (!config || typeof config !== 'object') return {};
  return config;
}

/** The distribution's display name — pdlc-studio when the fold is on, otherwise stock. */
export function getAppName(): string {
  return getRuntimeConfig().pdlc?.appName ?? 'Mastra Code';
}

/** Whether the pdlc-studio fold is enabled — presence of the `pdlc` block IS the feature flag. */
export function isPdlcEnabled(): boolean {
  return getRuntimeConfig().pdlc !== undefined;
}

/**
 * Distribution-scoped localStorage key: `${storagePrefix ?? 'mastracode'}${suffix}`.
 * Evaluated at CALL TIME (never module scope / cached) — config lands on
 * `window` before `main.tsx` runs in practice, but callers (and tests) must
 * not assume any particular load ordering.
 */
export function getStorageKey(suffix: string): string {
  const prefix = getRuntimeConfig().storagePrefix ?? 'mastracode';
  return `${prefix}${suffix}`;
}
