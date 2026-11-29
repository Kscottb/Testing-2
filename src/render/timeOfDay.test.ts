import { describe, expect, it } from 'vitest';
import { L, LOOKS, sunAngleBetween } from './looks';
import { TimeOfDayBlend } from './timeOfDay';

const run = (blend: TimeOfDayBlend, seconds: number, dt = 1 / 60): void => {
  for (let t = 0; t < seconds - 1e-9; t += dt) blend.update(dt);
};

describe('TimeOfDayBlend', () => {
  it('starts settled on dusk', () => {
    const blend = new TimeOfDayBlend();
    expect(blend.target).toBe('dusk');
    expect(blend.blending).toBe(false);
    expect(Array.from(blend.current)).toEqual(Array.from(LOOKS.dusk));
    expect(blend.sunDim).toBe(1);
  });

  it('snaps with seconds <= 0 and reports a changed target only when it changed', () => {
    const blend = new TimeOfDayBlend();
    expect(blend.set('eclipse', 0)).toBe(true);
    expect(blend.blending).toBe(false);
    expect(Array.from(blend.current)).toEqual(Array.from(LOOKS.eclipse));
    expect(blend.set('eclipse', 0)).toBe(false);
    expect(blend.set('eclipse', 5)).toBe(false);
    expect(blend.set('dusk')).toBe(true);
    expect(Array.from(blend.current)).toEqual(Array.from(LOOKS.dusk));
  });

  it('ignores an unknown id', () => {
    const blend = new TimeOfDayBlend();
    expect(blend.set('noon' as never, 0)).toBe(false);
    expect(blend.target).toBe('dusk');
  });

  it('blends over the requested real time and lands exactly on the target', () => {
    const blend = new TimeOfDayBlend();
    blend.set('twilight', 4);
    expect(blend.blending).toBe(true);
    expect(blend.target).toBe('twilight');
    run(blend, 2);
    expect(blend.blending).toBe(true);
    const mid = blend.current[L.EXPOSURE] as number;
    expect(mid).toBeGreaterThan(LOOKS.dusk[L.EXPOSURE] as number);
    expect(mid).toBeLessThan(LOOKS.twilight[L.EXPOSURE] as number);
    run(blend, 2.1);
    expect(blend.blending).toBe(false);
    expect(Array.from(blend.current)).toEqual(Array.from(LOOKS.twilight));
    expect(blend.sunDim).toBe(1);
  });

  it('is continuous: no jump at the start, between frames or at the end', () => {
    const blend = new TimeOfDayBlend();
    blend.set('stormnight', 6);
    let prev = blend.current[L.EXPOSURE] as number;
    let prevLight = (blend.current[L.SUN_INTENSITY] as number) * blend.sunDim;
    for (let i = 0; i < 400; i++) {
      blend.update(1 / 60);
      const now = blend.current[L.EXPOSURE] as number;
      const light = (blend.current[L.SUN_INTENSITY] as number) * blend.sunDim;
      expect(Math.abs(now - prev)).toBeLessThan(0.02);
      expect(Math.abs(light - prevLight)).toBeLessThan(0.12);
      prev = now;
      prevLight = light;
    }
    expect(blend.blending).toBe(false);
  });

  it('does not advance with dt 0 and reports changes through `version`', () => {
    const blend = new TimeOfDayBlend();
    blend.set('twilight', 2);
    const v = blend.version;
    expect(blend.update(0)).toBe(false);
    expect(blend.version).toBe(v);
    expect(blend.update(0.5)).toBe(true);
    expect(blend.version).toBe(v + 1);
    run(blend, 2);
    expect(blend.update(0.5)).toBe(false);
  });

  it('restarts mid-blend from the state that is on screen', () => {
    const blend = new TimeOfDayBlend();
    blend.set('twilight', 4);
    run(blend, 2);
    const snapshot = Array.from(blend.current);
    blend.set('dusk', 4);
    // Nothing moves until time passes.
    expect(Array.from(blend.current)).toEqual(snapshot);
    blend.update(1 / 600);
    expect(blend.current[L.EXPOSURE]).toBeCloseTo(snapshot[L.EXPOSURE] as number, 3);
    run(blend, 4.1);
    expect(Array.from(blend.current)).toEqual(Array.from(LOOKS.dusk));
  });

  it('dims the key light while it travels between far apart positions', () => {
    expect(sunAngleBetween(LOOKS.twilight, LOOKS.stormnight)).toBeGreaterThan(0.3);
    const blend = new TimeOfDayBlend();
    blend.set('twilight', 0);
    blend.set('stormnight', 6);
    let minDim = 1;
    let movedWhileBright = 0;
    let last = new Float32Array(blend.current);
    for (let i = 0; i < 6 * 60; i++) {
      blend.update(1 / 60);
      minDim = Math.min(minDim, blend.sunDim);
      const moved = sunAngleBetween(last, blend.current);
      // (Below a thousandth of a radian the angle is float32 noise.)
      if (blend.sunDim > 0.35 && moved > 1e-3) movedWhileBright += moved;
      last = new Float32Array(blend.current);
    }
    expect(minDim).toBeLessThan(0.02);
    // The light changes position in the dark: shadows never sweep across the deck at strength.
    expect(movedWhileBright).toBeLessThan(0.02);
    expect(blend.sunDim).toBe(1);
  });

  it('keeps the light up when the two positions are close', () => {
    expect(sunAngleBetween(LOOKS.dusk, LOOKS.twilight)).toBeLessThan(0.3);
    const blend = new TimeOfDayBlend();
    blend.set('twilight', 3);
    for (let i = 0; i < 200; i++) {
      blend.update(1 / 60);
      expect(blend.sunDim).toBe(1);
    }
  });

  it('carries a dimmed light into a blend that interrupts the travel', () => {
    const blend = new TimeOfDayBlend();
    blend.set('twilight', 0);
    blend.set('stormnight', 6);
    run(blend, 3);
    const shown = (blend.current[L.SUN_INTENSITY] as number) * blend.sunDim;
    expect(blend.sunDim).toBeLessThan(0.1);
    blend.set('eclipse', 6);
    blend.update(1 / 600);
    expect((blend.current[L.SUN_INTENSITY] as number) * blend.sunDim).toBeCloseTo(shown, 1);
  });
});
