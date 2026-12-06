/**
 * Victim-side arithmetic of a hit on an enemy (plug-in contract, LIFE OF ONE ENEMY step 4): pure
 * functions, so the rules can be tested without a manager.
 */
import { KNOCKBACK_MAX } from '../core/constants';
import type { DamageInfo, DamageType, EnemyDef, Vec3Like } from '../core/types';

/** Stun only reaches frames of this mass or lighter. */
export const STUN_MAX_MASS = 3;
export const STUN_MELEE_SECONDS = 0.35;
export const STUN_RAIL_SECONDS = 0.2;

/** True when the hit struck a weak point and the crit multiplier applies (never for splash). */
export function isWeakHit(info: Readonly<DamageInfo>): boolean {
  return info.part === 'weak' && !info.splash;
}

/** Default hp damage of a hit, before the kind's filterDamage and before clamping to the hp left. */
export function baseDamage(def: Readonly<EnemyDef>, info: Readonly<DamageInfo>): number {
  const amount = info.amount;
  if (!(amount > 0) || !Number.isFinite(amount)) return 0;
  if (isWeakHit(info)) {
    const scale = Number.isFinite(info.critScale) ? info.critScale : 1;
    return amount * def.weakMul * scale;
  }
  if (info.part === 'armor') return amount * def.armorMul;
  if (info.part === 'shield') return 0;
  return amount;
}

/** Final hp damage: the (possibly filtered) amount clamped to [0, hp]; anything non-finite is 0. */
export function clampDamage(amount: number, hp: number): number {
  if (!(amount > 0) || !Number.isFinite(amount)) return 0;
  return amount < hp ? amount : hp;
}

/** Seconds of stun a hit of this type causes on this frame (0 = none). */
export function stunSeconds(def: Readonly<EnemyDef>, type: DamageType): number {
  if (def.mass > STUN_MAX_MASS) return 0;
  if (type === 'melee') return STUN_MELEE_SECONDS;
  if (type === 'rail') return STUN_RAIL_SECONDS;
  return 0;
}

/**
 * Add the knockback of one hit to an actor's knock velocity: info.dir * info.knockback / mass, the sum
 * clamped to KNOCKBACK_MAX. A hit without direction or with a broken number adds nothing.
 */
export function addKnockback(knock: Vec3Like, info: Readonly<DamageInfo>, mass: number): void {
  const k = info.knockback;
  if (!(k > 0) || !Number.isFinite(k) || !(mass > 0)) return;
  const d = info.dir;
  const scale = k / mass;
  const x = knock.x + d.x * scale;
  const y = knock.y + d.y * scale;
  const z = knock.z + d.z * scale;
  const len = Math.sqrt(x * x + y * y + z * z);
  if (!Number.isFinite(len)) return;
  const f = len > KNOCKBACK_MAX ? KNOCKBACK_MAX / len : 1;
  knock.x = x * f;
  knock.y = y * f;
  knock.z = z * f;
}
