/**
 * Throwaway subprocess entry spawned by the Vite dev plugin
 * (runtimeConfigPlugin in vite.config.ts) to resolve the pdlc-studio fold's
 * runtime config OUT OF Vite's own process — see the comment on
 * `resolvePdlcRuntimeConfigSync` in vite.config.ts for why this can't be a
 * plain in-process import. Prints the resolved `runtimeConfig` as JSON
 * (or `null` when the fold is off) and exits; never used at prod build/serve
 * time, where src/mastra/index.ts calls `resolvePdlcFold()` directly.
 */
import { resolvePdlcFold } from './pdlc-fold.js';

const fold = await resolvePdlcFold();
process.stdout.write(JSON.stringify(fold?.runtimeConfig ?? null));
