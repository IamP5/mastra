import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildT0HarnessConfig, getHarnessDir, T0_CONFIG_DIR } from './config.js';

describe('t0-code harness config', () => {
  it('uses the .t0-code config directory name', () => {
    expect(T0_CONFIG_DIR).toBe('.t0-code');
  });

  it('resolves the bundled harness directory next to src/dist', () => {
    const harnessDir = getHarnessDir();
    expect(harnessDir.split(sep)).toContain('harness');
    expect(existsSync(harnessDir)).toBe(true);
  });

  it('assembles extra skill and command paths that exist on disk', () => {
    const config = buildT0HarnessConfig();

    expect(config.extraSkillPaths).toHaveLength(1);
    expect(config.extraSkillPaths[0]!.endsWith(`harness${sep}skills`)).toBe(true);
    expect(existsSync(config.extraSkillPaths[0]!)).toBe(true);

    expect(config.extraCommandPaths).toHaveLength(1);
    expect(config.extraCommandPaths[0]!.endsWith(`harness${sep}commands`)).toBe(true);
    expect(existsSync(config.extraCommandPaths[0]!)).toBe(true);
  });

  it('only injects non-empty harness instructions', () => {
    const config = buildT0HarnessConfig();

    // instructions.md ships with the package; while it is an empty placeholder
    // nothing is injected, and once populated every entry must be non-empty.
    for (const entry of config.extraInstructions) {
      expect(typeof entry).toBe('string');
      expect(entry.trim().length).toBeGreaterThan(0);
    }
  });
});
