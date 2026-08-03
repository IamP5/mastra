import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../repo-template/pdlc/okf-check.mjs';

describe('parseFrontmatter', () => {
  it('parses a simple frontmatter block and returns the body', () => {
    const src = ['---', 'type: Outcome', 'title: "Increase activation"', 'status: active', '---', '', 'Body text.', ''].join(
      '\n',
    );
    const { frontmatter, body } = parseFrontmatter(src);
    expect(frontmatter).toEqual({ type: 'Outcome', title: 'Increase activation', status: 'active' });
    expect(body.trim()).toBe('Body text.');
  });

  it('parses list-valued frontmatter fields', () => {
    const src = ['---', 'type: Opportunity', 'evidence: []', 'blocked_by: [01, 03]', '---', 'body'].join('\n');
    const { frontmatter } = parseFrontmatter(src);
    expect(frontmatter.evidence).toEqual([]);
    expect(frontmatter.blocked_by).toEqual(['01', '03']);
  });

  it('returns null frontmatter when no frontmatter block is present', () => {
    const { frontmatter, body } = parseFrontmatter('# Just a heading\n\nSome text.\n');
    expect(frontmatter).toBeNull();
    expect(body).toBe('# Just a heading\n\nSome text.\n');
  });

  it('handles empty string field values', () => {
    const src = ['---', 'type: Discovery', 'outcome: ""', 'superseded_by: ""', '---', 'body'].join('\n');
    const { frontmatter } = parseFrontmatter(src);
    expect(frontmatter.outcome).toBe('');
    expect(frontmatter.superseded_by).toBe('');
  });
});
