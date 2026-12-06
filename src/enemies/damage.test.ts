/**
 * Victim-side arithmetic of a hit (plug-in contract step 4): part multipliers, clamping, stun, knockback.
 */
import { describe, expect, it } from 'vitest';
import { KNOCKBACK_MAX } from '../core/constants';
import { makeDamageInfo } from '../core/make';
import type { DamageInfo } from '../core/types';
import { ENEMIES } from '../data/enemies';
import { addKnockback, baseDamage, clampDamage, isWeakHit, stunSeconds, STUN_MELEE_SECONDS, STUN_RAIL_SECONDS } from './damage';

function info(over: Partial<DamageInfo>): DamageInfo {
  return Object.assign(makeDamageInfo(), over);
}

describe('baseDamage', () => {
  const def = ENEMIES.bulwark; // weakMul 2.5, armorMul 0.5

  it('passes body hits through unchanged', () => {
    expect(baseDamage(def, info({ amount: 40 }))).toBe(40);
  });

  it('multiplies weak-point hits by weakMul and the attacker\'s crit scale', () => {
    expect(baseDamage(def, info({ amount: 40, part: 'weak' }))).toBe(100);
    expect(baseDamage(def, info({ amount: 40, part: 'weak', critScale: 1.5 }))).toBe(150);
  });

  it('gives splash damage no weak-point bonus', () => {
    const blast = info({ amount: 40, part: 'weak', splash: true, critScale: 3 });
    expect(isWeakHit(blast)).toBe(false);
    expect(baseDamage(def, blast)).toBe(40);
  });

  it('reduces armour hits and stops shield hits', () => {
    expect(baseDamage(def, info({ amount: 40, part: 'armor' }))).toBe(20);
    expect(baseDamage(def, info({ amount: 40, part: 'shield' }))).toBe(0);
  });

  it('treats broken amounts as no damage', () => {
    expect(baseDamage(def, info({ amount: Number.NaN }))).toBe(0);
    expect(baseDamage(def, info({ amount: -5 }))).toBe(0);
    expect(baseDamage(def, info({ amount: Number.POSITIVE_INFINITY }))).toBe(0);
  });
});

describe('clampDamage', () => {
  it('never exceeds the hp left and never goes below zero', () => {
    expect(clampDamage(30, 100)).toBe(30);
    expect(clampDamage(130, 100)).toBe(100);
    expect(clampDamage(-4, 100)).toBe(0);
    expect(clampDamage(Number.NaN, 100)).toBe(0);
  });
});

describe('stunSeconds', () => {
  it('stuns light frames on melee and rail hits only', () => {
    expect(stunSeconds(ENEMIES.skitter, 'melee')).toBe(STUN_MELEE_SECONDS);
    expect(stunSeconds(ENEMIES.skitter, 'rail')).toBe(STUN_RAIL_SECONDS);
    expect(stunSeconds(ENEMIES.skitter, 'bullet')).toBe(0);
    expect(stunSeconds(ENEMIES.skitter, 'explosion')).toBe(0);
  });

  it('includes mass 3 and spares anything heavier', () => {
    expect(ENEMIES.lancer.mass).toBe(3);
    expect(stunSeconds(ENEMIES.lancer, 'melee')).toBe(STUN_MELEE_SECONDS);
    expect(stunSeconds(ENEMIES.bulwark, 'melee')).toBe(0);
    expect(stunSeconds(ENEMIES.conductor, 'rail')).toBe(0);
  });
});

describe('addKnockback', () => {
  it('adds dir * knockback / mass', () => {
    const knock = { x: 0, y: 0, z: 0 };
    const hit = info({ knockback: 5 });
    hit.dir.set(1, 0, 0);
    addKnockback(knock, hit, 2.5);
    expect(knock.x).toBeCloseTo(2);
    addKnockback(knock, hit, 2.5);
    expect(knock.x).toBeCloseTo(4);
  });

  it('clamps the sum to KNOCKBACK_MAX', () => {
    const knock = { x: 0, y: 0, z: 0 };
    const hit = info({ knockback: 9 });
    hit.dir.set(0.6, 0, 0.8);
    for (let i = 0; i < 5; i++) addKnockback(knock, hit, 1);
    expect(Math.hypot(knock.x, knock.y, knock.z)).toBeCloseTo(KNOCKBACK_MAX);
    expect(knock.x / knock.z).toBeCloseTo(0.75);
  });

  it('ignores hits without impulse or with broken numbers', () => {
    const knock = { x: 1, y: 0, z: 0 };
    addKnockback(knock, info({ knockback: 0 }), 1);
    addKnockback(knock, info({ knockback: Number.NaN }), 1);
    const broken = info({ knockback: 4 });
    broken.dir.set(Number.NaN, 0, 0);
    addKnockback(knock, broken, 1);
    expect(knock).toEqual({ x: 1, y: 0, z: 0 });
  });
});
