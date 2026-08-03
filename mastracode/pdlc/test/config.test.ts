import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPdlcHarnessConfig, getHarnessDir, PDLC_CONFIG_DIR } from '../src/config.js';

describe('pdlc-studio harness config', () => {
  it('uses the .pdlc config directory name', () => {
    expect(PDLC_CONFIG_DIR).toBe('.pdlc');
  });

  it('resolves the bundled harness directory next to src/dist', () => {
    const harnessDir = getHarnessDir();
    expect(harnessDir.split(sep)).toContain('harness');
    expect(existsSync(harnessDir)).toBe(true);
  });

  it('assembles extra skill and command paths that exist on disk', () => {
    const config = buildPdlcHarnessConfig();

    expect(config.extraSkillPaths).toHaveLength(1);
    expect(config.extraSkillPaths[0]!.endsWith(`harness${sep}skills`)).toBe(true);
    expect(existsSync(config.extraSkillPaths[0]!)).toBe(true);

    expect(config.extraCommandPaths).toHaveLength(1);
    expect(config.extraCommandPaths[0]!.endsWith(`harness${sep}commands`)).toBe(true);
    expect(existsSync(config.extraCommandPaths[0]!)).toBe(true);
  });

  it('only injects non-empty harness instructions', () => {
    const config = buildPdlcHarnessConfig();

    expect(config.extraInstructions.length).toBeGreaterThan(0);
    for (const entry of config.extraInstructions) {
      expect(typeof entry).toBe('string');
      expect(entry.trim().length).toBeGreaterThan(0);
    }
  });

  it('resolves the harness from an explicit override dir instead of import.meta.url', () => {
    const overrideDir = getHarnessDir();
    const config = buildPdlcHarnessConfig(overrideDir);

    expect(config.extraSkillPaths[0]!.endsWith(`harness${sep}skills`)).toBe(true);
    expect(config.extraInstructions.length).toBeGreaterThan(0);
  });

  it('reports empty results for a harness dir override that does not exist', () => {
    const config = buildPdlcHarnessConfig('/nonexistent/harness/dir');

    expect(config.extraSkillPaths).toEqual([]);
    expect(config.extraCommandPaths).toEqual([]);
    expect(config.extraInstructions).toEqual([]);
  });
});
