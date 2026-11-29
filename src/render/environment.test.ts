import { describe, expect, it } from 'vitest';
import { ENVIRONMENT_STEPS, lodToRoughness } from './environment';

describe('environment probe', () => {
  it('filters each mip level for the roughness the renderer samples it at', () => {
    // The shader chunk envmap_common_pars_fragment maps roughness -> mip = maxLod * r * (2 - r).
    for (const maxLod of [3, 4, 5]) {
      for (let lod = 0; lod <= maxLod; lod++) {
        const r = lodToRoughness(lod, maxLod);
        expect(maxLod * r * (2 - r)).toBeCloseTo(lod, 6);
      }
      expect(lodToRoughness(0, maxLod)).toBe(0);
      expect(lodToRoughness(maxLod, maxLod)).toBe(1);
    }
    expect(lodToRoughness(0, 0)).toBe(0);
  });

  it('is refreshed in a handful of slices', () => {
    expect(ENVIRONMENT_STEPS).toBeGreaterThanOrEqual(6);
    expect(ENVIRONMENT_STEPS).toBeLessThanOrEqual(30);
  });
});
