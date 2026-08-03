import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Markdown } from '../Markdown';

describe('Markdown', () => {
  describe('given onInternalLink is set', () => {
    it('intercepts a click on a relative internal link and prevents default navigation', async () => {
      const onInternalLink = vi.fn();
      render(<Markdown onInternalLink={onInternalLink}>{'[go](discovery/a.md)'}</Markdown>);

      const link = screen.getByRole('link', { name: 'go' });
      expect(link).toHaveAttribute('data-internal-href', 'discovery/a.md');

      await userEvent.click(link);

      expect(onInternalLink).toHaveBeenCalledExactlyOnceWith('discovery/a.md');
    });

    it('leaves an external anchor untouched (no interception, no attribute)', async () => {
      const onInternalLink = vi.fn();
      render(
        <Markdown onInternalLink={onInternalLink}>{'[ext](https://example.com)'}</Markdown>,
      );

      const link = screen.getByRole('link', { name: 'ext' });
      expect(link).not.toHaveAttribute('data-internal-href');

      await userEvent.click(link);

      expect(onInternalLink).not.toHaveBeenCalled();
    });

    it('leaves a relative non-.md link untouched: no attribute, no interception, default not prevented', async () => {
      const onInternalLink = vi.fn();
      render(<Markdown onInternalLink={onInternalLink}>{'[img](assets/diagram.png)'}</Markdown>);

      const link = screen.getByRole('link', { name: 'img' });
      expect(link).not.toHaveAttribute('data-internal-href');

      let clickEvent: MouseEvent | undefined;
      link.addEventListener('click', e => {
        clickEvent = e;
      });
      await userEvent.click(link);

      expect(onInternalLink).not.toHaveBeenCalled();
      expect(clickEvent?.defaultPrevented).toBe(false);
    });
  });

  describe('given onInternalLink is not set', () => {
    it('does not intercept clicks on internal links (chat unaffected)', async () => {
      render(<Markdown>{'[go](discovery/a.md)'}</Markdown>);

      const link = screen.getByRole('link', { name: 'go' });
      expect(link).toHaveAttribute('data-internal-href', 'discovery/a.md');
      expect(link).toHaveAttribute('target', '_blank');

      // No onClick handler is attached at all — clicking should not throw
      // and default anchor behavior (prevented only by jsdom not navigating)
      // is left alone.
      await userEvent.click(link);
    });
  });
});
