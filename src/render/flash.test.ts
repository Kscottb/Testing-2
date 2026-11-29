import { describe, expect, it } from 'vitest';
import {
  FLICKER_PATTERNS,
  LIGHTNING_POST_MAX,
  LIGHTNING_POST_MAX_REDUCED,
  LIGHTNING_REDUCED,
  LIGHTNING_SECONDS,
  LIGHTNING_SOFT_SECONDS,
  LightningFlash,
  POST_DEFAULTS,
  SCREEN_FLASH_MAX_REDUCED,
  applyScreenFlash,
  IMPULSE_DECAY,
  decayImpulse,
  decayPost,
  flickerEnvelope,
  resetPost,
  softEnvelope,
} from './flash';

/** Number of separate bright bursts in an envelope sampled at 1 ms. */
function countFlickers(sample: (t: number) => number, seconds: number): number {
  let peaks = 0;
  let rising = true;
  let prev = -1;
  for (let ms = 0; ms <= seconds * 1000; ms++) {
    const v = sample(ms / 1000);
    if (v < prev && rising) {
      peaks++;
      rising = false;
    } else if (v > prev) {
      rising = true;
    }
    prev = v;
  }
  return peaks;
}

describe('lightning envelope', () => {
  it('flickers 2-3 times inside a quarter of a second', () => {
    expect(LIGHTNING_SECONDS).toBe(0.25);
    for (let p = 0; p < FLICKER_PATTERNS; p++) {
      const flickers = countFlickers((t) => flickerEnvelope(p, t), LIGHTNING_SECONDS);
      expect(flickers).toBeGreaterThanOrEqual(2);
      expect(flickers).toBeLessThanOrEqual(3);
    }
  });

  it('stays within 0..1, reaches full strength and is dark at the end', () => {
    for (let p = 0; p < FLICKER_PATTERNS; p++) {
      let max = 0;
      for (let ms = 0; ms <= 300; ms++) {
        const v = flickerEnvelope(p, ms / 1000);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        max = Math.max(max, v);
      }
      expect(max).toBeCloseTo(1, 5);
      expect(flickerEnvelope(p, LIGHTNING_SECONDS)).toBe(0);
      expect(flickerEnvelope(p, 1)).toBe(0);
      expect(flickerEnvelope(p, -0.1)).toBe(0);
      expect(flickerEnvelope(p, Number.NaN)).toBe(0);
    }
  });

  it('has a single swell without flicker for "reduce flashes"', () => {
    expect(countFlickers(softEnvelope, LIGHTNING_SOFT_SECONDS)).toBe(1);
    expect(softEnvelope(0)).toBe(0);
    expect(softEnvelope(LIGHTNING_SOFT_SECONDS)).toBe(0);
    // No frame-to-frame jump larger than a gentle ramp.
    for (let ms = 16; ms <= 500; ms += 16) {
      expect(Math.abs(softEnvelope(ms / 1000) - softEnvelope((ms - 16) / 1000))).toBeLessThan(0.3);
    }
  });
});

describe('LightningFlash', () => {
  it('shows its first sample on the frame it was triggered and ends by itself', () => {
    const flash = new LightningFlash();
    expect(flash.trigger(0.8, false, 0)).toBe(true);
    expect(flash.value).toBeCloseTo(0.8, 5);
    // The update of the same frame must not skip past the peak.
    flash.update(1 / 60);
    expect(flash.value).toBeCloseTo(0.8, 5);
    flash.update(1 / 60);
    expect(flash.value).toBeLessThan(0.8);
    for (let i = 0; i < 20; i++) flash.update(1 / 60);
    expect(flash.value).toBe(0);
    flash.update(1);
    expect(flash.value).toBe(0);
  });

  it('clamps the intensity and ignores nonsense', () => {
    const flash = new LightningFlash();
    expect(flash.trigger(0, false, 0)).toBe(false);
    expect(flash.trigger(-1, false, 0)).toBe(false);
    expect(flash.trigger(Number.NaN, false, 0)).toBe(false);
    expect(flash.value).toBe(0);
    expect(flash.trigger(7, false, 0.99)).toBe(true);
    expect(flash.value).toBeLessThanOrEqual(1);
  });

  it('lets the stronger strike win', () => {
    const flash = new LightningFlash();
    flash.trigger(1, false, 0);
    expect(flash.trigger(0.15, false, 0)).toBe(false);
    expect(flash.value).toBeCloseTo(1, 5);
    for (let i = 0; i < 6; i++) flash.update(1 / 60);
    // Faded far enough: the next strike takes over.
    expect(flash.value).toBeLessThan(0.15);
    expect(flash.trigger(0.15, false, 0)).toBe(true);
    expect(flash.value).toBeCloseTo(0.15, 5);
  });

  it('normalises the direction and falls back to "the whole sky"', () => {
    const flash = new LightningFlash();
    flash.trigger(1, false, 0, 3, 0, 4);
    expect(flash.directional).toBe(true);
    expect(flash.dirX).toBeCloseTo(0.6, 6);
    expect(flash.dirZ).toBeCloseTo(0.8, 6);
    flash.cancel();
    flash.trigger(1, false, 0);
    expect(flash.directional).toBe(false);
    flash.cancel();
    flash.trigger(1, false, 0, Number.NaN, 0, 0);
    expect(flash.directional).toBe(false);
  });

  it('caps the boost and never flickers under "reduce flashes"', () => {
    const flash = new LightningFlash();
    flash.trigger(1, true, 0.5);
    let max = 0;
    let peaks = 0;
    let rising = true;
    let prev = flash.value;
    for (let i = 0; i < 60; i++) {
      flash.update(1 / 120);
      // A second and third strike in quick succession must not restart the swell from black.
      if (i === 20 || i === 30) flash.trigger(1, true, 0.1);
      const v = flash.value;
      max = Math.max(max, v);
      if (v < prev - 1e-6 && rising) {
        peaks++;
        rising = false;
      } else if (v > prev + 1e-6) {
        rising = true;
      }
      if (i > 20 && i <= 31) expect(v).toBeGreaterThan(LIGHTNING_REDUCED * 0.5);
      prev = v;
    }
    expect(max).toBeLessThanOrEqual(LIGHTNING_REDUCED + 1e-6);
    expect(max).toBeGreaterThan(LIGHTNING_REDUCED * 0.9);
    expect(peaks).toBeLessThanOrEqual(3);
    for (let i = 0; i < 120; i++) flash.update(1 / 60);
    expect(flash.value).toBe(0);
  });

  it('cancel() is immediate', () => {
    const flash = new LightningFlash();
    flash.trigger(1, false, 0, 1, 0, 0);
    flash.cancel();
    expect(flash.value).toBe(0);
    expect(flash.directional).toBe(false);
    flash.update(0.016);
    expect(flash.value).toBe(0);
  });
});

describe('post impulses', () => {
  it('decay to exactly zero in finite time and tolerate dt 0 and bad values', () => {
    let v = 1;
    let frames = 0;
    while (v > 0 && frames < 600) {
      v = decayImpulse(v, 1 / 60, 0.55, 3.2);
      frames++;
    }
    expect(v).toBe(0);
    expect(frames).toBeLessThan(90);
    expect(decayImpulse(0.5, 0, 1, 1)).toBe(0.5);
    expect(decayImpulse(Number.NaN, 0.016, 1, 1)).toBe(0);
    expect(decayImpulse(-3, 0.016, 1, 1)).toBe(0);
    expect(decayImpulse(9, 0, 1, 1)).toBe(1);
  });

  it('decayPost is decayImpulse per impulse, for every value and step (also bad ones)', () => {
    const values = [0, 0.004, 0.3, 1, 7, -2, Number.NaN];
    const steps = [0, 1 / 240, 1 / 60, 0.1, -1, Number.NaN];
    for (const value of values) {
      for (const dt of steps) {
        const post = { ...POST_DEFAULTS, damageFlash: value, shieldFlash: value, flash: value, chromaticBoost: value };
        decayPost(post, dt);
        expect(post.damageFlash).toBe(decayImpulse(value, dt, IMPULSE_DECAY.damageFlash[0], IMPULSE_DECAY.damageFlash[1]));
        expect(post.shieldFlash).toBe(decayImpulse(value, dt, IMPULSE_DECAY.shieldFlash[0], IMPULSE_DECAY.shieldFlash[1]));
        expect(post.flash).toBe(decayImpulse(value, dt, IMPULSE_DECAY.flash[0], IMPULSE_DECAY.flash[1]));
        expect(post.chromaticBoost).toBe(decayImpulse(value, dt, IMPULSE_DECAY.chromaticBoost[0], IMPULSE_DECAY.chromaticBoost[1]));
      }
    }
  });

  it('decays the four impulses and leaves the levels alone', () => {
    const post = { ...POST_DEFAULTS, damageFlash: 1, shieldFlash: 1, flash: 1, chromaticBoost: 1, lowHealth: 0.7, overclock: 1, dashBlur: 0.4, adsVignette: 0.9, saturation: 0.3, exposure: 2 };
    for (let i = 0; i < 120; i++) decayPost(post, 1 / 60);
    expect(post.damageFlash).toBe(0);
    expect(post.shieldFlash).toBe(0);
    expect(post.flash).toBe(0);
    expect(post.chromaticBoost).toBe(0);
    expect(post.lowHealth).toBe(0.7);
    expect(post.overclock).toBe(1);
    expect(post.dashBlur).toBe(0.4);
    expect(post.adsVignette).toBe(0.9);
    expect(post.saturation).toBe(0.3);
    expect(post.exposure).toBe(2);
  });

  it('resetPost restores every default', () => {
    const post = { ...POST_DEFAULTS, damageFlash: 1, flash: 0.5, flashColor: 0xff0000, lowHealth: 1, saturation: 0, exposure: 5 };
    resetPost(post);
    expect(post).toEqual(POST_DEFAULTS);
    expect(POST_DEFAULTS.saturation).toBe(1);
    expect(POST_DEFAULTS.exposure).toBe(1);
  });

  it('screenFlash: strongest wins and takes the colour with it', () => {
    const post = { ...POST_DEFAULTS };
    expect(applyScreenFlash(post, 0xff8800, 0.5, 1)).toBe(true);
    expect(post.flash).toBe(0.5);
    expect(post.flashColor).toBe(0xff8800);
    expect(applyScreenFlash(post, 0xffffff, 0.3, 1)).toBe(false);
    expect(post.flashColor).toBe(0xff8800);
    expect(applyScreenFlash(post, 0xffffff, 0.5, 1)).toBe(false);
    expect(applyScreenFlash(post, 0xffffff, 3, 1)).toBe(true);
    expect(post.flash).toBe(1);
    expect(post.flashColor).toBe(0xffffff);
    expect(applyScreenFlash(post, 0x00ff00, Number.NaN, 1)).toBe(false);
  });

  it('screenFlash is capped under "reduce flashes"', () => {
    const post = { ...POST_DEFAULTS };
    applyScreenFlash(post, 0xffffff, 1, SCREEN_FLASH_MAX_REDUCED);
    expect(post.flash).toBe(SCREEN_FLASH_MAX_REDUCED);
    expect(SCREEN_FLASH_MAX_REDUCED).toBeLessThan(0.5);
    expect(LIGHTNING_POST_MAX).toBe(0.35);
    expect(LIGHTNING_POST_MAX_REDUCED).toBe(0.1);
  });
});
