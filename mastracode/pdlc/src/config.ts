/**
 * pdlc distribution config: resolves the bundled harness assets (skills,
 * slash commands, harness instructions) and assembles the extra* config passed
 * to `createMastraCode`.
 *
 * The `harness/` directory ships at the package root, next to `dist/` (see
 * package.json "files"), so from both `src/` (dev via tsx) and `dist/` (built
 * cli) it resolves one level up from the executing module.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project config directory name used by pdlc-studio (replaces `.mastracode`). */
export const PDLC_CONFIG_DIR = '.pdlc';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const harnessDir = join(packageRoot, 'harness');

export interface PdlcHarnessConfig {
  /** Skill directories shipped with the distribution (seeded ahead of plugin skills). */
  extraSkillPaths: string[];
  /** Slash-command directories shipped with the distribution. */
  extraCommandPaths: string[];
  /** Harness protocol instruction blocks appended to the system prompt. */
  extraInstructions: string[];
}

/** Absolute path to the bundled harness directory (exported for tests). */
export function getHarnessDir(): string {
  return harnessDir;
}

/**
 * Assemble the harness portion of the boot config. Missing pieces are skipped
 * (paths must exist before being handed to the SDK's skill/command loaders).
 *
 * `harnessDir` optionally overrides the `import.meta.url`-derived bundled
 * harness directory. Callers that run under a bundler which rewrites/loses
 * `import.meta.url` semantics (e.g. the web entry under `mastra build`) must
 * resolve the harness dir themselves (env var + cwd candidates) and pass it
 * in explicitly rather than relying on this module's own resolution.
 */
export function buildPdlcHarnessConfig(harnessDirOverride?: string): PdlcHarnessConfig {
  const dir = harnessDirOverride ?? harnessDir;
  const skillsDir = join(dir, 'skills');
  const commandsDir = join(dir, 'commands');
  const instructionsFile = join(dir, 'instructions.md');

  const extraInstructions: string[] = [];
  if (existsSync(instructionsFile)) {
    const instructions = readFileSync(instructionsFile, 'utf8').trim();
    if (instructions.length > 0) {
      extraInstructions.push(instructions);
    }
  }

  return {
    extraSkillPaths: existsSync(skillsDir) ? [skillsDir] : [],
    extraCommandPaths: existsSync(commandsDir) ? [commandsDir] : [],
    extraInstructions,
  };
}
