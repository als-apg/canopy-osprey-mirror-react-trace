import { afterEach, describe, expect, it, vi } from 'vitest';

import { configStoreEnabled } from './configStore';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('configStoreEnabled', () => {
  it('is on when the build does not say', () => {
    vi.stubEnv('VITE_CANOPY_CONFIG_STORE', undefined);
    expect(configStoreEnabled()).toBe(true);
    vi.stubEnv('VITE_CANOPY_CONFIG_STORE', '');
    expect(configStoreEnabled()).toBe(true);
  });

  it.each(['off', ' OFF ', 'Off'])('is off when the build says %j', (raw) => {
    vi.stubEnv('VITE_CANOPY_CONFIG_STORE', raw);
    expect(configStoreEnabled()).toBe(false);
  });
});
