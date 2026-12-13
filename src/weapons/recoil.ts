/**
 * Recoil pattern: how much each shot of a burst kicks the view. The amounts come from the weapon table;
 * the shape of a burst (strong first kicks, a muzzle that walks sideways and back) from RECOIL in
 * tuning.ts. The result goes to the player's recoil API.
 */
import { clamp01, lerp } from '../core/math';
import type { Rng, WeaponDef } from '../core/types';
import type { RecoilSpec } from './tuning';

export interface RecoilKick {
  /** Radians up. */
  pitch: number;
  /** Radians, signed with the player's yaw (positive turns the view LEFT). */
  yaw: number;
}

type RecoilDef = Pick<WeaponDef, 'recoilPitch' | 'recoilYaw' | 'recoilAdsMul'>;

export class RecoilPattern {
  /** Shots fired in the current burst. */
  index = 0;
  /** Seconds since the last shot. */
  idle = 0;

  reset(): void {
    this.index = 0;
    this.idle = 0;
  }

  update(dt: number, spec: RecoilSpec): void {
    this.idle += dt;
    if (this.idle >= spec.resetSeconds) this.index = 0;
  }

  /** Kick of the next shot into `out`; advances the burst. `ads` is 0 hip .. 1 aimed. */
  next(def: RecoilDef, spec: RecoilSpec, ads: number, rng: Rng, out: RecoilKick): RecoilKick {
    const i = this.index;
    const climb = spec.climb.length > 0 ? (spec.climb[Math.min(i, spec.climb.length - 1)] as number) : 1;
    let drift = 0;
    const n = spec.drift.length;
    if (n > 0) {
      const from = Math.min(Math.max(0, spec.loopFrom), n - 1);
      const at = i < n ? i : from + ((i - n) % (n - from));
      drift = spec.drift[at] as number;
    }
    const random = rng.range(-1, 1);
    const aimed = lerp(1, def.recoilAdsMul, clamp01(ads));
    out.pitch = def.recoilPitch * climb * aimed;
    // The pattern is written "positive = muzzle walks right"; the player's yaw is positive to the left.
    out.yaw = -def.recoilYaw * lerp(drift, random, clamp01(spec.jitter)) * aimed;
    this.index = i + 1;
    this.idle = 0;
    return out;
  }
}
