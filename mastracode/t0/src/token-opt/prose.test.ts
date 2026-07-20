import { describe, expect, it } from 'vitest';
import { compressProse } from './prose.js';

describe('compressProse', () => {
  it('returns the empty string unchanged', () => {
    expect(compressProse('')).toBe('');
  });

  it('keeps fenced code blocks byte-exact', () => {
    const fence = '```ts\nconst a = "the very thing";  // just a test\n```';
    const input = `Basically here is some code.\n\n${fence}\n\nIt just works.`;
    const out = compressProse(input);

    expect(out).toContain(fence);
    expect(out).not.toMatch(/basically/i);
    expect(out).not.toMatch(/\bjust works\b/i);
  });

  it('keeps inline code byte-exact', () => {
    const code = '`the --very command`';
    const out = compressProse(`Run ${code} to see the really long output.`);

    expect(out).toContain(code);
    expect(out).not.toMatch(/really/i);
  });

  it('keeps URLs byte-exact', () => {
    const url = 'https://example.com/the/path?q=a+very+long#anchor';
    const out = compressProse(`You can really check ${url} for details.`);

    expect(out).toContain(url);
    expect(out).not.toMatch(/really/i);
  });

  it('keeps file paths byte-exact', () => {
    const path = 'src/token-opt/prose.test.ts';
    const out = compressProse(`Edit the file ${path} and then update the tests.`);

    expect(out).toContain(path);
    expect(out).toContain('file');
    expect(out).not.toMatch(/\bthe file\b/i);
  });

  it('keeps CONST_CASE identifiers, dotted calls, function calls and semver byte-exact', () => {
    const input = 'Basically set MAX_RETRY_COUNT, call session.state.set() and estimateTokens(text) on 1.2.3.';
    const out = compressProse(input);

    expect(out).toContain('MAX_RETRY_COUNT');
    expect(out).toContain('session.state.set()');
    expect(out).toContain('estimateTokens(text)');
    expect(out).toContain('1.2.3');
    expect(out).not.toMatch(/basically/i);
  });

  it('removes fillers, pleasantries, hedges and leaders', () => {
    const input = "Sure, I think I'll just quickly look at this — it seems the build is really quite broken.";
    const out = compressProse(input);

    expect(out).not.toMatch(/\bsure\b/i);
    expect(out).not.toMatch(/\bi think\b/i);
    expect(out).not.toMatch(/\bjust\b/i);
    expect(out).not.toMatch(/\bit seems\b/i);
    expect(out).not.toMatch(/\breally\b/i);
    expect(out).not.toMatch(/\bquite\b/i);
    expect(out).toContain('broken');
  });

  it('removes articles before lowercase words but keeps them before capitals', () => {
    const out = compressProse('Update the config and then run the CI checks.');

    expect(out).not.toMatch(/\bthe config\b/i);
    expect(out).toContain('config');
    expect(out).toContain('the CI');
  });

  it('re-capitalizes sentence starts after removals', () => {
    const out = compressProse('Let me check the logs. I think the tests pass.');

    expect(out).toMatch(/^Check logs\./);
    expect(out).toContain('Tests pass.');
  });

  it('never produces output longer than its input', () => {
    const inputs = [
      'Just a really simple sentence.',
      'The quick brown fox jumps over the lazy dog.',
      '```js\nconsole.log("the very code");\n```',
      'See https://example.com/a/b and src/main.ts for the details.',
      "I'd be happy to help — let's basically simplify the whole thing.",
      'MAX_LIMIT stays, foo.bar() stays, run(v) stays.',
    ];
    for (const input of inputs) {
      expect(compressProse(input).length).toBeLessThanOrEqual(input.length);
    }
  });

  it('is immune to sentinel-shaped NUL sequences already present in the input', () => {
    const out = compressProse('See `config.json` for details. \u00000\u0000 marker from binary dump');
    expect(out.match(/`config\.json`/g)).toHaveLength(1);
    expect(out).not.toContain('\u0000');
    expect(out).toContain('marker from binary dump');
  });

  it('leaves no sentinel characters behind', () => {
    const input = 'Nested case: call wrap(session.state.get()) inside `the code` at https://x.dev/p/1.2.3 now.';
    const out = compressProse(input);

    expect(out).not.toContain('\u0000');
    expect(out).toContain('wrap(session.state.get())');
    expect(out).toContain('`the code`');
    expect(out).toContain('https://x.dev/p/1.2.3');
  });
});
