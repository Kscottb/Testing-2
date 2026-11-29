/**
 * Lightning reaction and the decay of the post impulses. Pure state (no three.js): the render system
 * reads the values every frame.
 */
import { clamp01, smoothstep } from '../core/math';
import type { PostFxParams } from '../core/types';

/** Length of one lightning reaction in seconds (contract: 0.25 s with 2-3 flickers). */
export const LIGHTNING_SECONDS = 0.25;
/** Length of the single soft swell that replaces the flicker under "reduce flashes". */
export const LIGHTNING_SOFT_SECONDS = 0.5;
/** Share of the boost that is left under "reduce flashes". */
export const LIGHTNING_REDUCED = 0.3;
/** Upper bounds of the post flash a lightning strike adds (contract). */
export const LIGHTNING_POST_MAX = 0.35;
export const LIGHTNING_POST_MAX_REDUCED = 0.1;
/** Upper bound of screenFlash under "reduce flashes". */
export const SCREEN_FLASH_MAX_REDUCED = 0.25;

/** [start seconds, amplitude] of every flicker; each one decays with FLICKER_TAU. */
const PATTERNS: readonly (readonly (readonly [number, number])[])[] = [
  [
    [0, 1],
    [0.085, 0.72],
    [0.165, 0.42],
  ],
  [
    [0, 1],
    [0.11, 0.62],
  ],
  [
    [0, 0.8],
    [0.05, 1],
    [0.15, 0.5],
  ],
];
const FLICKER_TAU = 0.026;

/** Brightness 0..1 of flicker pattern `pattern` at `t` seconds after the strike. */
export function flickerEnvelope(pattern: number, t: number): number {
  if (!(t >= 0) || t >= LIGHTNING_SECONDS) return 0;
  const list = PATTERNS[pattern % PATTERNS.length] as readonly (readonly [number, number])[];
  let v = 0;
  for (let i = 0; i < list.length; i++) {
    const flicker = list[i] as readonly [number, number];
    const age = t - flicker[0];
    if (age < 0) continue;
    const level = flicker[1] * Math.exp(-age / FLICKER_TAU);
    if (level > v) v = level;
  }
  return v * (1 - smoothstep(LIGHTNING_SECONDS - 0.04, LIGHTNING_SECONDS, t));
}

/** Seconds at which the soft swell is at its crest. */
const SOFT_CREST = 0.09;

/** The flicker-free swell used under "reduce flashes". */
export function softEnvelope(t: number): number {
  if (!(t >= 0) || t >= LIGHTNING_SOFT_SECONDS) return 0;
  return smoothstep(0, SOFT_CREST - 0.01, t) * (1 - smoothstep(SOFT_CREST + 0.01, LIGHTNING_SOFT_SECONDS, t));
}

export const FLICKER_PATTERNS = PATTERNS.length;

/** State of the lightning boost of the scene lights and the sky. */
export class LightningFlash {
  /** Current boost 0..1 (LightingState.flash). */
  value = 0;
  /** Unit direction toward the bolt; meaningless while `directional` is false. */
  dirX = 0;
  dirY = 1;
  dirZ = 0;
  /** False when the caller gave no direction: the whole sky answers. */
  directional = false;

  private strength = 0;
  private t = Infinity;
  private pattern = 0;
  private soft = false;
  /** The strike has not been drawn yet: the next update keeps it at its first sample. */
  private fresh = false;

  /**
   * Start a reaction. `pick` chooses the flicker pattern (0..1, from the cosmetic RNG). A strike weaker
   * than what is still showing is ignored. Returns whether it was taken.
   */
  trigger(intensity: number, reduce: boolean, pick: number, x = 0, y = 0, z = 0): boolean {
    const peak = clamp01(Number.isFinite(intensity) ? intensity : 0) * (reduce ? LIGHTNING_REDUCED : 1);
    if (peak <= 0) return false;
    if (this.value > peak) return false;
    const len = Math.hypot(x, y, z);
    this.directional = Number.isFinite(len) && len > 1e-4;
    if (this.directional) {
      this.dirX = x / len;
      this.dirY = y / len;
      this.dirZ = z / len;
    }
    if (reduce && this.soft && this.t !== Infinity) {
      // A strike during a running swell lifts it back to its crest: it never restarts from black
      // (a quick series of strikes must not turn into the flicker this mode exists to avoid).
      this.strength = Math.max(this.strength, peak);
      if (this.t > SOFT_CREST) this.t = SOFT_CREST;
    } else {
      this.strength = peak;
      this.t = 0;
      this.soft = reduce;
      this.pattern = Math.min(FLICKER_PATTERNS - 1, Math.floor(clamp01(pick) * FLICKER_PATTERNS));
      this.fresh = true;
    }
    this.value = this.sample();
    return true;
  }

  update(dt: number): void {
    if (this.t === Infinity) return;
    if (this.fresh) {
      this.fresh = false;
    } else if (dt > 0) {
      this.t += dt;
    }
    if (this.t >= (this.soft ? LIGHTNING_SOFT_SECONDS : LIGHTNING_SECONDS)) {
      this.cancel();
      return;
    }
    this.value = this.sample();
  }

  cancel(): void {
    this.t = Infinity;
    this.value = 0;
    this.strength = 0;
    this.fresh = false;
    this.directional = false;
  }

  private sample(): number {
    return this.strength * (this.soft ? softEnvelope(this.t) : flickerEnvelope(this.pattern, this.t));
  }
}

/** Impulse decay: a linear part (so it really reaches zero) plus a proportional part (fast start). */
export function decayImpulse(value: number, dt: number, linear: number, proportional: number): number {
  if (!(value > 0)) return 0;
  if (!(dt > 0)) return value > 1 ? 1 : value;
  const v = (value > 1 ? 1 : value) - (linear + proportional * value) * dt;
  return v > 0 ? v : 0;
}

export const POST_DEFAULTS: Readonly<PostFxParams> = {
  damageFlash: 0,
  shieldFlash: 0,
  flash: 0,
  flashColor: 0xffffff,
  chromaticBoost: 0,
  lowHealth: 0,
  overclock: 0,
  dashBlur: 0,
  adsVignette: 0,
  saturation: 1,
  exposure: 1,
};

/** Restore every reactive post input to its default. */
export function resetPost(post: PostFxParams): void {
  post.damageFlash = POST_DEFAULTS.damageFlash;
  post.shieldFlash = POST_DEFAULTS.shieldFlash;
  post.flash = POST_DEFAULTS.flash;
  post.flashColor = POST_DEFAULTS.flashColor;
  post.chromaticBoost = POST_DEFAULTS.chromaticBoost;
  post.lowHealth = POST_DEFAULTS.lowHealth;
  post.overclock = POST_DEFAULTS.overclock;
  post.dashBlur = POST_DEFAULTS.dashBlur;
  post.adsVignette = POST_DEFAULTS.adsVignette;
  post.saturation = POST_DEFAULTS.saturation;
  post.exposure = POST_DEFAULTS.exposure;
}

/** Let the four impulses fade by `dt` seconds of real time. */
export function decayPost(post: PostFxParams, dt: number): void {
  post.damageFlash = decayImpulse(post.damageFlash, dt, 0.55, 3.2);
  post.shieldFlash = decayImpulse(post.shieldFlash, dt, 0.8, 4.2);
  post.flash = decayImpulse(post.flash, dt, 0.9, 5.5);
  post.chromaticBoost = decayImpulse(post.chromaticBoost, dt, 0.7, 4);
}

/**
 * The "strongest wins" rule of screenFlash: applied only when `intensity` exceeds the flash that is
 * still showing, and then it also sets the colour. `cap` is the ceiling in force (reduce flashes).
 */
export function applyScreenFlash(post: PostFxParams, color: number, intensity: number, cap: number): boolean {
  const level = Math.min(clamp01(Number.isFinite(intensity) ? intensity : 0), cap);
  const showing = post.flash > 0 ? post.flash : 0;
  if (!(level > showing)) return false;
  post.flash = level;
  post.flashColor = (Number.isFinite(color) ? color : 0xffffff) & 0xffffff;
  return true;
}
