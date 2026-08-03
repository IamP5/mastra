import { describe, expect, it } from 'vitest';
import { parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';

describe('parseYamlSubset', () => {
  it('parses scalar top-level keys', () => {
    const doc = parseYamlSubset('schema_version: 1\nmin_app: "0.1.0"\n');
    expect(doc).toEqual({ schema_version: 1, min_app: '0.1.0' });
  });

  it('parses booleans and null-ish empty strings', () => {
    const doc = parseYamlSubset('indexed: false\nimmutable: true\nfoo: ""\n');
    expect(doc).toEqual({ indexed: false, immutable: true, foo: '' });
  });

  it('parses nested maps with 2-space indent', () => {
    const doc = parseYamlSubset(['a:', '  b: 1', '  c: 2', 'd: 3'].join('\n'));
    expect(doc).toEqual({ a: { b: 1, c: 2 }, d: 3 });
  });

  it('parses block lists', () => {
    const doc = parseYamlSubset(['verbs:', '  - add', '  - resolve', '  - drop'].join('\n'));
    expect(doc).toEqual({ verbs: ['add', 'resolve', 'drop'] });
  });

  it('parses inline lists of strings', () => {
    const doc = parseYamlSubset('dirs: ["opportunities", "outcomes"]\n');
    expect(doc).toEqual({ dirs: ['opportunities', 'outcomes'] });
  });

  it('parses inline lists of bare words', () => {
    const doc = parseYamlSubset('status: [draft, grilled, ready]\n');
    expect(doc).toEqual({ status: ['draft', 'grilled', 'ready'] });
  });

  it('parses empty inline lists', () => {
    const doc = parseYamlSubset('reserved: []\n');
    expect(doc).toEqual({ reserved: [] });
  });

  it('parses inline maps', () => {
    const doc = parseYamlSubset('links: { parent: [Outcome, Opportunity], evidence: [Evidence] }\n');
    expect(doc).toEqual({ links: { parent: ['Outcome', 'Opportunity'], evidence: ['Evidence'] } });
  });

  it('parses deeply nested type registries (the real shape)', () => {
    const yaml = [
      'schema_version: 1',
      'types:',
      '  Opportunity:',
      '    dirs: ["opportunities"]',
      '    required: [title, description, status, parent]',
      '    status: [identified, exploring, targeted, addressed, dismissed]',
      '    links: { parent: [Outcome, Opportunity], evidence: [Evidence] }',
      '  Question:',
      '    dirs: ["discoveries/*/questions"]',
      '    indexed: false',
    ].join('\n');
    const doc = parseYamlSubset(yaml);
    expect(doc.schema_version).toBe(1);
    expect(doc.types.Opportunity.dirs).toEqual(['opportunities']);
    expect(doc.types.Opportunity.status).toEqual([
      'identified',
      'exploring',
      'targeted',
      'addressed',
      'dismissed',
    ]);
    expect(doc.types.Opportunity.links).toEqual({
      parent: ['Outcome', 'Opportunity'],
      evidence: ['Evidence'],
    });
    expect(doc.types.Question.indexed).toBe(false);
  });

  it('ignores comments and blank lines', () => {
    const doc = parseYamlSubset(['# a comment', '', 'a: 1', '', '# another', 'b: 2'].join('\n'));
    expect(doc).toEqual({ a: 1, b: 2 });
  });

  it('parses commit_grammar with nested list-of-strings and reserved messages', () => {
    const yaml = [
      'commit_grammar:',
      '  verbs: [add, resolve, drop, run, push, update, recover, migrate, bootstrap]',
      '  reserved:',
      '    - "pdlc(stream): migrate schema <a> -> <b>"',
      '    - "pdlc(stream): update tooling okf-check <ver>"',
    ].join('\n');
    const doc = parseYamlSubset(yaml);
    expect(doc.commit_grammar.verbs).toHaveLength(9);
    expect(doc.commit_grammar.reserved).toEqual([
      'pdlc(stream): migrate schema <a> -> <b>',
      'pdlc(stream): update tooling okf-check <ver>',
    ]);
  });
});
