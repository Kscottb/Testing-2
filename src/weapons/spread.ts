/**
 * Spread model: a resting cone that blooms with every shot and recovers over time, widened by moving and
 * by being airborne, tightened by crouching and aiming. Its half-angle is what shots are scattered in
 * and what the crosshair shows.
 */
import { PLAYER } from '../core/constants';
import { clamp, clamp01, damp, lerp } from '../core/math';
import type { WeaponDef } from '../core/types';
import { SPREAD_STANCE_SHARPNESS } from './tuning';

/** The shooter's state the spread reacts to. */
export interface Stance {
  /** 0 hip .. 1 fully aimed. */
  ads: number;
  /** Horizontal speed in m/s. */
  speed: number;
  airborne: boolean;
  crouched: boolean;
}

type SpreadDef = Pick<
  WeaponDef,
  | 'spreadMin'
  | 'spreadMax'
  | 'spreadPerShot'
  | 'spreadRecovery'
  | 'spreadAdsMul'
  | 'spreadMoveMul'
  | 'spreadAirMul'
  | 'spreadCrouchMul'
>;

/** The multiplier a stance puts on the cone (before smoothing). */
export function stanceMultiplier(def: SpreadDef, stance: Readonly<Stance>): number {
  let mul = lerp(1, def.spreadAdsMul, clamp01(stance.ads));
  mul *= lerp(1, def.spreadMoveMul, clamp01(stance.speed / PLAYER.WALK));
  if (stance.airborne) mul *= def.spreadAirMul;
  else if (stance.crouched) mul *= def.spreadCrouchMul;
  return mul > 0 ? mul : 0;
}

export class SpreadModel {
  /** Radians added by recent shots. */
  bloom = 0;
  /** Smoothed stance multiplier. */
  stance = 1;

  reset(): void {
    this.bloom = 0;
    this.stance = 1;
  }

  /** Recover the bloom and follow the stance. Safe for dt = 0. */
  update(dt: number, def: SpreadDef, stance: Readonly<Stance>): void {
    if (this.bloom > 0) this.bloom = Math.max(0, this.bloom - def.spreadRecovery * dt);
    this.stance = damp(this.stance, stanceMultiplier(def, stance), SPREAD_STANCE_SHARPNESS, dt);
  }

  /** One shot left the barrel. */
  kick(def: SpreadDef): void {
    this.bloom = Math.min(this.bloom + def.spreadPerShot, Math.max(0, def.spreadMax - def.spreadMin));
  }

  /** Current half-angle of the cone in radians. */
  halfAngle(def: SpreadDef): number {
    const cone = clamp(def.spreadMin + this.bloom, def.spreadMin, Math.max(def.spreadMin, def.spreadMax));
    const angle = cone * this.stance;
    return Number.isFinite(angle) && angle > 0 ? angle : 0;
  }
}
