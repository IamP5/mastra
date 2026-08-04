import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';

const registryPath = fileURLToPath(
  new URL('../repo-template/pdlc/schema/types.yaml', import.meta.url),
);

function loadRegistry() {
  return parseYamlSubset(readFileSync(registryPath, 'utf8'));
}

describe('types.yaml registry', () => {
  it('parses with the checker own YAML-subset parser', () => {
    expect(() => loadRegistry()).not.toThrow();
  });

  it('freezes at schema_version 1 with min_app', () => {
    const registry = loadRegistry();
    expect(registry.schema_version).toBe(1);
    expect(registry.min_app).toBe('0.1.0');
  });

  it('contains exactly the 15 Torres-aligned concept types', () => {
    const registry = loadRegistry();
    const names = Object.keys(registry.types).sort();
    expect(names).toEqual(
      [
        'Assumption',
        'BacklogItem',
        'Benchmark',
        'Discovery',
        'Evidence',
        'Experiment',
        'Interview',
        'Opportunity',
        'Outcome',
        'Product',
        'Question',
        'Research',
        'Solution',
        'Spec',
        'ValueStream',
      ].sort(),
    );
    expect(names).toHaveLength(15);
  });

  it('has the nine-verb closed commit grammar with no merge verb and the two reserved messages', () => {
    const registry = loadRegistry();
    expect(registry.commit_grammar.verbs).toEqual([
      'add',
      'resolve',
      'drop',
      'run',
      'push',
      'update',
      'recover',
      'migrate',
      'bootstrap',
    ]);
    expect(registry.commit_grammar.verbs).not.toContain('merge');
    expect(registry.commit_grammar.reserved).toEqual([
      'pdlc(stream): migrate schema <a> -> <b>',
      'pdlc(stream): update tooling okf-check <ver>',
    ]);
  });

  it('gives Discovery the outcome/superseded_by amendment fields as links or status set (v1, not a migration)', () => {
    const registry = loadRegistry();
    const discovery = registry.types.Discovery;
    expect(discovery.status).toEqual(['charting', 'active', 'resolved', 'parked', 'abandoned']);
    expect(discovery.outcome).toEqual(['promoted', 'killed', 'pivoted']);
    expect(discovery.links.superseded_by).toEqual(['Discovery']);
  });

  it('sets bundle: per type per the ticket-06 deltas landed at v1', () => {
    const registry = loadRegistry();
    expect(registry.types.ValueStream.bundle).toBe('stream');
    for (const t of ['Product', 'Interview', 'Spec', 'BacklogItem']) {
      expect(registry.types[t].bundle).toBe('product');
    }
    for (const t of ['Outcome', 'Opportunity', 'Discovery', 'Question', 'Solution', 'Assumption', 'Experiment', 'Research', 'Evidence', 'Benchmark']) {
      expect(registry.types[t].bundle).toBe('any');
    }
  });

  it('sets cross_bundle whitelist on Outcome.parent and Spec.discovery/opportunity', () => {
    const registry = loadRegistry();
    expect(registry.types.Outcome.cross_bundle).toEqual(['parent']);
    expect(registry.types.Spec.cross_bundle).toEqual(['discovery', 'opportunity']);
  });

  it('gives Product the status enum and code_repos requirement', () => {
    const registry = loadRegistry();
    expect(registry.types.Product.required).toContain('code_repos');
    expect(registry.types.Product.status).toEqual(['incubating', 'active', 'sunsetting', 'retired']);
  });

  it('marks Research and Interview immutable', () => {
    const registry = loadRegistry();
    expect(registry.types.Research.immutable).toBe(true);
    expect(registry.types.Interview.immutable).toBe(true);
  });

  it('marks discovery-internal subdirs as not indexed', () => {
    const registry = loadRegistry();
    for (const t of ['Question', 'Solution', 'Assumption', 'Experiment']) {
      expect(registry.types[t].indexed).toBe(false);
    }
  });

  it('has exact closed enum sets from issue 04 §3', () => {
    const registry = loadRegistry();
    expect(registry.types.Opportunity.status).toEqual(['identified', 'exploring', 'targeted', 'addressed', 'dismissed']);
    expect(registry.types.Question.status).toEqual(['open', 'resolved', 'dropped']);
    expect(registry.types.Solution.status).toEqual(['candidate', 'testing', 'promoted', 'killed']);
    expect(registry.types.Assumption.category).toEqual(['desirability', 'usability', 'feasibility', 'viability', 'ethical']);
    expect(registry.types.Experiment.method).toEqual(['interview', 'prototype-test', 'survey', 'data-analysis', 'fake-door', 'concierge']);
    expect(registry.types.Evidence.source).toEqual(['interview', 'research', 'benchmark', 'experiment', 'analytics', 'support', 'sales']);
    expect(registry.types.Benchmark.cadence).toEqual(['ad-hoc', 'weekly', 'monthly', 'quarterly']);
    expect(registry.types.Spec.status).toEqual(['draft', 'grilled', 'ready', 'handed-off', 'superseded']);
    expect(registry.types.BacklogItem.status).toEqual(['draft', 'ready', 'pushed', 'dropped']);
  });

  it('pins Experiment.result to the closed set [supported, refuted, inconclusive]', () => {
    const registry = loadRegistry();
    expect(registry.types.Experiment.result).toEqual(['supported', 'refuted', 'inconclusive']);
  });
});
