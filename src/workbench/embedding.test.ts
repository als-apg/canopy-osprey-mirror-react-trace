import { describe, expect, it } from 'vitest';
import { embeddedPage, hostBarPage, sideCollapsedPage, wheelModifierPage } from './embedding';

describe('embedding signals', () => {
  it('wheel=mod holds only inside a host', () => {
    expect(wheelModifierPage('?embedded=true&wheel=mod')).toBe(true);
    expect(wheelModifierPage('?wheel=mod&side=0&embedded=true')).toBe(true);
    expect(wheelModifierPage('?wheel=mod')).toBe(false);
    expect(wheelModifierPage('?embedded=true')).toBe(false);
    expect(wheelModifierPage('?embedded=true&wheel=MOD')).toBe(false);
    expect(wheelModifierPage('?embedded=true&wheel=1')).toBe(false);
    expect(wheelModifierPage('')).toBe(false);
  });

  it('leaves the other signals as they were', () => {
    const search = '?embedded=true&hostbar=1&side=0&wheel=mod';
    expect(embeddedPage(search)).toBe(true);
    expect(hostBarPage(search)).toBe(true);
    expect(sideCollapsedPage(search)).toBe(true);
  });
});
