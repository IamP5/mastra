import { describe, expect, it } from 'vitest';

import { renderMarkdown } from '../../src/web/ui/ui/Markdown.js';

// Agent output is rendered as markdown via dangerouslySetInnerHTML, and it can
// contain attacker-influenced text (file contents, tool output, fetched pages).
// These tests pin the sanitization that prevents XSS from that content.
describe('markdown sanitization', () => {
  it('drops javascript: link hrefs but keeps the visible text', () => {
    const html = renderMarkdown('[click me](javascript:alert(1))');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/<a[^>]*href=["']javascript:/i);
    expect(html).toContain('click me');
  });

  it('drops data: and vbscript: link hrefs', () => {
    expect(renderMarkdown('[x](data:text/html,<script>alert(1)</script>)')).not.toMatch(/href=["']data:/i);
    expect(renderMarkdown('[x](vbscript:msgbox(1))')).not.toMatch(/href=["']vbscript:/i);
  });

  it('strips control characters that try to hide a scheme', () => {
    const html = renderMarkdown('[x](java\tscript:alert(1))');
    expect(html.toLowerCase()).not.toContain('javascript:');
  });

  it('allows safe http/https/mailto links', () => {
    expect(renderMarkdown('[ok](https://example.com)')).toMatch(/href=["']https:\/\/example\.com["']/);
    expect(renderMarkdown('[mail](mailto:a@b.com)')).toMatch(/href=["']mailto:a@b\.com["']/);
  });

  it('adds rel="noopener" to rendered links', () => {
    expect(renderMarkdown('[ok](https://example.com)')).toMatch(/rel=["'][^"']*noopener/);
  });

  it('drops javascript: image src but keeps alt text', () => {
    const html = renderMarkdown('![alt text](javascript:alert(1))');
    expect(html).not.toMatch(/src=["']javascript:/i);
    expect(html).toContain('alt text');
  });

  it('escapes raw HTML in the markdown source', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>');
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).toContain('&lt;img');
  });

  it('escapes HTML inside inline code spans', () => {
    const html = renderMarkdown('`<img src=x onerror=alert(1)>`');
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).toContain('&lt;img');
  });

  // G9: relative doc links (KB internal-link hook, ticket 12) get a
  // data-internal-href attribute; every other link shape does not.
  describe('data-internal-href (G9 internal-link hook)', () => {
    it('adds the attribute to a relative link', () => {
      const html = renderMarkdown('[a](discovery/a.md)');
      expect(html).toContain('data-internal-href="discovery/a.md"');
    });

    it('adds the attribute to a dot-relative link', () => {
      const html = renderMarkdown('[a](./a.md)');
      expect(html).toContain('data-internal-href="./a.md"');
    });

    it('does not add the attribute to an absolute https link', () => {
      const html = renderMarkdown('[ok](https://example.com)');
      expect(html).not.toContain('data-internal-href');
    });

    it('does not add the attribute to a protocol-relative link', () => {
      const html = renderMarkdown('[ok](//example.com/a.md)');
      expect(html).not.toContain('data-internal-href');
    });

    it('does not add the attribute to a pure fragment link', () => {
      const html = renderMarkdown('[ok](#section)');
      expect(html).not.toContain('data-internal-href');
    });

    it('still drops javascript: links even though they have no data-internal-href', () => {
      const html = renderMarkdown('[x](javascript:alert(1))');
      expect(html).not.toMatch(/javascript:/i);
      expect(html).not.toContain('data-internal-href');
    });

    it('keeps target=_blank and the safe rel on relative links', () => {
      const html = renderMarkdown('[a](discovery/a.md)');
      expect(html).toMatch(/target="_blank"/);
      expect(html).toMatch(/rel="noopener noreferrer nofollow"/);
    });
  });
});
