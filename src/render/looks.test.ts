import { describe, expect, it } from 'vitest';
import { TIME_OF_DAY_IDS } from '../core/constants';
import { TIME_OF_DAY } from '../data/timeOfDay';
import { L, LOOKS, blendLooks, makeLook, sunAngleBetween, writeDirection } from './looks';

const len = (a: Float32Array, o: number): number => Math.hypot(a[o] as number, a[o + 1] as number, a[o + 2] as number);

describe('looks', () => {
  it('has one finite look per time of day', () => {
    for (const id of TIME_OF_DAY_IDS) {
      const look = LOOKS[id];
      expect(look.length).toBe(L.COUNT);
      for (let i = 0; i < L.COUNT; i++) expect(Number.isFinite(look[i])).toBe(true);
    }
  });

  it('mirrors the lighting baseline of the data table', () => {
    for (const id of TIME_OF_DAY_IDS) {
      const def = TIME_OF_DAY[id];
      const look = LOOKS[id];
      expect(look[L.SUN_INTENSITY]).toBeCloseTo(def.sunIntensity, 5);
      expect(look[L.HEMI_INTENSITY]).toBeCloseTo(def.ambientIntensity, 5);
      expect(look[L.FOG_DENSITY]).toBeCloseTo(def.fogDensity, 6);
      expect(look[L.STORM]).toBeCloseTo(def.storm, 5);
      expect(look[L.NIGHT]).toBeCloseTo(def.night, 5);
      // Elevation comes back out of the direction.
      expect(Math.asin(look[L.SUN_DIR + 1] as number) * (180 / Math.PI)).toBeCloseTo(def.sunElevation, 3);
    }
  });

  it('keeps both directions unit length and the key light above the horizon', () => {
    for (const id of TIME_OF_DAY_IDS) {
      expect(len(LOOKS[id], L.SUN_DIR)).toBeCloseTo(1, 5);
      expect(len(LOOKS[id], L.STAR_DIR)).toBeCloseTo(1, 5);
      expect(LOOKS[id][L.SUN_DIR + 1]).toBeGreaterThan(0.1);
    }
  });

  it('uses the azimuth convention of the contract (0 = -Z, 90 = +X)', () => {
    const out = new Float32Array(3);
    writeDirection(out, 0, 0, 0);
    expect(Array.from(out).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, -1]);
    writeDirection(out, 0, 0, 90);
    expect(out[0]).toBeCloseTo(1, 6);
    expect(out[2]).toBeCloseTo(0, 6);
    writeDirection(out, 0, 90, 0);
    expect(out[1]).toBeCloseTo(1, 6);
  });

  it('stores colours in linear space and keeps authored levels sane', () => {
    for (const id of TIME_OF_DAY_IDS) {
      const look = LOOKS[id];
      for (const offset of [L.SUN_COLOR, L.HEMI_SKY, L.HEMI_GROUND, L.FOG_COLOR, L.ZENITH, L.MID, L.GLOW, L.SEA_LIT, L.SEA_SHADE, L.CLOUD_LIT, L.CLOUD_SHADE, L.RING_COLOR, L.DISC_COLOR]) {
        for (let c = 0; c < 3; c++) {
          expect(look[offset + c]).toBeGreaterThanOrEqual(0);
          expect(look[offset + c]).toBeLessThanOrEqual(1);
        }
      }
      expect(look[L.EXPOSURE]).toBeGreaterThan(0.5);
      expect(look[L.EXPOSURE]).toBeLessThan(3);
      expect(look[L.BLOOM]).toBeGreaterThan(0);
      for (const offset of [L.STARS, L.RING, L.MOONS, L.OVERCAST, L.VORTEX, L.ECLIPSE]) {
        expect(look[offset]).toBeGreaterThanOrEqual(0);
        expect(look[offset]).toBeLessThanOrEqual(1);
      }
    }
    // 0xffffff -> 1, mid grey is darker than its sRGB value.
    const grey = makeLook({ ...TIME_OF_DAY.dusk, fogColor: 0x808080 });
    expect(grey[L.FOG_COLOR]).toBeCloseTo(0.2158, 3);
  });

  it('only the eclipse has the vortex and the covered disc; only the nights are stormy', () => {
    expect(LOOKS.eclipse[L.VORTEX]).toBe(1);
    expect(LOOKS.eclipse[L.ECLIPSE]).toBe(1);
    for (const id of ['dusk', 'twilight', 'stormnight'] as const) {
      expect(LOOKS[id][L.VORTEX]).toBe(0);
      expect(LOOKS[id][L.ECLIPSE]).toBe(0);
    }
    expect(LOOKS.stormnight[L.OVERCAST]).toBeGreaterThan(LOOKS.dusk[L.OVERCAST] as number);
    expect(LOOKS.stormnight[L.STARS]).toBeGreaterThan(LOOKS.dusk[L.STARS] as number);
  });

  it('blends linearly and returns the endpoints exactly', () => {
    const out = new Float32Array(L.COUNT);
    blendLooks(out, LOOKS.dusk, LOOKS.stormnight, 0);
    for (let i = 0; i < L.COUNT; i++) expect(out[i]).toBeCloseTo(LOOKS.dusk[i] as number, 5);
    blendLooks(out, LOOKS.dusk, LOOKS.stormnight, 1);
    for (let i = 0; i < L.COUNT; i++) expect(out[i]).toBeCloseTo(LOOKS.stormnight[i] as number, 5);
    blendLooks(out, LOOKS.dusk, LOOKS.stormnight, 0.5);
    expect(out[L.EXPOSURE]).toBeCloseTo(((LOOKS.dusk[L.EXPOSURE] as number) + (LOOKS.stormnight[L.EXPOSURE] as number)) / 2, 5);
    expect(out[L.FOG_COLOR]).toBeCloseTo(((LOOKS.dusk[L.FOG_COLOR] as number) + (LOOKS.stormnight[L.FOG_COLOR] as number)) / 2, 5);
  });

  it('moves the directions on the sphere (always unit length, halfway is halfway)', () => {
    const out = new Float32Array(L.COUNT);
    for (let k = 0; k <= 1.0001; k += 0.05) {
      blendLooks(out, LOOKS.dusk, LOOKS.eclipse, k);
      expect(len(out, L.SUN_DIR)).toBeCloseTo(1, 5);
      expect(len(out, L.STAR_DIR)).toBeCloseTo(1, 5);
    }
    blendLooks(out, LOOKS.dusk, LOOKS.eclipse, 0.5);
    const total = sunAngleBetween(LOOKS.dusk, LOOKS.eclipse);
    expect(sunAngleBetween(LOOKS.dusk, out)).toBeCloseTo(total / 2, 4);
  });

  it('lets the light direction run on its own curve', () => {
    const out = new Float32Array(L.COUNT);
    blendLooks(out, LOOKS.dusk, LOOKS.eclipse, 0.5, 0);
    // (acos of a float32 dot product: a thousandth of a radian is "the same direction".)
    expect(sunAngleBetween(LOOKS.dusk, out)).toBeLessThan(1e-3);
    expect(out[L.EXPOSURE]).toBeCloseTo(((LOOKS.dusk[L.EXPOSURE] as number) + (LOOKS.eclipse[L.EXPOSURE] as number)) / 2, 5);
  });

  it('may write into one of its inputs', () => {
    const a = new Float32Array(LOOKS.dusk);
    const expected = blendLooks(new Float32Array(L.COUNT), LOOKS.dusk, LOOKS.twilight, 0.3);
    blendLooks(a, a, LOOKS.twilight, 0.3);
    for (let i = 0; i < L.COUNT; i++) expect(a[i]).toBeCloseTo(expected[i] as number, 6);
  });

  it('survives opposite and identical directions without NaN', () => {
    const a = new Float32Array(LOOKS.dusk);
    const b = new Float32Array(LOOKS.dusk);
    b[L.SUN_DIR] = -(a[L.SUN_DIR] as number);
    b[L.SUN_DIR + 1] = -(a[L.SUN_DIR + 1] as number);
    b[L.SUN_DIR + 2] = -(a[L.SUN_DIR + 2] as number);
    const out = new Float32Array(L.COUNT);
    for (const k of [0, 0.25, 0.5, 0.75, 1]) {
      blendLooks(out, a, b, k);
      expect(len(out, L.SUN_DIR)).toBeCloseTo(1, 4);
      blendLooks(out, a, a, k);
      expect(len(out, L.SUN_DIR)).toBeCloseTo(1, 5);
    }
  });
});
