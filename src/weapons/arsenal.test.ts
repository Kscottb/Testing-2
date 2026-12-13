import { describe, expect, it } from 'vitest';
import { box } from '../combat/testkit';
import { GRENADE, MELEE, WEAPONS } from '../data/weapons';
import { createWeaponsRig } from './testkit';
import type { WeaponsRig } from './testkit';
import { CHAIN, EXPLOSIVE_CRIT, GRENADE_THROW, SWITCH } from './tuning';

/** Unlock a weapon and wait until it is in the hands and ready. */
function equip(rig: WeaponsRig, id: 'breaker' | 'lance' | 'hornet'): void {
  rig.arsenal.unlock(id, true);
  rig.run(SWITCH.LOWER_SECONDS + WEAPONS[id].equipSeconds + 0.1);
  expect(rig.arsenal.switching).toBe(false);
}

describe('arsenal: state', () => {
  it('reset leaves only the rifle, full magazines, start reserves, two grenades and zero counters', () => {
    const rig = createWeaponsRig();
    rig.arsenal.unlock('hornet', true);
    rig.hold('fire');
    rig.run(1.5);
    rig.arsenal.reset();
    const { slots } = rig.arsenal;
    expect(Object.values(slots).filter((s) => s.unlocked).map((s) => s.id)).toEqual(['vector']);
    expect([slots.vector.mag, slots.vector.reserve]).toEqual([WEAPONS.vector.magSize, WEAPONS.vector.reserveStart]);
    expect(rig.arsenal.current.id).toBe('vector');
    expect(rig.arsenal.extras.grenades).toBe(GRENADE.startCount);
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([0, 0]);
    expect([rig.arsenal.switching, rig.arsenal.ads, slots.vector.reloading]).toEqual([false, 0, false]);
  });

  it('unlock emits once, is silent about sound and equips on request', () => {
    const rig = createWeaponsRig();
    const sounds = rig.base.audio.sounds.length;
    rig.arsenal.unlock('breaker', false);
    rig.arsenal.unlock('breaker', false);
    expect(rig.of('weapon:unlocked')).toEqual([{ weapon: 'breaker' }]);
    expect(rig.base.audio.sounds.length).toBe(sounds);
    expect(rig.arsenal.slots.breaker.mag).toBe(WEAPONS.breaker.magSize);
    expect(rig.arsenal.slots.breaker.reserve).toBe(WEAPONS.breaker.reserveStart);
    expect(rig.arsenal.current.id).toBe('vector');
    rig.arsenal.unlock('breaker', true);
    expect(rig.arsenal.current.id).toBe('breaker');
  });

  it('addAmmo, refill and grenades respect capacities', () => {
    const rig = createWeaponsRig();
    const v = rig.arsenal.slots.vector;
    expect(rig.arsenal.addAmmo('breaker', 10, false)).toBe(0);
    expect(rig.arsenal.addAmmo('vector', 0.25, true)).toBe(72);
    expect(rig.arsenal.addAmmo('all', 10000, false)).toBe(v.reserveMax - WEAPONS.vector.reserveStart - 72);
    expect(rig.arsenal.addAmmo('all', 1, false)).toBe(0);
    v.mag = 1;
    rig.arsenal.extras.grenades = 0;
    rig.ctx.mods.grenadeCapBonus = 1;
    expect(rig.arsenal.extras.addGrenades(1)).toBe(1);
    rig.arsenal.refill();
    expect([v.mag, v.reserve, rig.arsenal.extras.grenades]).toEqual([v.magSize, v.reserveMax, GRENADE.cap + 1]);
    expect(rig.arsenal.extras.addGrenades(5)).toBe(0);
  });

  it('writes its levels every update and hands them back when it stands down', () => {
    const rig = createWeaponsRig();
    rig.arsenal.unlock('lance', true);
    rig.run(1);
    rig.hold('ads');
    rig.run(0.5);
    expect(rig.arsenal.ads).toBe(1);
    expect(rig.player.ads).toEqual({ amount: 1, zoom: WEAPONS.lance.adsZoom, moveMul: WEAPONS.lance.adsMoveMul });
    expect(rig.player.speedMultipliers.weapon).toBe(WEAPONS.lance.moveMul);
    expect(rig.ctx.render.post.adsVignette).toBe(1);
    expect(rig.arsenal.spread).toBeLessThan(1e-4);
    rig.arsenal.standDown();
    expect(rig.player.ads).toEqual({ amount: 0, zoom: 1, moveMul: 1 });
    expect(rig.player.speedMultipliers.weapon).toBe(1);
    expect(rig.ctx.render.post.adsVignette).toBe(0);
    expect(rig.arsenal.ads).toBe(0);
  });

  it('does nothing while the player is dead', () => {
    const rig = createWeaponsRig();
    rig.base.player.alive = false;
    rig.hold('fire');
    rig.press('grenade');
    rig.press('melee');
    rig.run(1);
    expect(rig.events).toEqual([]);
    expect(rig.arsenal.ledger.shotsFired).toBe(0);
    expect(rig.base.combat.projectileCount).toBe(0);
  });

  it('lowers the weapon of a dead player and raises it again when he is back', () => {
    const rig = createWeaponsRig();
    rig.hold('ads');
    rig.run(0.4);
    rig.base.player.alive = false;
    rig.hold('fire');
    rig.run(0.5);
    expect(rig.arsenal.feed.lowered).toBe(1);
    expect(rig.player.ads).toEqual({ amount: 0, zoom: 1, moveMul: 1 });
    expect(rig.ctx.render.post.adsVignette).toBe(0);
    expect(rig.of('weapon:fired')).toEqual([]);
    rig.base.player.alive = true;
    rig.step(1 / 60);
    expect(rig.of('weapon:fired')).toEqual([]);
    rig.run(WEAPONS.vector.equipSeconds + 0.1);
    expect(rig.arsenal.feed.lowered).toBe(0);
    expect(rig.arsenal.switching).toBe(false);
    expect(rig.of('weapon:fired').length).toBeGreaterThan(0);
  });
});

describe('arsenal: firing', () => {
  it('rate of fire does not depend on the frame rate', () => {
    const counts: number[] = [];
    for (const dt of [1 / 30, 1 / 60, 1 / 120]) {
      const rig = createWeaponsRig();
      rig.hold('fire');
      rig.run(2.05, dt);
      counts.push(rig.of('weapon:fired').length);
      expect(rig.arsenal.ledger.shotsFired).toBe(counts[counts.length - 1]);
      expect(rig.arsenal.current.mag).toBe(WEAPONS.vector.magSize - counts[counts.length - 1]!);
    }
    // 720 rpm, a little over 2 s after the first shot: 25 rounds.
    expect(counts).toEqual([25, 25, 25]);
  });

  it('applies damage with falloff, modifiers and the attacker-side fields', () => {
    const rig = createWeaponsRig();
    const near = rig.enemy({ x: 0, y: 1.65, z: 30, radius: 1.2, hp: 1e6 });
    rig.press('fire');
    rig.step();
    expect(near.taken).toEqual([WEAPONS.vector.damage]);
    expect(near.lastInfo).toMatchObject({ type: 'bullet', faction: 'player', weapon: 'vector', critScale: 1, knockback: WEAPONS.vector.knockback });
    expect(near.lastInfo!.sourceId).toBe(rig.ctx.player.targetId);
    rig.ctx.mods.damageMul = 2;
    rig.ctx.mods.critDamageMul = 1.5;
    rig.run(0.2);
    rig.press('fire');
    rig.step();
    expect(near.taken[1]).toBeCloseTo(WEAPONS.vector.damage * 2, 6);
    expect(near.lastInfo!.critScale).toBeCloseTo(1.5, 6);
    near.center.z = near.spheres[0]!.center.z = -25;
    rig.run(0.5);
    rig.press('fire');
    rig.step();
    // Struck beyond 60 m: the far end of the falloff.
    expect(near.taken[2]).toBeCloseTo(WEAPONS.vector.damage * 2 * WEAPONS.vector.falloffMin, 5);
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([3, 3]);
  });

  it('counts a miss as a shot, plays the weapons half of the shot moment and marks the world', () => {
    const rig = createWeaponsRig([box(-5, 0, 20, 5, 5, 21)]);
    rig.press('fire');
    rig.step();
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([1, 0]);
    expect(rig.base.soundIds('vectorFire')).toHaveLength(1);
    expect(rig.base.fxIds('muzzleVector')).toHaveLength(1);
    expect(rig.base.fxIds('casingVector')).toHaveLength(1);
    expect(rig.base.fxIds('impactMetal')).toHaveLength(1);
    expect(rig.base.soundIds('impactMetal')).toHaveLength(1);
    expect(rig.base.fx.decals.map((d) => d.kind)).toEqual(['bulletHole']);
    expect(rig.fx.tracers).toBe(1);
    expect(rig.player.recoils).toHaveLength(1);
    expect(rig.player.shakes).toEqual([WEAPONS.vector.shake]);
    expect(rig.base.input.rumbles).toEqual([{ strength: WEAPONS.vector.shake * 1.5, seconds: 0.06 }]);
    expect(rig.base.fx.lights).toHaveLength(1);
    expect(rig.base.fxIds('hitEnemy')).toHaveLength(0);
    expect(rig.of('weapon:fired')).toEqual([{ weapon: 'vector', mag: WEAPONS.vector.magSize - 1, reserve: WEAPONS.vector.reserveStart }]);
  });

  it('fire rate follows the fire-rate modifier', () => {
    const rig = createWeaponsRig();
    rig.ctx.mods.fireRateMul = 2;
    rig.hold('fire');
    rig.run(1.03);
    expect(rig.of('weapon:fired').length).toBe(25);
  });

  it('the scattergun fires nine pellets as one pull', () => {
    const rig = createWeaponsRig();
    equip(rig, 'breaker');
    const wall = rig.enemy({ x: 0, y: 1.65, z: 36, radius: 2, hp: 1e6 });
    rig.hold('fire');
    rig.press('fire');
    rig.run(0.5);
    expect(wall.taken).toHaveLength(WEAPONS.breaker.pellets);
    expect(wall.lastInfo!.type).toBe('pellet');
    expect(rig.of('weapon:fired')).toHaveLength(1);
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([1, 1]);
    expect(rig.arsenal.current.mag).toBe(WEAPONS.breaker.magSize - 1);
    // Semi-automatic: holding does not repeat, the pump follows the shot.
    rig.run(1.5);
    expect(rig.of('weapon:fired')).toHaveLength(1);
    expect(rig.base.soundIds('breakerPump')).toHaveLength(1);
    expect(rig.base.fxIds('casingBreaker')).toHaveLength(1);
    expect(rig.arsenal.feed.cycles).toBe(1);
  });

  it('the rail rifle fires by itself when charged, pierces, and keeps the round when let go early', () => {
    const rig = createWeaponsRig([box(-5, 0, 0, 5, 5, 1)]);
    equip(rig, 'lance');
    const first = rig.enemy({ x: 0, y: 1.65, z: 30, radius: 1, hp: 1e6 });
    const second = rig.enemy({ x: 0, y: 1.65, z: 20, radius: 1, hp: 1e6 });
    rig.hold('fire');
    rig.run(WEAPONS.lance.chargeSeconds * 0.5);
    expect(rig.arsenal.current.charge).toBeGreaterThan(0.4);
    expect(rig.base.fxIds('lanceCharge').length).toBeGreaterThan(3);
    expect(rig.base.audio.loops.filter((l) => l.id === 'lanceChargeLoop' && l.active)).toHaveLength(1);
    rig.hold('fire', false);
    rig.step();
    expect(rig.of('weapon:fired')).toHaveLength(0);
    expect(rig.arsenal.current.mag).toBe(WEAPONS.lance.magSize);
    expect(rig.arsenal.current.charge).toBe(0);
    expect(rig.base.soundIds('lanceChargeCancel')).toHaveLength(1);
    expect(rig.base.audio.loops.filter((l) => l.active)).toHaveLength(0);

    rig.hold('fire');
    rig.run(WEAPONS.lance.chargeSeconds + 0.05);
    expect(rig.of('weapon:fired')).toHaveLength(1);
    expect(first.taken).toEqual([WEAPONS.lance.damage]);
    expect(second.taken).toEqual([WEAPONS.lance.damage]);
    expect(first.lastInfo).toMatchObject({ type: 'rail', weapon: 'lance', critScale: WEAPONS.lance.critScale });
    expect(rig.fx.beams).toBe(1);
    expect(rig.base.fxIds('lanceDischarge')).toHaveLength(1);
    expect(rig.base.fxIds('impactRail')).toHaveLength(1);
    expect(rig.base.fx.decals.map((d) => d.kind)).toEqual(['railBurn']);
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([1, 1]);
    expect(rig.arsenal.current.mag).toBe(WEAPONS.lance.magSize - 1);
    expect(rig.base.audio.loops.filter((l) => l.active)).toHaveLength(0);
  });

  it('a rail kill freezes the world for a moment', () => {
    const rig = createWeaponsRig();
    equip(rig, 'lance');
    rig.enemy({ x: 0, y: 1.65, z: 30, radius: 1, hp: 50 });
    rig.hold('fire');
    rig.run(WEAPONS.lance.chargeSeconds + 0.05);
    expect(rig.base.time.hitstops).toHaveLength(1);
  });

  it('rockets are projectile pulls settled by the confirmed hit', () => {
    const rig = createWeaponsRig();
    equip(rig, 'hornet');
    const target = rig.enemy({ x: 0, y: 1.65, z: 18, radius: 1, hp: 1e6 });
    rig.press('fire');
    rig.step();
    expect(rig.base.combat.projectileCount).toBe(1);
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([1, 0]);
    expect(rig.base.fxIds('hornetBackblast')).toHaveLength(1);
    rig.run(1);
    expect(target.taken[0]).toBe(WEAPONS.hornet.damage);
    expect(target.lastInfo!.weapon).toBe('hornet');
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([1, 1]);
    // A rocket into the void is a miss once its pull expires.
    target.alive = false;
    rig.base.combat.unregister(target.id);
    rig.player.aim.set(0, 1, 0);
    rig.press('fire');
    rig.run(11);
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([2, 1]);
    expect(rig.arsenal.ledger.openCount('hornet')).toBe(0);
  });

  it('a second run plays out exactly like the first', () => {
    const rig = createWeaponsRig();
    const play = (): number[] => {
      rig.ctx.rng.seed(77);
      rig.arsenal.reset();
      rig.player.recoils.length = 0;
      rig.hold('fire');
      rig.run(1);
      rig.hold('fire', false);
      rig.run(0.5);
      return [rig.arsenal.ledger.shotsFired, rig.arsenal.current.mag, ...rig.player.recoils.map((r) => r.yaw)];
    };
    const first = play();
    expect(play()).toEqual(first);
    expect(first[0]).toBe(12);
  });
});

describe('arsenal: ammo and reloads', () => {
  it('reloads on request, blocks the trigger meanwhile and announces both ends', () => {
    const rig = createWeaponsRig();
    rig.hold('fire');
    rig.run(0.5);
    rig.hold('fire', false);
    const fired = rig.of('weapon:fired').length;
    rig.press('reload');
    rig.step();
    expect(rig.arsenal.current.reloading).toBe(true);
    expect(rig.of('weapon:reloadStart')).toEqual([{ weapon: 'vector', seconds: WEAPONS.vector.reloadSeconds }]);
    rig.hold('fire');
    rig.run(WEAPONS.vector.reloadSeconds - 0.1);
    expect(rig.of('weapon:fired').length).toBe(fired);
    expect(rig.of('weapon:reloaded')).toEqual([{ weapon: 'vector', mag: WEAPONS.vector.magSize, reserve: WEAPONS.vector.reserveStart - fired }]);
    rig.run(0.3);
    expect(rig.arsenal.current.reloading).toBe(false);
    expect(rig.of('weapon:fired').length).toBeGreaterThan(fired);
    expect(rig.base.soundIds('vectorReload')).toEqual(['vectorReloadOut', 'vectorReloadIn', 'vectorReloadBolt']);
  });

  it('reloads by itself when the magazine runs dry and keeps firing while the trigger is held', () => {
    const rig = createWeaponsRig();
    rig.hold('fire');
    rig.run(3.2);
    expect(rig.of('weapon:fired').length).toBe(WEAPONS.vector.magSize);
    expect(rig.arsenal.current.reloading).toBe(true);
    expect(rig.of('weapon:empty')).toHaveLength(0);
    rig.run(WEAPONS.vector.reloadSeconds);
    expect(rig.of('weapon:fired').length).toBeGreaterThan(WEAPONS.vector.magSize);
  });

  it('clicks once per pull when there is nothing left at all', () => {
    const rig = createWeaponsRig();
    rig.arsenal.current.mag = 0;
    rig.arsenal.current.reserve = 0;
    rig.hold('fire');
    rig.press('fire');
    rig.run(1);
    expect(rig.of('weapon:empty')).toEqual([{ weapon: 'vector' }]);
    expect(rig.base.soundIds('vectorDry')).toHaveLength(1);
    rig.hold('fire', false);
    rig.step();
    rig.hold('fire');
    rig.press('fire');
    rig.run(0.5);
    expect(rig.of('weapon:empty')).toHaveLength(2);
    expect(rig.of('weapon:fired')).toHaveLength(0);
    expect(rig.arsenal.current.reloading).toBe(false);
  });

  it('switching cancels a reload; the shell-by-shell reload gives way to the trigger', () => {
    const rig = createWeaponsRig();
    rig.arsenal.unlock('breaker', false);
    rig.arsenal.current.mag = 5;
    rig.press('reload');
    rig.run(0.3);
    expect(rig.arsenal.current.reloading).toBe(true);
    rig.press('weapon2');
    rig.step();
    expect(rig.arsenal.current.id).toBe('breaker');
    expect(rig.arsenal.slots.vector.reloading).toBe(false);
    expect(rig.arsenal.slots.vector.mag).toBe(5);
    expect(rig.of('weapon:switched')).toEqual([{ weapon: 'breaker', prev: 'vector' }]);
    rig.run(1);

    const breaker = rig.arsenal.current;
    breaker.mag = 1;
    rig.press('reload');
    rig.run(WEAPONS.breaker.reloadSeconds * 2.6);
    expect(breaker.mag).toBe(3);
    expect(breaker.reloading).toBe(true);
    rig.press('fire');
    rig.run(0.3);
    expect(breaker.reloading).toBe(false);
    expect(rig.of('weapon:fired')).toHaveLength(1);
    expect(breaker.mag).toBe(2);
    expect(rig.of('weapon:reloaded')).toEqual([{ weapon: 'breaker', mag: 3, reserve: WEAPONS.breaker.reserveStart - 2 }]);
  });

  it('Overclock and the debug flag make firing free; grenades are free only with the flag', () => {
    const rig = createWeaponsRig();
    rig.player.overclock.active = true;
    rig.hold('fire');
    rig.run(0.5);
    rig.hold('fire', false);
    expect(rig.of('weapon:fired').length).toBeGreaterThan(4);
    expect(rig.arsenal.current.mag).toBe(WEAPONS.vector.magSize);
    rig.press('grenade');
    rig.run(1);
    expect(rig.arsenal.extras.grenades).toBe(GRENADE.startCount - 1);
    rig.player.overclock.active = false;
    rig.ctx.debug.infiniteAmmo = true;
    rig.press('grenade');
    rig.run(1);
    expect(rig.arsenal.extras.grenades).toBe(GRENADE.startCount - 1);
    rig.press('fire');
    rig.step();
    expect(rig.arsenal.current.mag).toBe(WEAPONS.vector.magSize);
  });
});

describe('arsenal: switching', () => {
  it('refuses locked and current weapons, lowers, raises and holds fire until the weapon is up', () => {
    const rig = createWeaponsRig();
    expect(rig.arsenal.switchTo('lance')).toBe(false);
    expect(rig.arsenal.switchTo('vector')).toBe(false);
    rig.press('weapon3');
    rig.step();
    expect(rig.arsenal.current.id).toBe('vector');
    rig.arsenal.unlock('breaker', false);
    rig.press('weaponNext');
    rig.hold('fire');
    rig.press('fire');
    rig.step();
    expect(rig.arsenal.current.id).toBe('breaker');
    expect(rig.arsenal.switching).toBe(true);
    expect(rig.arsenal.feed.shown).toBe('vector');
    rig.run(SWITCH.LOWER_SECONDS + 0.05);
    expect(rig.arsenal.feed.shown).toBe('breaker');
    expect(rig.of('weapon:fired')).toHaveLength(0);
    rig.run(WEAPONS.breaker.equipSeconds);
    expect(rig.arsenal.switching).toBe(false);
    rig.press('fire');
    rig.step();
    expect(rig.of('weapon:fired')).toHaveLength(1);
    rig.press('weaponPrev');
    rig.step();
    expect(rig.arsenal.current.id).toBe('vector');
  });

  it('a press just before the weapon is ready still fires (input buffer)', () => {
    const rig = createWeaponsRig();
    rig.arsenal.unlock('breaker', true);
    const ready = SWITCH.LOWER_SECONDS + WEAPONS.breaker.equipSeconds * SWITCH.READY_AT;
    rig.run(ready - 0.08);
    rig.press('fire');
    rig.run(0.2);
    expect(rig.of('weapon:fired')).toHaveLength(1);
  });
});

describe('arsenal: extras and perks', () => {
  it('melee strikes what is in the cone, lunges, freezes on the connect and is no shot', () => {
    const rig = createWeaponsRig();
    const victim = rig.enemy({ x: 0.3, y: 1.4, z: 38.4, radius: 0.5, hp: 1e6 });
    const behind = rig.enemy({ x: 0, y: 1.4, z: 42, radius: 0.5, hp: 1e6 });
    rig.press('melee');
    rig.run(0.2);
    expect(victim.taken).toEqual([MELEE.damage]);
    expect(victim.lastInfo).toMatchObject({ type: 'melee', weapon: 'melee', knockback: MELEE.knockback });
    expect(behind.taken).toEqual([]);
    expect(rig.of('weapon:melee')).toEqual([{ hit: true }]);
    expect(rig.player.impulses[0]!.length()).toBeCloseTo(MELEE.lunge, 5);
    expect(rig.base.time.hitstops).toHaveLength(1);
    expect(rig.arsenal.extras.meleeCooldown).toBeGreaterThan(0);
    expect(rig.arsenal.ledger.shotsFired).toBe(0);
    expect(rig.base.soundIds('melee')).toEqual(['meleeSwing', 'meleeHit']);
    rig.press('melee');
    rig.step();
    expect(rig.of('weapon:melee')).toHaveLength(1);
    rig.run(MELEE.cooldownSeconds);
    victim.alive = false;
    rig.press('melee');
    rig.run(0.2);
    expect(rig.of('weapon:melee')).toEqual([{ hit: true }, { hit: false }]);
    expect(rig.player.impulses[1]!.length()).toBeLessThan(MELEE.lunge * 0.5);
  });

  it('the grenade leaves a beat after the press, with the power modifier, and explodes on its fuse', () => {
    const rig = createWeaponsRig();
    rig.ctx.mods.grenadePowerMul = 1.5;
    const victim = rig.enemy({ x: 0, y: 1, z: 22, radius: 0.6, hp: 1e6 });
    rig.press('grenade');
    rig.run(GRENADE_THROW.RELEASE - 0.03);
    expect(rig.base.combat.projectileCount).toBe(0);
    expect(rig.arsenal.extras.grenades).toBe(GRENADE.startCount);
    rig.run(0.08);
    expect(rig.base.combat.projectileCount).toBe(1);
    expect(rig.of('weapon:grenade')).toEqual([{ left: GRENADE.startCount - 1 }]);
    rig.press('grenade');
    rig.step();
    expect(rig.of('weapon:grenade')).toHaveLength(1);
    rig.run(GRENADE.fuseSeconds + 0.5);
    expect(rig.base.combat.projectileCount).toBe(0);
    expect(victim.taken.length).toBe(1);
    expect(victim.lastInfo).toMatchObject({ weapon: 'grenade', splash: true });
    expect(victim.taken[0]!).toBeGreaterThan(GRENADE.damage * 0.3);
    expect(rig.arsenal.ledger.shotsFired).toBe(0);
  });

  it('chain lightning arcs once per pull from the primary target to 1 + stacks neighbours', () => {
    const rig = createWeaponsRig();
    rig.ctx.mods.chainLightning = 1;
    const primary = rig.enemy({ x: 0, y: 1.65, z: 34, radius: 1.5, hp: 1e6 });
    const near = rig.enemy({ x: 3, y: 1.65, z: 34, radius: 0.5, hp: 1e6 });
    const mid = rig.enemy({ x: -4, y: 1.65, z: 33, radius: 0.5, hp: 1e6 });
    const third = rig.enemy({ x: 0, y: 5.65, z: 30, radius: 0.5, hp: 1e6 });
    const far = rig.enemy({ x: 12, y: 1.65, z: 34, radius: 0.5, hp: 1e6 });
    equip(rig, 'breaker');
    rig.press('fire');
    rig.step();
    const total = primary.taken.reduce((a, b) => a + b, 0);
    expect(primary.taken).toHaveLength(WEAPONS.breaker.pellets);
    expect(near.taken).toHaveLength(1);
    expect(near.taken[0]).toBeCloseTo(total * CHAIN.DAMAGE_SHARE, 5);
    expect(near.lastInfo).toMatchObject({ type: 'chain', weapon: 'chainLightning', faction: 'player' });
    expect(mid.taken).toHaveLength(1);
    expect(third.taken).toHaveLength(0);
    expect(far.taken).toHaveLength(0);
    expect(rig.fx.bolts).toBe(2);
    expect(rig.base.fxIds('chainArc')).toHaveLength(2);
    expect(rig.base.soundIds('chainZap')).toHaveLength(1);
    // Arcs are no shots and never chain on.
    expect([rig.arsenal.ledger.shotsFired, rig.arsenal.ledger.shotsHit]).toEqual([1, 1]);
  });

  it('a direct rocket hit arcs on the next update; splash, melee, grenades and absorbed hits never do', () => {
    const rig = createWeaponsRig();
    rig.ctx.mods.chainLightning = 2;
    const primary = rig.enemy({ x: 0, y: 1.65, z: 30, radius: 0.5, hp: 1e6 });
    const other = rig.enemy({ x: 3, y: 1.65, z: 30, radius: 0.5, hp: 1e6 });
    const info = rig.base.info(100, { weapon: 'hornet' });
    rig.arsenal.enemyStruck(primary.id, primary.center, { ...info, splash: true }, 100);
    rig.arsenal.enemyStruck(primary.id, primary.center, { ...info, weapon: 'grenade' }, 100);
    rig.arsenal.enemyStruck(primary.id, primary.center, { ...info, weapon: 'melee' }, 100);
    rig.arsenal.enemyStruck(primary.id, primary.center, { ...info, weapon: 'vector' }, 100);
    // A rocket a shield swallowed whole starts nothing either.
    rig.arsenal.enemyStruck(primary.id, primary.center, info, 0);
    rig.step();
    expect(other.taken).toEqual([]);
    rig.arsenal.enemyStruck(primary.id, primary.center, info, 100);
    expect(other.taken).toEqual([]);
    rig.step();
    expect(other.taken).toEqual([100 * CHAIN.DAMAGE_SHARE]);
    expect(primary.taken).toEqual([]);
  });

  it('explosive crits blast around the victim without hurting the player', () => {
    const rig = createWeaponsRig();
    const bystander = rig.enemy({ x: 1.5, y: 1, z: 39, radius: 0.5, hp: 1e6 });
    rig.arsenal.critKill(rig.base.player.eye.clone().setY(1).setZ(39), 12345, 'vector');
    rig.step();
    expect(bystander.taken).toEqual([]);
    rig.ctx.mods.explosiveCrits = 2;
    rig.arsenal.critKill(rig.base.player.eye.clone().setY(1).setZ(39), 12345, 'explosiveCrit');
    rig.step();
    expect(bystander.taken).toEqual([]);
    rig.arsenal.critKill(rig.base.player.eye.clone().setY(1).setZ(39), 12345, 'vector');
    rig.step();
    expect(bystander.taken).toHaveLength(1);
    expect(bystander.taken[0]!).toBeGreaterThan(0);
    expect(bystander.taken[0]!).toBeLessThanOrEqual(EXPLOSIVE_CRIT.DAMAGE_PER_STACK * 2);
    expect(bystander.lastInfo).toMatchObject({ weapon: 'explosiveCrit', faction: 'player', splash: true });
    expect(rig.base.player.target.taken).toEqual([]);
  });

  it('bullet magnetism only helps while aim assist is on', () => {
    const rig = createWeaponsRig();
    // 0.6 m sphere whose edge is 0.1 m off the line of fire, 15 m away.
    const target = rig.enemy({ x: 0.7, y: 1.65, z: 25, radius: 0.6, hp: 1e6 });
    rig.hold('ads');
    rig.run(0.5);
    rig.press('fire');
    rig.step();
    expect(target.taken).toHaveLength(0);
    rig.input.aimAssist = true;
    rig.run(0.5);
    rig.press('fire');
    rig.step();
    expect(target.taken).toHaveLength(1);
  });
});
