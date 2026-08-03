/**
 * BDD coverage for `Wordmark`'s branding gate (ticket 11, review finding 4):
 * the stock ASCII-art hero must not leak into a distribution fold that sets
 * its own `appName` in `window.__MASTRACODE_CONFIG__` (see runtime-config.ts).
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Wordmark } from '../icons';

afterEach(() => {
  delete window.__MASTRACODE_CONFIG__;
});

describe('Wordmark', () => {
  describe('given no runtime config (stock distribution)', () => {
    it('renders the "Mastra Code" ASCII-art hero', () => {
      render(<Wordmark />);

      const hero = screen.getByLabelText('Mastra Code');
      expect(hero.tagName).toBe('PRE');
      expect(hero.textContent).toContain('█');
    });
  });

  describe('given a runtime config with a distribution app name', () => {
    it('renders the app name as styled text instead of the stock ASCII art', () => {
      window.__MASTRACODE_CONFIG__ = { pdlc: { appName: 'pdlc-studio' } } as unknown as Window['__MASTRACODE_CONFIG__'];

      render(<Wordmark />);

      expect(screen.queryByLabelText('Mastra Code')).not.toBeInTheDocument();
      const hero = screen.getByLabelText('pdlc-studio');
      expect(hero.tagName).not.toBe('PRE');
      expect(hero.textContent).toBe('pdlc-studio');
    });
  });
});
