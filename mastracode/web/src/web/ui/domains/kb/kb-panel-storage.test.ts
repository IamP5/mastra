// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadKbPanelLayout, saveKbPanelLayout } from './kb-panel-storage';

afterEach(() => {
  localStorage.clear();
  delete window.__MASTRACODE_CONFIG__;
});

describe('kb-panel-storage', () => {
  it('round-trips a saved layout', () => {
    expect(loadKbPanelLayout()).toBeUndefined();
    saveKbPanelLayout({ 'chat-main': 60, 'kb-doc-panel': 40 });
    expect(loadKbPanelLayout()).toEqual({ 'chat-main': 60, 'kb-doc-panel': 40 });
  });

  it('uses the distribution-scoped storage key (storagePrefix from window.__MASTRACODE_CONFIG__)', () => {
    window.__MASTRACODE_CONFIG__ = { storagePrefix: 'pdlc' };
    saveKbPanelLayout({ 'chat-main': 55, 'kb-doc-panel': 45 });
    expect(localStorage.getItem('pdlc.kbPanelLayout')).toBe(JSON.stringify({ 'chat-main': 55, 'kb-doc-panel': 45 }));
    expect(localStorage.getItem('mastracode.kbPanelLayout')).toBeNull();
  });

  it('returns undefined for corrupt JSON', () => {
    localStorage.setItem('mastracode.kbPanelLayout', '{not json');
    expect(loadKbPanelLayout()).toBeUndefined();
  });

  it('returns undefined for a non-layout shape', () => {
    localStorage.setItem('mastracode.kbPanelLayout', JSON.stringify({ 'chat-main': 'not-a-number' }));
    expect(loadKbPanelLayout()).toBeUndefined();

    localStorage.setItem('mastracode.kbPanelLayout', JSON.stringify([1, 2, 3]));
    expect(loadKbPanelLayout()).toBeUndefined();
  });

  it('never persists a layout missing the kb-doc-panel key (leaves a previously stored two-key layout intact)', () => {
    saveKbPanelLayout({ 'chat-main': 60, 'kb-doc-panel': 40 });
    expect(loadKbPanelLayout()).toEqual({ 'chat-main': 60, 'kb-doc-panel': 40 });

    // Regression scenario: mount or panel-close reports only the registered
    // chat-main panel. This must be a no-op, not a partial overwrite.
    saveKbPanelLayout({ 'chat-main': 100 });
    expect(loadKbPanelLayout()).toEqual({ 'chat-main': 60, 'kb-doc-panel': 40 });
  });

  it('loads a stored one-key layout (missing kb-doc-panel) as undefined', () => {
    // Simulates an already-clobbered value written before this guard
    // existed (or written directly to localStorage some other way).
    localStorage.setItem('mastracode.kbPanelLayout', JSON.stringify({ 'chat-main': 100 }));
    expect(loadKbPanelLayout()).toBeUndefined();
  });

  it('never throws when localStorage is unavailable', () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    expect(() => saveKbPanelLayout({ 'chat-main': 50 })).not.toThrow();
    expect(loadKbPanelLayout()).toBeUndefined();

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });
});
