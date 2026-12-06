import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PLAYER } from '../core/constants';
import { makeDamageInfo } from '../core/make';
import type { EnemyHandle, EventMap } from '../core/types';
import { createPlayerRig, payloadsOf } from './testkit';
import type { PlayerRig } from './testkit';
import { VITALS } from './tuning';

/** Emit a kill the way the enemy manager does. */
function kill(rig: PlayerRig, over: Partial<EventMap['enemy:killed']> = {}): void {
  rig.ctx.events.emit('enemy:killed', {
    enemy: { id: 77 } as EnemyHandle,
    type: 'skitter',
    position: new THREE.Vector3(0, 1, -5),
    info: makeDamageInfo(),
    weapon: 'vector',
    crit: false,
    byPlayer: true,
    score: 100,
    ...over,
  });
}

describe('damage', () => {
  it('takes the shield first, then health, and reports each share', () => {
    const rig = createPlayerRig();
    const first = rig.damage(60);
    expect(rig.player.shield).toBe(40);
    expect(rig.player.hp).toBe(100);
    expect(first).toMatchObject({ dealt: 60, shieldDamage: 60, healthDamage: 0, absorbed: true, part: 'shield', killed: false });

    const second = rig.damage(70);
    expect(rig.player.shield).toBe(0);
    expect(rig.player.hp).toBe(70);
    expect(second).toMatchObject({ dealt: 70, shieldDamage: 40, healthDamage: 30, absorbed: false, part: 'body', killed: false });

    const third = rig.damage(25);
    expect(rig.player.hp).toBe(45);
    expect(third).toMatchObject({ dealt: 25, shieldDamage: 0, healthDamage: 25 });

    const damaged = payloadsOf(rig, 'player:damaged');
    expect(damaged.map((d) => [d.amount, d.shieldDamage, d.healthDamage])).toEqual([
      [60, 60, 0],
      [70, 40, 30],
      [25, 0, 25],
    ]);
    // The shield broke exactly once, on the second hit.
    expect(payloadsOf(rig, 'player:shieldBroken').length).toBe(1);
    expect(rig.soundIds().filter((id) => id === 'shieldBreak').length).toBe(1);
    expect(rig.fxIds().filter((id) => id === 'shieldBreak').length).toBe(1);
  });

  it('applies the difficulty multiplier to enemy-faction damage only', () => {
    const rig = createPlayerRig();
    rig.mods.damageTakenMul = 0.5;
    rig.damage(40);
    expect(rig.player.shield).toBe(80);
    rig.damage(40, { faction: 'neutral', type: 'fall' });
    expect(rig.player.shield).toBe(40);
    rig.damage(10, { faction: 'player' });
    expect(rig.player.shield).toBe(30);
    rig.mods.damageTakenMul = 1.5;
    rig.damage(20);
    expect(rig.player.shield).toBe(0);
  });

  it('kills when health runs out: event, dead target, nothing afterwards', () => {
    const rig = createPlayerRig();
    const target = rig.targets.get(rig.player.targetId);
    expect(target?.alive).toBe(true);
    const result = rig.damage(100000);
    expect(result.killed).toBe(true);
    expect(result).toMatchObject({ shieldDamage: 100, healthDamage: 100, dealt: 200 });
    expect(rig.player.alive).toBe(false);
    expect(rig.player.hp).toBe(0);
    expect(target?.alive).toBe(false);
    expect(payloadsOf(rig, 'player:died').length).toBe(1);
    expect(rig.soundIds()).toContain('death');

    // Dead: more damage, healing and input do nothing.
    rig.clearLog();
    expect(rig.damage(50)).toMatchObject({ dealt: 0, absorbed: true, killed: false });
    expect(rig.player.heal(50)).toBe(0);
    expect(rig.player.addShield(50)).toBe(0);
    rig.move(0, 1);
    rig.press('jump');
    rig.press('dash');
    rig.run(1);
    expect(rig.player.position.z).toBe(0);
    expect(rig.eventNames()).toEqual([]);
    // The slump: the camera sinks toward the floor and rolls over.
    expect(rig.ctx.camera.position.y).toBeLessThan(0.6);
    expect(Math.abs(rig.ctx.camera.rotation.z)).toBeGreaterThan(0.3);
  });

  it('is lethal right after a fresh start (no spawn protection)', () => {
    const rig = createPlayerRig();
    rig.run(0.2);
    rig.damage(100000);
    expect(rig.player.alive).toBe(false);
  });

  it('reports where the damage came from, relative to the view', () => {
    const rig = createPlayerRig();
    // The player looks down -Z. An attacker on his left (-X) shoots along +X.
    rig.damage(5, { dir: new THREE.Vector3(1, 0, 0) });
    // From behind (+Z side): the shot travels along -Z.
    rig.damage(5, { dir: new THREE.Vector3(0, -0.5, -1).normalize() });
    // From the right.
    rig.damage(5, { dir: new THREE.Vector3(-1, 0, 0) });
    // Unknown direction.
    rig.damage(5, { dir: new THREE.Vector3(0, 0, 0) });
    // After turning left by 90 degrees (looking down -X) an attacker on the +Z side is on the left.
    rig.player.setLook(Math.PI / 2, 0);
    rig.damage(5, { dir: new THREE.Vector3(0, 0, -1) });
    const d = payloadsOf(rig, 'player:damaged');
    expect([d[0]?.dirX, d[0]?.dirZ]).toEqual([-1, -0]);
    expect(d[0]?.angle).toBeCloseTo(Math.PI / 2, 6);
    expect(Math.abs(d[1]?.angle ?? 0)).toBeCloseTo(Math.PI, 6);
    expect(d[1]?.dirZ).toBeCloseTo(1, 6);
    expect(d[2]?.angle).toBeCloseTo(-Math.PI / 2, 6);
    expect([d[3]?.dirX, d[3]?.dirZ, d[3]?.angle]).toEqual([0, 0, 0]);
    expect(d[4]?.angle).toBeCloseTo(Math.PI / 2, 6);
  });

  it('knocks the player back by knockback / MASS along the hit', () => {
    const rig = createPlayerRig();
    rig.run(0.2);
    rig.damage(5, { dir: new THREE.Vector3(1, 0, 0), knockback: 8 });
    expect(rig.player.velocity.x).toBeCloseTo(8 / PLAYER.MASS, 6);
    rig.run(1);
    expect(rig.player.position.x).toBeGreaterThan(0.2);
    // A pure shove pushes too; an absorbed hit does not.
    const x = rig.player.position.x;
    rig.damage(0, { dir: new THREE.Vector3(1, 0, 0), knockback: 8 });
    rig.run(1);
    expect(rig.player.position.x).toBeGreaterThan(x + 0.2);
    rig.debug.god = true;
    const x2 = rig.player.position.x;
    rig.damage(10, { dir: new THREE.Vector3(1, 0, 0), knockback: 8 });
    rig.run(1);
    expect(rig.player.position.x).toBe(x2);
  });

  it('owns the whole feedback of a hit, and none of it for silent damage', () => {
    const rig = createPlayerRig();
    const point = new THREE.Vector3(0.1, 1.4, -0.4);
    rig.damage(30, { point });
    expect(rig.fx).toEqual([{ id: 'hitPlayerShield', x: 0.1, y: 1.4, z: -0.4, clock: 'player', scale: 1 }]);
    expect(rig.soundIds()).toEqual(['hurtShield']);
    expect(rig.post.shieldFlash).toBeGreaterThan(0.5);
    expect(rig.post.damageFlash).toBe(0);
    expect(rig.input.rumbles).toEqual([{ strength: 0.3 + 30 / 60, seconds: 0.15 }]);

    rig.clearLog();
    rig.damage(100, { point });
    expect(rig.fxIds()).toEqual(['hitPlayer', 'shieldBreak']);
    expect(rig.soundIds()).toEqual(['hurt', 'shieldBreak']);
    expect(rig.post.damageFlash).toBeGreaterThan(0.9);
    expect(rig.post.chromaticBoost).toBeGreaterThan(0.2);

    rig.clearLog();
    rig.post.damageFlash = 0;
    rig.damage(10, { silent: true });
    expect(rig.fx).toEqual([]);
    expect(rig.sounds).toEqual([]);
    expect(rig.input.rumbles).toEqual([]);
    expect(rig.post.damageFlash).toBe(0);
    // State events are still emitted: the HUD must follow.
    expect(rig.eventNames()).toEqual(['player:damaged']);
    expect(rig.player.hp).toBe(60);
  });

  it('plays one hurt sound for a burst of pellets in the same instant', () => {
    const rig = createPlayerRig();
    for (let i = 0; i < 9; i++) rig.damage(4);
    expect(rig.soundIds()).toEqual(['hurtShield']);
    expect(payloadsOf(rig, 'player:damaged').length).toBe(9);
  });

  it('shakes the camera on a hit, scaled by the screen-shake setting, and never moves the aim', () => {
    const rig = createPlayerRig();
    rig.run(0.2);
    const origin = new THREE.Vector3();
    const dir = new THREE.Vector3();
    rig.damage(40, { dir: new THREE.Vector3(1, 0, 0) });
    rig.step();
    rig.player.getAimRay(origin, dir);
    expect(dir.x).toBeCloseTo(0, 9);
    expect(dir.y).toBeCloseTo(0, 9);
    expect(dir.z).toBeCloseTo(-1, 9);
    const cam = rig.ctx.camera;
    // Hit from the left: the head is thrown to the right (negative roll).
    expect(cam.rotation.z).toBeLessThan(-0.005);
    expect(Math.abs(cam.rotation.y) + Math.abs(cam.rotation.x)).toBeGreaterThan(1e-4);

    const calm = createPlayerRig();
    calm.settings.screenShake = 0;
    calm.run(0.2);
    calm.damage(40, { dir: new THREE.Vector3(1, 0, 0) });
    calm.player.addShake(1);
    calm.step();
    expect(calm.ctx.camera.rotation.z).toBeCloseTo(0, 9);
    expect(calm.ctx.camera.rotation.y).toBeCloseTo(0, 9);
  });
});

describe('invulnerability', () => {
  it('absorbs everything in god mode', () => {
    const rig = createPlayerRig();
    rig.debug.god = true;
    expect(rig.player.invulnerable).toBe(true);
    expect(rig.damage(500)).toMatchObject({ dealt: 0, absorbed: true });
    expect(rig.player.shield).toBe(100);
    expect(rig.eventNames()).toEqual([]);
    expect(rig.fx).toEqual([]);
    expect(rig.sounds).toEqual([]);
  });

  it('absorbs everything outside the playing mode', () => {
    const rig = createPlayerRig();
    for (const mode of ['paused', 'victory', 'gameover', 'menu'] as const) {
      rig.game.mode = mode;
      expect(rig.damage(500)).toMatchObject({ dealt: 0, absorbed: true });
    }
    expect(rig.player.hp).toBe(100);
    expect(rig.player.shield).toBe(100);
  });

  it('absorbs everything from boss:defeated until the next reset, whatever the source', () => {
    const rig = createPlayerRig();
    rig.ctx.events.emit('boss:defeated', {
      boss: {} as EventMap['boss:defeated']['boss'],
      position: new THREE.Vector3(),
      sequenceSeconds: 4,
    });
    expect(rig.player.invulnerable).toBe(true);
    expect(rig.damage(100000)).toMatchObject({ dealt: 0, absorbed: true });
    expect(rig.damage(100000, { faction: 'neutral', type: 'fall', weapon: 'world' })).toMatchObject({ dealt: 0 });
    rig.run(10);
    rig.damage(100000);
    expect(rig.player.alive).toBe(true);
    rig.reset();
    expect(rig.player.invulnerable).toBe(false);
    rig.damage(100000);
    expect(rig.player.alive).toBe(false);
  });
});

describe('shield regeneration', () => {
  it('starts after the delay, refills at the regen rate and announces both ends', () => {
    const rig = createPlayerRig();
    rig.damage(80);
    rig.clearLog();
    rig.run(PLAYER.SHIELD_DELAY - 0.1);
    expect(rig.player.shield).toBe(20);
    expect(rig.soundIds()).toEqual([]);
    rig.run(0.2);
    expect(rig.soundIds()).toEqual(['shieldRechargeStart']);
    rig.run(1);
    // About 1.1 s of regeneration at 25 per second.
    expect(rig.player.shield).toBeGreaterThan(20 + 25 * 1.0);
    expect(rig.player.shield).toBeLessThan(20 + 25 * 1.2);
    rig.run(2.5);
    expect(rig.player.shield).toBe(100);
    expect(rig.soundIds()).toEqual(['shieldRechargeStart', 'shieldRechargeFull']);
    expect(rig.fxIds()).toEqual(['shieldRecharge']);
    expect(payloadsOf(rig, 'player:shieldRecharged').length).toBe(1);
    // Passive regeneration is not a heal event.
    expect(payloadsOf(rig, 'player:healed').length).toBe(0);
  });

  it('restarts the delay on every hit', () => {
    const rig = createPlayerRig();
    rig.damage(50);
    rig.run(3);
    rig.damage(10);
    rig.run(3);
    expect(rig.player.shield).toBe(40);
    rig.run(1.5);
    expect(rig.player.shield).toBeGreaterThan(40);
  });

  it('follows the perk modifiers read live', () => {
    const rig = createPlayerRig();
    rig.mods.shieldDelayMul = 0.5;
    rig.mods.shieldRegenMul = 2;
    rig.damage(100);
    rig.run(PLAYER.SHIELD_DELAY * 0.5 - 0.05);
    expect(rig.player.shield).toBe(0);
    rig.run(1.05);
    expect(rig.player.shield).toBeGreaterThan(45);
    expect(rig.player.shield).toBeLessThan(55);
    // A larger shield from a perk regenerates up to the new maximum.
    rig.mods.maxShieldBonus = 25;
    rig.run(3);
    expect(rig.player.maxShield).toBe(125);
    expect(rig.player.shield).toBe(125);
  });

  it('does not run while paused', () => {
    const rig = createPlayerRig();
    rig.damage(80);
    rig.setMode('paused');
    rig.run(10);
    expect(rig.player.shield).toBe(20);
    rig.setMode('playing');
    rig.run(PLAYER.SHIELD_DELAY + 1);
    expect(rig.player.shield).toBeGreaterThan(20);
  });
});

describe('last stand', () => {
  it('survives one lethal hit with 1 hp, a full shield and two seconds of grace', () => {
    const rig = createPlayerRig();
    rig.mods.lastStand = 1;
    expect(rig.player.lastStandCharges).toBe(1);
    rig.damage(150);
    rig.clearLog();
    const result = rig.damage(100000);
    expect(result.killed).toBe(false);
    expect(rig.player.alive).toBe(true);
    expect(rig.player.hp).toBe(1);
    expect(rig.player.shield).toBe(100);
    expect(rig.player.lastStandCharges).toBe(0);
    expect(rig.player.invulnerable).toBe(true);
    expect(rig.fxIds()).toContain('lastStand');
    expect(rig.soundIds()).toContain('lastStand');
    expect(payloadsOf(rig, 'player:died').length).toBe(0);
    // Health dropped from 50 to 1.
    expect(payloadsOf(rig, 'player:damaged')[0]?.healthDamage).toBe(49);

    // Grace: hits are absorbed for 2 seconds.
    rig.run(VITALS.LAST_STAND_GRACE - 0.1);
    expect(rig.damage(100000).absorbed).toBe(true);
    expect(rig.player.alive).toBe(true);
    rig.run(0.2);
    expect(rig.player.invulnerable).toBe(false);
    // The charge is spent: the next lethal hit kills.
    rig.damage(100000);
    expect(rig.player.alive).toBe(false);
    expect(payloadsOf(rig, 'player:died').length).toBe(1);
  });

  it('counts used charges per run and gets them back on reset', () => {
    const rig = createPlayerRig();
    rig.mods.lastStand = 2;
    rig.damage(100000);
    expect(rig.player.lastStandCharges).toBe(1);
    rig.run(VITALS.LAST_STAND_GRACE + 0.1);
    rig.damage(100000);
    expect(rig.player.lastStandCharges).toBe(0);
    expect(rig.player.alive).toBe(true);
    rig.reset();
    rig.mods.lastStand = 2;
    expect(rig.player.lastStandCharges).toBe(2);
  });
});

describe('healing', () => {
  it('restores health up to the maximum and reports what it restored', () => {
    const rig = createPlayerRig();
    rig.damage(160);
    rig.clearLog();
    expect(rig.player.heal(25)).toBe(25);
    expect(rig.player.hp).toBe(65);
    expect(rig.fxIds()).toEqual(['healPulse']);
    expect(payloadsOf(rig, 'player:healed')).toEqual([{ amount: 25, kind: 'health' }]);
    expect(rig.player.heal(Infinity)).toBe(35);
    expect(rig.player.hp).toBe(100);
    rig.clearLog();
    expect(rig.player.heal(10)).toBe(0);
    expect(rig.player.heal(-5)).toBe(0);
    expect(rig.player.heal(NaN)).toBe(0);
    expect(rig.eventNames()).toEqual([]);
    expect(rig.fx).toEqual([]);

    expect(rig.player.addShield(30)).toBe(30);
    expect(rig.player.addShield(1000)).toBe(70);
    expect(payloadsOf(rig, 'player:healed')).toEqual([
      { amount: 30, kind: 'shield' },
      { amount: 70, kind: 'shield' },
    ]);
    // Larger pools from perks.
    rig.mods.maxHealthBonus = 25;
    expect(rig.player.maxHp).toBe(125);
    expect(rig.player.heal(Infinity)).toBe(25);
  });

  it('steals life on a kill credited to the player', () => {
    const rig = createPlayerRig();
    rig.mods.lifeOnKill = 6;
    rig.damage(150);
    rig.clearLog();
    kill(rig);
    expect(rig.player.hp).toBe(56);
    expect(rig.fxIds()).toEqual(['lifeSteal']);
    expect(rig.soundIds()).toEqual(['lifeSteal']);
    expect(payloadsOf(rig, 'player:healed')).toEqual([{ amount: 6, kind: 'health' }]);
    // Not for kills the player gets no credit for.
    kill(rig, { byPlayer: false });
    expect(rig.player.hp).toBe(56);
  });
});

describe('low health', () => {
  it('announces the crossing in both directions and drives the post level, the muffle and the heartbeat', () => {
    const rig = createPlayerRig();
    rig.damage(165);
    rig.run(0.5);
    expect(payloadsOf(rig, 'player:lowHealth')).toEqual([]);
    expect(rig.post.lowHealth).toBe(0);
    expect(rig.audio.muffleWrites.every((m) => m === 0)).toBe(true);

    rig.damage(10);
    expect(payloadsOf(rig, 'player:lowHealth')).toEqual([{ active: true }]);
    expect(rig.soundIds()).toContain('lowHealthWarning');
    rig.run(1);
    expect(rig.post.lowHealth).toBeGreaterThanOrEqual(VITALS.LOW_LEVEL_MIN);
    expect(rig.audio.muffle).toBeGreaterThan(0.1);
    const heart = rig.loops.filter((l) => l.id === 'heartbeatLoop');
    expect(heart.length).toBe(1);
    expect(heart[0]?.active).toBe(true);

    // Deeper is stronger.
    const level = rig.post.lowHealth;
    rig.damage(20);
    rig.run(1);
    expect(rig.post.lowHealth).toBeGreaterThan(level);
    expect(payloadsOf(rig, 'player:lowHealth').length).toBe(1);

    rig.player.heal(60);
    expect(payloadsOf(rig, 'player:lowHealth')).toEqual([{ active: true }, { active: false }]);
    rig.audio.muffleWrites.length = 0;
    rig.run(3);
    expect(rig.post.lowHealth).toBe(0);
    expect(rig.audio.muffle).toBe(0);
    expect(heart[0]?.active).toBe(false);
    // The default is written once when the effect ends, then the level is left alone.
    expect(rig.audio.muffleWrites.filter((m) => m === 0).length).toBe(1);
    rig.post.lowHealth = 0.123;
    rig.run(0.5);
    expect(rig.post.lowHealth).toBe(0.123);
  });

  it('waits with the heartbeat until audio is unlocked', () => {
    const rig = createPlayerRig();
    rig.audio.unlocked = false;
    rig.damage(180);
    rig.run(0.5);
    expect(rig.loops.length).toBe(0);
    rig.audio.unlocked = true;
    rig.run(0.1);
    expect(rig.loops.map((l) => l.id)).toEqual(['heartbeatLoop']);
  });

  it('muffles the world for a moment after a close blast', () => {
    const rig = createPlayerRig();
    rig.damage(40, { splash: true, type: 'explosion' });
    rig.run(0.2);
    expect(rig.audio.muffle).toBeGreaterThan(0.3);
    rig.run(3);
    expect(rig.audio.muffle).toBe(0);
  });
});
