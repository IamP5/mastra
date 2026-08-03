import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePdlcAppDataDir } from '../src/app-data.js';

describe('resolvePdlcAppDataDir', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('mirrors sdk/getAppDataDir\'s darwin mapping under the pdlc-studio app name', () => {
    delete process.env.XDG_DATA_HOME;
    delete process.env.APPDATA;
    vi.spyOn(os, 'platform').mockReturnValue('darwin');
    vi.spyOn(os, 'homedir').mockReturnValue('/Users/pm');

    expect(resolvePdlcAppDataDir()).toBe(path.join('/Users/pm', 'Library', 'Application Support', 'pdlc-studio'));
  });

  it('mirrors the linux XDG_DATA_HOME mapping', () => {
    vi.spyOn(os, 'platform').mockReturnValue('linux');
    process.env.XDG_DATA_HOME = '/custom/xdg';

    expect(resolvePdlcAppDataDir()).toBe(path.join('/custom/xdg', 'pdlc-studio'));
  });

  it('mirrors the linux fallback (~/.local/share) when XDG_DATA_HOME is unset', () => {
    delete process.env.XDG_DATA_HOME;
    vi.spyOn(os, 'platform').mockReturnValue('linux');
    vi.spyOn(os, 'homedir').mockReturnValue('/home/pm');

    expect(resolvePdlcAppDataDir()).toBe(path.join('/home/pm', '.local', 'share', 'pdlc-studio'));
  });

  it('mirrors the win32 APPDATA mapping', () => {
    vi.spyOn(os, 'platform').mockReturnValue('win32');
    process.env.APPDATA = 'C:\\Users\\pm\\AppData\\Roaming';

    expect(resolvePdlcAppDataDir()).toBe(path.join('C:\\Users\\pm\\AppData\\Roaming', 'pdlc-studio'));
  });

  it('mirrors the win32 fallback when APPDATA is unset', () => {
    delete process.env.APPDATA;
    vi.spyOn(os, 'platform').mockReturnValue('win32');
    vi.spyOn(os, 'homedir').mockReturnValue('C:\\Users\\pm');

    expect(resolvePdlcAppDataDir()).toBe(path.join('C:\\Users\\pm', 'AppData', 'Roaming', 'pdlc-studio'));
  });
});

describe('applyPdlcAppDataDir (module import side effect)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    // Never let the module-import side effect touch the real host home
    // directory during tests — stub out the one fs call it makes.
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined as unknown as string);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...savedEnv };
  });

  it('sets MASTRA_APP_DATA_DIR on import when unset', async () => {
    delete process.env.MASTRA_APP_DATA_DIR;
    vi.resetModules();
    const mod = await import('../src/app-data.js');
    expect(process.env.MASTRA_APP_DATA_DIR).toBe(mod.resolvePdlcAppDataDir());
    expect(fs.mkdirSync).toHaveBeenCalledWith(mod.resolvePdlcAppDataDir(), { recursive: true });
  });

  it('never overwrites a user-provided MASTRA_APP_DATA_DIR', async () => {
    process.env.MASTRA_APP_DATA_DIR = '/user/chosen/dir';
    vi.resetModules();
    await import('../src/app-data.js');
    expect(process.env.MASTRA_APP_DATA_DIR).toBe('/user/chosen/dir');
    expect(fs.mkdirSync).not.toHaveBeenCalled();
  });
});
