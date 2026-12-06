/**
 * Small animation helpers shared by the kinds: the hit flash on the emissive accent, the hover bob, and
 * the ticker that paces stream effects.
 */
import { FX_STREAM_INTERVAL } from '../../core/constants';
import { TAU } from '../../core/math';

/**
 * A flash that jumps up when the machine is hit and decays within a few frames. Kinds add `level` to
 * the emissive intensity of their lights, so a hit reads on the accent colour, not as a white blob.
 */
export class HitFlash {
  /** 0 (none) .. 1 (just hit). */
  level = 0;

  reset(): void {
    this.level = 0;
  }

  hit(strength = 1): void {
    if (strength > this.level) this.level = strength;
  }

  /** Decay with `sharpness` 1/s (default: gone after about 0.2 s). Returns the level. */
  update(dt: number, sharpness = 14): number {
    this.level = this.level > 0.004 ? this.level * Math.exp(-sharpness * dt) : 0;
    return this.level;
  }
}

/**
 * Vertical offset of a hovering hull: a slow main swell plus a faster, weaker one so that it never
 * repeats visibly. `phase` (0..1, per actor) keeps a group from bobbing in step.
 */
export function hoverBob(time: number, phase: number, amplitude: number, hertz: number): number {
  const t = time * hertz + phase;
  return (Math.sin(t * TAU) + 0.35 * Math.sin((t * 2.31 + phase * 3.7) * TAU)) * amplitude;
}

/**
 * Paces a STREAM effect: FxSystem.spawn of a stream id is one short puff, and its owner repeats it
 * every FX_STREAM_INTERVAL seconds of its own clock while the state lasts.
 */
export class StreamTicker {
  private left = 0;

  /** The next due() fires at once. */
  reset(): void {
    this.left = 0;
  }

  /** Advance by `dt`; true when a puff is due (at most once per call, however long the step). */
  due(dt: number): boolean {
    this.left -= dt;
    if (this.left > 0) return false;
    this.left = this.left < -FX_STREAM_INTERVAL ? FX_STREAM_INTERVAL : this.left + FX_STREAM_INTERVAL;
    return true;
  }
}

/** A repeating countdown with a random pause between firings (idle chatter, step sounds). */
export class Cooldown {
  left = 0;

  reset(seconds = 0): void {
    this.left = seconds;
  }

  /** Advance by `dt`; true while the countdown is over (it stays over until reset). */
  ready(dt: number): boolean {
    if (this.left > 0) this.left -= dt;
    return this.left <= 0;
  }
}
