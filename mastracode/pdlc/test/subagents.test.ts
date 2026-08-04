// subagents.test.ts — ticket 08's seam: `buildPdlcSubagents()` must exist
// and be wired into `buildPdlcCreateOptions` for the `subagent` tool to be
// created at all (core only builds it when `config.subagents?.length`).
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildPdlcCreateOptions } from '../src/create-options.js';
import { getHarnessDir } from '../src/config.js';
import { buildPdlcSubagents } from '../src/subagents.js';
import { buildKbTools } from '../src/tools/kb-tools.js';

function instructionsOf(id: string): string {
  const subagents = buildPdlcSubagents();
  const def = subagents.find(s => s.id === id);
  if (!def) throw new Error(`no subagent definition for "${id}"`);
  if (typeof def.instructions !== 'string') throw new Error(`expected string instructions for "${id}"`);
  return def.instructions;
}

describe('buildPdlcSubagents', () => {
  it('defines exactly pm-research and pm-benchmark, non-forked', () => {
    const subagents = buildPdlcSubagents();
    expect(subagents.map(s => s.id).sort()).toEqual(['pm-benchmark', 'pm-research']);
    for (const def of subagents) {
      expect(def.forked).not.toBe(true);
    }
  });

  it('pm-research instructions carry the skill sentinel, the protocol sentinel, and the intent rule', () => {
    const instructions = instructionsOf('pm-research');
    expect(instructions).toContain('Primary sources outrank commentary');
    expect(instructions).toContain('The commit is the transaction');
    expect(instructions).toMatch(/always pass `?intent`?/i);
    expect(instructions).toContain('resolve:Question:');
    // ticket 08: main-session-only claims (hook denial, read-only-git-is-fine)
    // must never leak into a shell-less subagent's instructions.
    expect(instructions).not.toContain('denied outright by the pre-tool-use hook');
    expect(instructions).not.toMatch(/fine to run directly/);
    expect(instructions).not.toMatch(/git log -p/);
  });

  it('pm-benchmark instructions carry the skill sentinel, the protocol sentinel, and the intent rule', () => {
    const instructions = instructionsOf('pm-benchmark');
    expect(instructions).toContain('The git diff between runs IS the deliverable');
    expect(instructions).toContain('The commit is the transaction');
    expect(instructions).toMatch(/always pass `?intent`?/i);
    expect(instructions).toContain('run:Benchmark:');
    // ticket 08: main-session-only claims (hook denial, read-only-git-is-fine)
    // must never leak into a shell-less subagent's instructions.
    expect(instructions).not.toContain('denied outright by the pre-tool-use hook');
    expect(instructions).not.toMatch(/fine to run directly/);
    expect(instructions).not.toMatch(/git log -p/);
  });

  it('allowedControllerTools resolve against the real kb_status/kb_commit tool ids (not just string membership)', () => {
    const subagents = buildPdlcSubagents();
    const realToolIds = Object.keys(buildKbTools({ repoRoot: '/fixtures/payments', mount: '/fixtures/payments' }));
    expect(realToolIds).toContain('kb_status');
    expect(realToolIds).toContain('kb_commit');
    for (const def of subagents) {
      expect(def.allowedControllerTools ?? []).toEqual(expect.arrayContaining(['kb_status', 'kb_commit']));
      // kb_add_product is deliberately NOT here: it's a stream-scope write
      // (products/index.md, outside every product mount) that only
      // pdlc-new-product should call — an AFK research/benchmark subagent
      // has no business adding a product.
      expect(def.allowedControllerTools ?? []).not.toContain('kb_add_product');
    }
  });

  it('includes web_search/web_extract alongside the kb tools', () => {
    const subagents = buildPdlcSubagents();
    for (const def of subagents) {
      expect(def.allowedControllerTools).toEqual(expect.arrayContaining(['web_search', 'web_extract']));
    }
  });

  it('confines both definitions to a workspace tool allowlist that excludes execute_command', () => {
    const subagents = buildPdlcSubagents();
    for (const def of subagents) {
      expect(Array.isArray(def.allowedWorkspaceTools)).toBe(true);
      expect(def.allowedWorkspaceTools).toEqual(expect.arrayContaining(['view', 'write_file']));
      expect(def.allowedWorkspaceTools).not.toContain('execute_command');
      expect(def.allowedWorkspaceTools).not.toContain('get_process_output');
      expect(def.allowedWorkspaceTools).not.toContain('kill_process');
      expect(def.allowedWorkspaceTools).not.toContain('delete_file');
      expect(def.allowedWorkspaceTools).not.toContain('ast_smart_edit');
    }
  });

  it('caps at 100 steps and does not pin a model (falls back to the current mode)', () => {
    const subagents = buildPdlcSubagents();
    for (const def of subagents) {
      expect(def.maxSteps).toBe(100);
      expect(def.defaultModelId).toBeUndefined();
    }
  });
});

describe('buildPdlcCreateOptions wires subagents in', () => {
  it('result has subagents.length === 2', () => {
    const repoRoot = path.resolve('/fixtures/payments');
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.subagents).toHaveLength(2);
  });
});

describe('buildPdlcSubagents — harnessDir override', () => {
  it('resolves skill/protocol bodies identically from an explicit override dir as from import.meta.url', () => {
    const defaultInstructions = buildPdlcSubagents().map(s => s.instructions);
    const overrideInstructions = buildPdlcSubagents(getHarnessDir()).map(s => s.instructions);
    expect(overrideInstructions).toEqual(defaultInstructions);
  });

  it('throws for an override dir that does not exist (fails loud, not silently empty)', () => {
    expect(() => buildPdlcSubagents('/nonexistent/harness/dir')).toThrow();
  });
});
