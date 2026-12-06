/**
 * The three basic kinds inside the real manager (real nav grid and collision, recording feedback):
 * state transitions, leap ballistics, the tick's blast and credit rules, the riveter's burst and tokens.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { EnemyType } from '../core/types';
import { ENEMIES } from '../data/enemies';
import type { ManagedActor } from './actor';
import type { RiveterBehavior } from './kinds/riveter';
import type { SkitterBehavior } from './kinds/skitter';
import type { TickBehavior } from './kinds/tick';
import { errorAtDistance } from './shared/aim';
import { leapApex, leapHeight } from './shared/ballistics';
import { createEnemyRig } from './testkit';
import type { EnemyRig, RigEvent } from './testkit';

const STEP = 1 / 60;

const skitterOf = (actor: ManagedActor): SkitterBehavior => actor.behavior as SkitterBehavior;
const tickOf = (actor: ManagedActor): TickBehavior => actor.behavior as TickBehavior;
const riveterOf = (actor: ManagedActor): RiveterBehavior => actor.behavior as RiveterBehavior;

const killedOf = (rig: EnemyRig, id: number): RigEvent[] => rig.events.filter((e) => e.name === 'enemy:killed' && e.id === id);
const distanceToPlayer = (rig: EnemyRig, actor: ManagedActor): number =>
  Math.hypot(actor.position.x - rig.player.position.x, actor.position.z - rig.player.position.z);
const meshCount = (actor: ManagedActor): number => {
  let n = 0;
  actor.root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) n++;
  });
  return n;
};

/** A wall of full height across x = 10..11 (the player stands at x = 0.5). */
const WALL = { minX: 10, minY: 0, minZ: -8, maxX: 11, maxY: 4, maxZ: 8 };

describe('every basic kind', () => {
  const TYPES: readonly EnemyType[] = ['skitter', 'tick', 'riveter'];

  it('stays inside the render budget, brings no lights, and its hull casts a shadow', () => {
    const rig = createEnemyRig();
    for (const type of TYPES) {
      const actor = rig.spawn(type, 12, 3, { instant: true })!;
      expect(meshCount(actor), type).toBeGreaterThan(0);
      expect(meshCount(actor), type).toBeLessThanOrEqual(8);
      let casters = 0;
      actor.root.traverse((o) => {
        expect((o as THREE.Light).isLight, type).not.toBe(true);
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const lit = (mesh.material as THREE.Material).type === 'MeshStandardMaterial';
        if (mesh.castShadow) casters++;
        // Glowing parts are light, not matter: they never cast.
        if (!lit) expect(mesh.castShadow, type).toBe(false);
        expect(mesh.geometry.getAttribute('position').count, type).toBeGreaterThan(0);
      });
      expect(casters, type).toBeGreaterThanOrEqual(1);
      rig.enemies.kill(actor.id, { silent: true });
    }
  });

  it('is completely posed by onSpawn and animate alone (frozen AI)', () => {
    const rig = createEnemyRig();
    rig.debug.freezeAi = true;
    for (const type of TYPES) {
      const actor = rig.spawn(type, 9, -4, { instant: true })!;
      const check = (): void => {
        expect(actor.root.position.x, type).toBeCloseTo(9);
        expect(actor.root.position.z, type).toBeCloseTo(-4);
        expect(actor.aimPoint.y, type).toBeGreaterThan(0.2);
        expect(actor.aimPoint.y, type).toBeLessThan(2);
        expect(actor.spheres.length, type).toBeGreaterThanOrEqual(1);
        for (const sphere of actor.spheres) {
          expect(sphere.radius).toBeGreaterThan(0.1);
          expect(sphere.center.distanceTo(actor.aimPoint), type).toBeLessThan(1.2);
        }
      };
      check();
      rig.run(0.5);
      check();
      expect(actor.velocity.length(), type).toBe(0);
      expect(distanceToPlayer(rig, actor), type).toBeCloseTo(Math.hypot(8.5, 4.5), 3);
      rig.enemies.kill(actor.id, { silent: true });
    }
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.combat.projectiles).toHaveLength(0);
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.game.errors).toEqual([]);
  });

  it('never emits bus events, screen flashes or sky flashes of its own', () => {
    const rig = createEnemyRig();
    rig.spawn('skitter', 14, 2, { instant: true });
    rig.spawn('tick', 16, -3, { instant: true });
    rig.spawn('riveter', 18, 6, { instant: true });
    rig.run(6);
    // Whatever the three did, only the manager talked on the bus, and nobody touched the sky.
    expect(rig.render.flashes).toHaveLength(0);
    expect(rig.fx.bolts).toHaveLength(0);
    for (const e of rig.events) expect(['enemy:spawned', 'enemy:damaged', 'enemy:killed']).toContain(e.name);
    expect(rig.game.errors).toEqual([]);
  });

  it('plays its death sound without an owner and everything before it with one', () => {
    const rig = createEnemyRig();
    for (const type of TYPES) {
      const actor = rig.spawn(type, 14, 5, { instant: true })!;
      const id = actor.id;
      rig.run(0.3);
      rig.hit(id, 1);
      rig.hit(id, 1e6);
      const mine = rig.audio.sounds.filter((s) => s.id.startsWith(type));
      const death = mine.filter((s) => s.id === `${type}Death`);
      expect(death, type).toHaveLength(1);
      expect(death[0]?.owner, type).toBe(0);
      for (const s of mine) if (s.id !== `${type}Death` && s.id !== `${type}Attack`) expect(s.owner, s.id).toBe(id);
      expect(rig.fxIds('death'), type).toContain(`death${type[0]!.toUpperCase()}${type.slice(1)}`);
      // No corpse: the death effect is the whole show.
      expect(rig.enemies.list).toHaveLength(0);
      for (const loop of rig.audio.loops) expect(loop.active, loop.id).toBe(false);
    }
  });
});

describe('skitter', () => {
  const def = ENEMIES.skitter;
  const setup = (x = 20.5, z = 0.5, boxes: (typeof WALL)[] = []) => {
    const rig = createEnemyRig({ boxes });
    const actor = rig.spawn('skitter', x, z, { instant: true })!;
    return { rig, actor, ai: skitterOf(actor), id: actor.id };
  };

  it('has a body and a weak eye in front of it', () => {
    const { rig, actor } = setup();
    expect(meshCount(actor)).toBe(7);
    const weak = actor.spheres.filter((s) => s.part === 'weak');
    expect(actor.spheres).toHaveLength(2);
    expect(weak).toHaveLength(1);
    // It faces the player at -X: the eye is on that side of the body.
    expect(weak[0]!.center.x).toBeLessThan(actor.position.x - 0.3);
    const crit = rig.hit(actor.id, 10, { part: 'weak' });
    expect(crit).toMatchObject({ dealt: 10 * def.weakMul, crit: true });
  });

  it('chases along the flow field at its own speed', () => {
    const { rig, actor, ai } = setup(30.5, 0.5);
    const start = distanceToPlayer(rig, actor);
    rig.run(1.5);
    expect(ai.state).toBe('chase');
    const covered = start - distanceToPlayer(rig, actor);
    expect(covered).toBeGreaterThan(def.speed * 0.9);
    expect(covered).toBeLessThan(def.speed * 1.1 * 1.5);
    expect(Math.hypot(actor.velocity.x, actor.velocity.z)).toBeLessThan(def.speed * 1.1);
    expect(actor.position.y).toBeCloseTo(0, 3);
    expect(rig.sounds('skitterStep').length + rig.sounds('skitterIdle').length).toBeGreaterThanOrEqual(0);
  });

  it('crouches, leaps on a solved arc, bites once on contact and recovers', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'crouch', 8)).toBe(true);
    expect(rig.sounds('skitterTelegraph')).toHaveLength(1);
    const range = distanceToPlayer(rig, actor);
    expect(range).toBeLessThanOrEqual(def.tuning.leapRange! + 0.2);
    expect(range).toBeGreaterThan(2.4);
    expect(rig.player.taken).toHaveLength(0);

    // The telegraph lasts as long as the table says.
    let crouched = 0;
    while (ai.state === 'crouch' && crouched < 2) {
      rig.step();
      crouched += STEP;
    }
    expect(ai.state).toBe('leap');
    expect(crouched).toBeGreaterThan(def.telegraphSeconds - 0.03);
    expect(crouched).toBeLessThan(def.telegraphSeconds + 0.06);
    expect(rig.sounds('skitterAttack')).toHaveLength(1);
    expect(rig.fxIds('skitterLeap')).toHaveLength(1);

    // The arc: constant ground speed, gravity solved so that it comes down at the player's shins.
    const leap = { ...ai.leap };
    expect(leap.time).toBeGreaterThanOrEqual(0.3);
    expect(leap.time).toBeLessThanOrEqual(0.6);
    expect(leap.gravity).toBeGreaterThanOrEqual(12);
    expect(leapHeight(leap, leap.time)).toBeCloseTo(rig.player.position.y + 0.25, 5);
    const landX = leap.x + leap.vx * leap.time;
    const landZ = leap.z + leap.vz * leap.time;
    const short = Math.hypot(landX - rig.player.position.x, landZ - rig.player.position.z);
    expect(short).toBeGreaterThan(0.1);
    expect(short).toBeLessThan(0.4);
    expect(Math.hypot(leap.vx, leap.vz)).toBeLessThanOrEqual(def.tuning.leapSpeed! + 0.01);

    let top = 0;
    let flight = 0;
    while (ai.state === 'leap' && flight < 2) {
      rig.step();
      flight += STEP;
      top = Math.max(top, actor.position.y);
    }
    expect(flight).toBeLessThanOrEqual(leap.time + 0.1);
    expect(top).toBeGreaterThan(0.3);
    expect(top).toBeLessThanOrEqual(leapApex(leap) + 1e-6);

    // Exactly one bite, as contact damage from this skitter.
    expect(rig.player.taken).toHaveLength(1);
    expect(rig.player.taken[0]).toMatchObject({ amount: def.damage, type: 'contact', faction: 'enemy', sourceId: id, weapon: 'enemy', knockback: 4 });
    expect(rig.player.taken[0]!.dir.x).toBeLessThan(-0.7);
    expect(ai.leapHit).toBe(true);
    expect(rig.fxIds('skitterBite')).toHaveLength(1);
    expect(ai.state).toBe('recover');
    expect(actor.position.y).toBeCloseTo(0, 3);
    expect(rig.until(() => ai.state === 'chase', 0.5)).toBe(true);
    expect(rig.game.errors).toEqual([]);
  });

  it('skids in recoil when the leap misses', () => {
    const { rig, actor, ai } = setup();
    expect(rig.until(() => ai.state === 'leap', 10)).toBe(true);
    // The player dashes out of the way.
    rig.player.position.set(0.5, 0, 30.5);
    expect(rig.until(() => ai.state !== 'leap', 2)).toBe(true);
    expect(ai.state).toBe('recoil');
    expect(ai.leapHit).toBe(false);
    expect(rig.player.taken).toHaveLength(0);
    const at = actor.position.clone();
    let recoiling = 0;
    while (ai.state === 'recoil' && recoiling < 3) {
      rig.step();
      recoiling += STEP;
    }
    expect(recoiling).toBeGreaterThan(0.6);
    expect(recoiling).toBeLessThan(0.85);
    expect(rig.fxIds('enemySparks').length).toBeGreaterThanOrEqual(3);
    // A skid, not a run: it is still about where it came down.
    expect(actor.position.distanceTo(at)).toBeLessThan(3.5);
    expect(ai.state).toBe('chase');
  });

  it('does not sail through a wall: the arc drops in front of it', () => {
    const wall = { minX: -4, minY: 0, minZ: -8, maxX: -3, maxY: 4, maxZ: 8 };
    const { rig, actor, ai } = setup(20.5, 0.5, [wall]);
    expect(rig.until(() => ai.state === 'crouch', 8)).toBe(true);
    // He sprints toward the wall: the leap is aimed far ahead of him, into it.
    rig.player.velocity.set(-60, 0, 0);
    expect(rig.until(() => ai.state === 'leap', 1)).toBe(true);
    expect(ai.leap.x + ai.leap.vx * ai.leap.time).toBeLessThan(-2);
    rig.player.velocity.set(0, 0, 0);
    rig.player.position.set(0.5, 0, 30.5);
    expect(rig.until(() => ai.state !== 'leap', 2)).toBe(true);
    expect(actor.position.x).toBeGreaterThan(-3);
    expect(actor.position.y).toBeCloseTo(rig.nav.heightAt(actor.position.x, actor.position.z, 99), 3);
    expect(rig.nav.isWalkable(actor.position.x, actor.position.z)).toBe(true);
  });

  it('bites at arm\'s length after a wind-up, on its cooldown', () => {
    const { rig, ai, id } = setup(1.6, 0.5);
    rig.step();
    rig.step();
    expect(ai.state).toBe('bite');
    expect(rig.sounds('skitterTelegraph')).toHaveLength(1);
    expect(rig.player.taken).toHaveLength(0);
    rig.run(def.telegraphSeconds + 0.1);
    expect(rig.player.taken).toHaveLength(1);
    expect(rig.player.taken[0]).toMatchObject({ amount: def.damage, type: 'contact', sourceId: id, knockback: 2 });
    expect(ai.state).toBe('recover');
    rig.run(5);
    // One bite per wind-up + cooldown, never a stream of damage.
    const bites = rig.player.taken.length;
    expect(bites).toBeGreaterThanOrEqual(3);
    expect(bites).toBeLessThanOrEqual(Math.ceil(5.5 / (def.attackCooldown + def.telegraphSeconds)) + 1);
  });

  it('snaps at the air when the player steps out during the wind-up', () => {
    const { rig, ai } = setup(1.6, 0.5);
    rig.step();
    rig.step();
    expect(ai.state).toBe('bite');
    rig.player.position.set(0.5, 0, 6.5);
    rig.run(def.telegraphSeconds + 0.1);
    expect(rig.sounds('skitterAttack')).toHaveLength(1);
    expect(rig.player.taken).toHaveLength(0);
  });

  it('is knocked out of its crouch by a stun', () => {
    const { rig, ai, id } = setup();
    expect(rig.until(() => ai.state === 'crouch', 8)).toBe(true);
    rig.run(0.1);
    rig.hit(id, 1, { type: 'melee' });
    rig.step();
    expect(ai.state).toBe('chase');
    rig.run(0.5);
    expect(rig.sounds('skitterAttack')).toHaveLength(0);
    expect(rig.sounds('skitterHurt')).toHaveLength(1);
  });

  it('calls its attack off when enemies stand down, and lands harmlessly from mid-air', () => {
    const first = setup();
    expect(first.rig.until(() => first.ai.state === 'crouch', 8)).toBe(true);
    first.rig.debug.freezeAi = true;
    first.rig.run(1);
    expect(first.ai.state).toBe('chase');
    expect(first.actor.velocity.length()).toBe(0);
    expect(first.rig.sounds('skitterAttack')).toHaveLength(0);

    const second = setup();
    expect(second.rig.until(() => second.ai.state === 'leap', 10)).toBe(true);
    second.rig.step();
    second.rig.player.alive = false;
    second.rig.run(1.5);
    expect(second.ai.state).toBe('chase');
    expect(second.actor.position.y).toBeCloseTo(0, 3);
    expect(second.rig.player.taken).toHaveLength(0);
    // It stays down: nobody attacks a dead player.
    second.rig.run(3);
    expect(second.rig.player.taken).toHaveLength(0);
    expect(second.rig.sounds('skitterAttack')).toHaveLength(1);
  });

  it.each([
    ['a crate', 1, 3],
    ['a cargo container', 2.3, 2],
  ])('keeps pouncing at a player who stands on %s instead of waiting underneath', (_what, top, hits) => {
    // A block the floor does not lead onto; he stands near its edge.
    const block = { minX: -2, minY: 0, minZ: -2, maxX: 3, maxY: top, maxZ: 3 };
    const rig = createEnemyRig({ boxes: [block], seed: { x: 20.5, y: 0, z: 0.5 } });
    rig.player.position.set(2.2, top, 0.5);
    const actor = rig.spawn('skitter', 14.5, 0.5, { instant: true })!;
    const ai = skitterOf(actor);
    const states = new Set<string>();
    for (let t = 0; t < 14; t += STEP) {
      rig.step();
      states.add(ai.state);
      // Whatever it tries, it never ends up inside the crate or off the floor it can walk on.
      if (ai.state !== 'leap') expect(actor.position.y).toBeCloseTo(0, 2);
      expect(actor.position.x).toBeGreaterThan(2.99);
    }
    expect(states.has('backoff')).toBe(true);
    expect(rig.player.taken.length).toBeGreaterThanOrEqual(hits);
    for (const hit of rig.player.taken) expect(hit).toMatchObject({ type: 'contact', amount: def.damage });
    expect(rig.game.errors).toEqual([]);
  });

  it('prowls below a player it cannot reach at all, and attacks the moment he comes down', () => {
    const tower = { minX: -2, minY: 0, minZ: -2, maxX: 3, maxY: 5, maxZ: 3 };
    const rig = createEnemyRig({ boxes: [tower], seed: { x: 20.5, y: 0, z: 0.5 } });
    rig.player.position.set(0.5, 5, 0.5);
    const actor = rig.spawn('skitter', 14.5, 0.5, { instant: true })!;
    const ai = skitterOf(actor);
    const states = new Set<string>();
    for (let t = 0; t < 10; t += STEP) {
      rig.step();
      states.add(ai.state);
      expect(rig.nav.isWalkable(actor.position.x, actor.position.z)).toBe(true);
    }
    expect([...states].sort()).toEqual(['backoff', 'chase']);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.sounds('skitterAttack')).toHaveLength(0);
    rig.player.position.set(8.5, 0, 0.5);
    expect(rig.until(() => rig.player.taken.length > 0, 6)).toBe(true);
  });

  it('starts every life in the same clean state', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'leap', 10)).toBe(true);
    rig.hit(id, 1e6);
    expect(killedOf(rig, id)).toHaveLength(1);
    const again = rig.spawn('skitter', 25.5, 3.5, { instant: true })!;
    expect(again).toBe(actor);
    expect(ai.state).toBe('chase');
    expect(ai.leapHit).toBe(false);
    expect(ai.leapSpent).toBe(false);
    expect(again.root.position.y).toBeCloseTo(0);
    rig.run(0.5);
    expect(ai.state).toBe('chase');
    expect(again.position.y).toBeCloseTo(0, 3);
  });

  it('a pack does not all pounce in the same frame', () => {
    const rig = createEnemyRig();
    const pack: ManagedActor[] = [];
    for (let i = 0; i < 8; i++) pack.push(rig.spawn('skitter', 18.5 + (i % 4) * 1.5, -2.5 + Math.floor(i / 4) * 3, { instant: true })!);
    const leapt = new Map<number, number>();
    for (let t = 0; t < 6; t += STEP) {
      rig.step();
      for (const s of pack) if (s.alive && skitterOf(s).state === 'leap' && !leapt.has(s.id)) leapt.set(s.id, t);
    }
    expect(leapt.size).toBeGreaterThanOrEqual(6);
    const times = [...leapt.values()].sort((a, b) => a - b);
    expect(times[times.length - 1]! - times[0]!).toBeGreaterThan(0.3);
    expect(rig.game.errors).toEqual([]);
  });
});

describe('tick', () => {
  const def = ENEMIES.tick;
  const tuning = def.tuning as { triggerRange: number; fuse: number; blastRadius: number };
  const setup = (x = 16.5, z = 0.5, boxes: (typeof WALL)[] = []) => {
    const rig = createEnemyRig({ boxes });
    const actor = rig.spawn('tick', x, z, { instant: true })!;
    return { rig, actor, ai: tickOf(actor), id: actor.id };
  };

  it('is a two-mesh ball resting on the floor', () => {
    const { actor } = setup();
    expect(meshCount(actor)).toBe(2);
    expect(actor.spheres).toHaveLength(1);
    expect(actor.aimPoint.y).toBeCloseTo(def.radius);
    expect(actor.spheres[0]!.center.distanceTo(actor.aimPoint)).toBeCloseTo(0);
  });

  it('rolls at the player, turning its shell, and beeps faster as it closes in', () => {
    const { rig, actor, ai } = setup(32.5, 0.5);
    const shell = actor.root.children[0] as THREE.Object3D;
    const before = shell.quaternion.clone();
    const beeps: number[] = [];
    let heard = 0;
    let fastest = 0;
    for (let t = 0; t < 6 && ai.state === 'roll' && actor.alive; t += STEP) {
      rig.step();
      fastest = Math.max(fastest, Math.hypot(actor.velocity.x, actor.velocity.z));
      const n = rig.sounds('tickBeep').length;
      if (n > heard) {
        heard = n;
        beeps.push(t);
      }
    }
    expect(ai.state).toBe('armed');
    expect(fastest).toBeGreaterThan(def.speed * 0.9);
    expect(fastest).toBeLessThanOrEqual(def.speed + 0.3);
    expect(shell.quaternion.angleTo(before)).toBeGreaterThan(0.05);
    expect(beeps.length).toBeGreaterThanOrEqual(6);
    const gaps = beeps.slice(1).map((t, i) => t - beeps[i]!);
    // Every gap is shorter than the one before, and the last one less than half of the first.
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]!).toBeLessThan(gaps[i - 1]! + 0.02);
    expect(gaps[0]!).toBeGreaterThan(gaps[gaps.length - 1]! * 2);
    expect(rig.audio.loops.filter((l) => l.id === 'tickRoll' && l.active)).toHaveLength(1);
  });

  it('arms in trigger range, burns its fuse and blows up exactly once', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'armed', 6)).toBe(true);
    expect(distanceToPlayer(rig, actor)).toBeLessThanOrEqual(tuning.triggerRange + 0.05);
    expect(rig.sounds('tickTelegraph')).toHaveLength(1);
    const ring = rig.fx.telegraphs.find((t) => t.owner === id)!;
    expect(ring).toMatchObject({ kind: 'circle', radius: tuning.blastRadius, active: true });
    expect(rig.combat.explosions).toHaveLength(0);

    let burning = 0;
    let lastProgress = 0;
    while (actor.alive && burning < 2) {
      rig.step();
      burning += STEP;
      if (actor.alive) {
        expect(ring.progress).toBeGreaterThanOrEqual(lastProgress);
        lastProgress = ring.progress;
        // The ring stays under the ball.
        expect(Math.hypot(ring.x - actor.position.x, ring.z - actor.position.z)).toBeLessThan(0.2);
      }
    }
    expect(burning).toBeGreaterThan(tuning.fuse - 0.03);
    expect(burning).toBeLessThan(tuning.fuse + 0.06);
    expect(lastProgress).toBeGreaterThan(0.8);
    expect(rig.fxIds('tickArm').length).toBeGreaterThanOrEqual(4);

    // One blast, from the manager's point of view a world kill: no score, no second explosion.
    expect(rig.combat.explosions).toEqual([
      { x: expect.any(Number), y: expect.any(Number), z: expect.any(Number), radius: tuning.blastRadius, damage: def.damage, faction: 'enemy', ownerId: id, friendlyFire: true, creditPlayer: false, weapon: 'enemy' },
    ]);
    expect(killedOf(rig, id)).toHaveLength(1);
    expect(killedOf(rig, id)[0]).toMatchObject({ byPlayer: false, score: 0, weapon: 'world', silent: false });
    expect(rig.sounds('tickAttack')).toHaveLength(1);
    expect(rig.audio.sounds.find((s) => s.id === 'tickAttack')?.owner).toBe(0);
    expect(rig.fxIds('deathTick')).toHaveLength(1);
    expect(ring.active).toBe(false);
    expect(rig.enemies.list).toHaveLength(0);
    // The player was inside it.
    expect(rig.player.taken).toHaveLength(1);
    expect(rig.player.taken[0]).toMatchObject({ splash: true, faction: 'enemy', sourceId: id, type: 'explosion' });
    expect(rig.player.taken[0]!.amount).toBeGreaterThan(def.damage * 0.5);
    rig.run(1);
    expect(rig.combat.explosions).toHaveLength(1);
    expect(rig.game.errors).toEqual([]);
  });

  it('blows up at once when shot, and the player keeps the credit', () => {
    const { rig, id } = setup();
    rig.run(0.2);
    rig.hit(id, 1e6);
    expect(rig.combat.explosions).toHaveLength(1);
    expect(rig.combat.explosions[0]).toMatchObject({ ownerId: id, creditPlayer: true, friendlyFire: true, faction: 'enemy', damage: def.damage });
    expect(killedOf(rig, id)[0]).toMatchObject({ byPlayer: true, score: def.score, weapon: 'vector' });
    expect(rig.sounds('tickAttack')).toHaveLength(0);
    expect(rig.sounds('tickDeath')).toHaveLength(1);
  });

  it('gives no credit for a blast the machines caused among themselves', () => {
    const { rig, id } = setup();
    rig.hit(id, 1e6, { faction: 'enemy', sourceId: 4242, weapon: 'enemy', type: 'plasma' });
    expect(rig.combat.explosions[0]).toMatchObject({ creditPlayer: false });
    expect(killedOf(rig, id)[0]).toMatchObject({ byPlayer: false, score: 0 });
    const other = rig.spawn('tick', 16.5, 4.5, { instant: true })!;
    rig.hit(other.id, 1e6, { faction: 'enemy', sourceId: 4242, weapon: 'enemy', creditPlayer: true });
    expect(rig.combat.explosions[1]).toMatchObject({ creditPlayer: true });
    expect(killedOf(rig, other.id)[0]).toMatchObject({ byPlayer: true, score: def.score });
  });

  it('chains through a pack and credits the player for all of it', () => {
    const rig = createEnemyRig();
    rig.debug.freezeAi = true;
    const ticks: ManagedActor[] = [];
    // Two metres apart: a pack as it rolls in (a blast kills another tick within about 2.5 m).
    for (let i = 0; i < 4; i++) ticks.push(rig.spawn('tick', 20.5 + i * 2, 10.5, { instant: true })!);
    const riveter = rig.spawn('riveter', 20.5, 13.5, { instant: true })!;
    const far = rig.spawn('tick', 20.5, -20.5, { instant: true })!;
    const ids = ticks.map((t) => t.id);
    rig.step();
    rig.hit(ids[0]!, 1e6);
    rig.step();
    for (const id of ids) {
      expect(killedOf(rig, id)).toHaveLength(1);
      expect(killedOf(rig, id)[0]).toMatchObject({ byPlayer: true, score: def.score });
    }
    expect(rig.combat.explosions).toHaveLength(4);
    expect(rig.combat.explosions.every((e) => e.creditPlayer && e.friendlyFire)).toBe(true);
    expect(rig.combat.explosions.map((e) => e.ownerId)).toEqual(ids);
    // Other machines in the blast are hurt (and a kill among them would be the player's too).
    expect(riveter.hp).toBeLessThan(riveter.maxHp);
    expect(rig.events.some((e) => e.name === 'enemy:damaged' && e.id === riveter.id)).toBe(true);
    expect(far.alive).toBe(true);
    expect(far.hp).toBe(far.maxHp);
    expect(rig.player.taken).toHaveLength(0);
    rig.run(0.5);
    expect(rig.combat.explosions).toHaveLength(4);
  });

  it('takes neighbours with it without credit when it went off by itself', () => {
    const rig = createEnemyRig();
    const a = rig.spawn('tick', 3.2, 0.5, { instant: true })!;
    // The second one is held back so that only the first arms.
    const b = rig.spawn('tick', 4.4, 2.5, { instant: true })!;
    const [ida, idb] = [a.id, b.id];
    rig.hit(idb, 1, { type: 'melee' });
    expect(rig.until(() => !a.alive, 3)).toBe(true);
    rig.step();
    expect(killedOf(rig, ida)[0]).toMatchObject({ byPlayer: false, weapon: 'world' });
    if (!b.alive) {
      expect(killedOf(rig, idb)[0]).toMatchObject({ byPlayer: false, score: 0 });
      expect(rig.combat.explosions.find((e) => e.ownerId === idb)).toMatchObject({ creditPlayer: false });
    }
    expect(rig.combat.explosions.filter((e) => e.ownerId === ida)).toHaveLength(1);
    expect(rig.combat.explosions.filter((e) => e.ownerId === idb).length).toBeLessThanOrEqual(1);
  });

  it('is only removed by a world kill: no blast for kill(), a cull or a silent kill', () => {
    const { rig, actor, id } = setup();
    rig.run(0.2);
    rig.enemies.kill(id);
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.fxIds('deathTick')).toHaveLength(1);

    const culled = rig.spawn('tick', 16.5, 0.5, { instant: true })!;
    expect(culled).toBe(actor);
    rig.step();
    culled.position.set(0, -50, 0);
    rig.step();
    expect(culled.alive).toBe(false);
    expect(rig.combat.explosions).toHaveLength(0);

    const quiet = rig.spawn('tick', 16.5, 0.5, { instant: true })!;
    rig.enemies.kill(quiet.id, { silent: true });
    expect(rig.fxIds('deathTick')).toHaveLength(2);
    expect(rig.combat.explosions).toHaveLength(0);
    rig.run(0.5);
    expect(rig.combat.explosions).toHaveLength(0);
  });

  it('holds its fuse while stunned', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'armed', 6)).toBe(true);
    rig.run(0.1);
    rig.hit(id, 1, { type: 'melee' });
    const fuse = ai.fuse;
    rig.run(0.25);
    expect(actor.alive).toBe(true);
    expect(ai.fuse).toBeCloseTo(fuse, 5);
    expect(ai.state).toBe('armed');
    expect(rig.until(() => !actor.alive, 1)).toBe(true);
    expect(rig.combat.explosions).toHaveLength(1);
  });

  it('disarms when enemies stand down and arms again afterwards', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'armed', 6)).toBe(true);
    rig.run(0.1);
    rig.debug.freezeAi = true;
    rig.run(1.5);
    expect(actor.alive).toBe(true);
    expect(ai.state).toBe('roll');
    expect(ai.fuse).toBe(0);
    expect(rig.fx.telegraphs.filter((t) => t.owner === id && t.active)).toHaveLength(0);
    expect(rig.combat.explosions).toHaveLength(0);
    rig.debug.freezeAi = false;
    expect(rig.until(() => !actor.alive, 2)).toBe(true);
    expect(rig.fx.telegraphs.filter((t) => t.owner === id)).toHaveLength(2);
    expect(rig.combat.explosions).toHaveLength(1);
  });

  it('does not arm through a wall or for a player on another level', () => {
    const wall = { minX: 1.5, minY: 0, minZ: -8, maxX: 2, maxY: 4, maxZ: 8 };
    const hidden = setup(3, 0.5, [wall]);
    expect(distanceToPlayer(hidden.rig, hidden.actor)).toBeLessThan(tuning.triggerRange + 0.5);
    hidden.rig.run(0.4);
    expect(hidden.ai.state).toBe('roll');

    const below = setup(6.5, 0.5);
    below.rig.player.position.y = 6;
    let nearest = Infinity;
    for (let t = 0; t < 3; t += STEP) {
      below.rig.step();
      nearest = Math.min(nearest, distanceToPlayer(below.rig, below.actor));
      expect(below.ai.state).toBe('roll');
    }
    expect(nearest).toBeLessThan(tuning.triggerRange * 0.5);
    expect(below.actor.alive).toBe(true);
    expect(below.rig.combat.explosions).toHaveLength(0);
  });

  it('goes off underneath a player who stands on a container', () => {
    const { rig, ai } = setup(6.5, 0.5);
    rig.player.position.y = 2.3;
    expect(rig.until(() => ai.state === 'armed', 5)).toBe(true);
    expect(rig.until(() => rig.combat.explosions.length > 0, tuning.fuse + 0.5)).toBe(true);
    rig.step();
    expect(rig.player.taken).toHaveLength(1);
    const blast = rig.player.taken[0]!;
    expect(blast.type).toBe('explosion');
    expect(blast.amount).toBeGreaterThan(ENEMIES.tick.damage * 0.3);
    expect(blast.amount).toBeLessThan(ENEMIES.tick.damage);
  });

  it('starts every life unarmed', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'armed', 6)).toBe(true);
    rig.enemies.kill(id, { silent: true });
    const again = rig.spawn('tick', 20.5, 5.5, { instant: true })!;
    expect(again).toBe(actor);
    expect(ai.state).toBe('roll');
    expect(ai.fuse).toBe(0);
    expect((again.root.children[0] as THREE.Object3D).scale.x).toBeCloseTo(1);
    rig.run(0.3);
    expect(ai.state).toBe('roll');
    expect(rig.combat.explosions).toHaveLength(0);
  });
});

describe('riveter', () => {
  const def = ENEMIES.riveter;
  const tuning = def.tuning as { hover: number; burstCount: number; burstInterval: number; aimError: number };
  const setup = (x = 16.5, z = 0.5, boxes: (typeof WALL)[] = []) => {
    const rig = createEnemyRig({ boxes });
    const actor = rig.spawn('riveter', x, z, { instant: true })!;
    return { rig, actor, ai: riveterOf(actor), id: actor.id };
  };

  it('hovers at its table height with an eye to shoot at', () => {
    const { rig, actor } = setup();
    expect(meshCount(actor)).toBe(4);
    expect(actor.position.y).toBeCloseTo(0);
    expect(actor.aimPoint.y).toBeGreaterThan(tuning.hover - 0.2);
    expect(actor.aimPoint.y).toBeLessThan(tuning.hover + 0.2);
    expect(actor.spheres.filter((s) => s.part === 'weak')).toHaveLength(1);
    expect(actor.spheres.filter((s) => s.part === 'body').length).toBeGreaterThanOrEqual(1);
    rig.run(0.5);
    expect(rig.audio.loops.filter((l) => l.id === 'riveterHover' && l.owner === actor.id && l.active)).toHaveLength(1);
  });

  it('approaches from afar, holds its band, and backs off when crowded', () => {
    const far = setup(36.5, 0.5);
    expect(far.ai.move).toBe('approach');
    far.rig.run(2);
    expect(distanceToPlayer(far.rig, far.actor)).toBeLessThan(31);
    expect(far.rig.until(() => far.ai.move === 'hold', 8)).toBe(true);
    far.rig.run(8);
    const held = distanceToPlayer(far.rig, far.actor);
    expect(held).toBeGreaterThan(def.rangeMin * 0.75);
    expect(held).toBeLessThan(def.rangeMax);

    const near = setup(4.5, 0.5);
    near.rig.run(0.2);
    expect(near.ai.move).toBe('retreat');
    const start = distanceToPlayer(near.rig, near.actor);
    near.rig.run(1.5);
    expect(distanceToPlayer(near.rig, near.actor)).toBeGreaterThan(start + 1.5);
    expect(near.rig.until(() => near.ai.move === 'hold', 6)).toBe(true);
    expect(distanceToPlayer(near.rig, near.actor)).toBeGreaterThan(def.rangeMin * 0.9);
    expect(near.rig.game.errors).toEqual([]);
  });

  it('telegraphs, fires one aimed burst on its token, and gives the token back', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.attack === 'telegraph', 6)).toBe(true);
    expect(rig.enemies.tokensInUse).toBe(def.tokenCost);
    expect(rig.sounds('riveterTelegraph')).toHaveLength(1);
    expect(rig.combat.projectiles).toHaveLength(0);

    let charging = 0;
    while (ai.attack === 'telegraph' && charging < 2) {
      rig.step();
      charging += STEP;
    }
    expect(ai.attack).toBe('burst');
    expect(charging).toBeGreaterThan(def.telegraphSeconds - 0.03);
    expect(charging).toBeLessThan(def.telegraphSeconds + 0.06);
    const charge = rig.fx.spawns.filter((s) => s.id === 'riveterCharge');
    expect(charge.length).toBeGreaterThanOrEqual(5);
    expect(charge[charge.length - 1]!.charge!).toBeGreaterThan(charge[0]!.charge!);

    const shotAt: number[] = [];
    let burst = 0;
    while (ai.attack === 'burst' && burst < 2) {
      const before = rig.combat.projectiles.length;
      rig.step();
      burst += STEP;
      if (rig.combat.projectiles.length > before) shotAt.push(burst);
      expect(rig.enemies.tokensInUse).toBeLessThanOrEqual(def.tokenCost);
    }
    expect(rig.combat.projectiles).toHaveLength(tuning.burstCount);
    expect(shotAt).toHaveLength(tuning.burstCount);
    for (let i = 1; i < shotAt.length; i++) expect(shotAt[i]! - shotAt[i - 1]!).toBeCloseTo(tuning.burstInterval, 1);
    expect(rig.sounds('riveterAttack')).toHaveLength(tuning.burstCount);
    expect(rig.fxIds('riveterMuzzle')).toHaveLength(tuning.burstCount);
    expect(rig.fx.lights).toBe(1);

    const centre = rig.player.center;
    const distance = distanceToPlayer(rig, actor);
    const allowed = errorAtDistance(tuning.aimError, distance, def.rangeMin) + 0.004;
    for (const p of rig.combat.projectiles) {
      expect(p).toMatchObject({ kind: 'plasmaBolt', faction: 'enemy', ownerId: id, damage: def.damage });
      const v = new THREE.Vector3(p.vx, p.vy, p.vz);
      expect(v.length()).toBeCloseTo(def.projectileSpeed, 3);
      const direct = new THREE.Vector3(centre.x - p.x, centre.y - p.y, centre.z - p.z);
      expect(v.angleTo(direct)).toBeLessThan(allowed);
      // Out of a gun pod, not out of the middle of the hull.
      expect(Math.hypot(p.x - actor.aimPoint.x, p.z - actor.aimPoint.z)).toBeGreaterThan(0.4);
      expect(Math.hypot(p.x - actor.aimPoint.x, p.y - actor.aimPoint.y, p.z - actor.aimPoint.z)).toBeLessThan(1.6);
    }
    // The barrels alternate.
    const [p0, p1] = rig.combat.projectiles;
    expect(Math.hypot(p0!.x - p1!.x, p0!.z - p1!.z)).toBeGreaterThan(0.5);

    // Done: token back, a cooldown from the table, and nothing more until it is over.
    expect(ai.attack).toBe('recover');
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(ai.cooldown).toBeGreaterThanOrEqual(def.attackCooldown * 0.85 - 1e-6);
    expect(ai.cooldown).toBeLessThanOrEqual(def.attackCooldown * 1.25 + 1e-6);
    rig.run(def.attackCooldown * 0.8);
    expect(rig.combat.projectiles).toHaveLength(tuning.burstCount);
    expect(ai.attack).toBe('idle');
    expect(rig.until(() => rig.combat.projectiles.length === tuning.burstCount * 2, 4)).toBe(true);
    expect(rig.fx.lights).toBe(2);
    expect(rig.game.errors).toEqual([]);
  });

  it('leads a player who keeps moving', () => {
    const { rig, ai } = setup();
    rig.player.velocity.set(0, 0, 8);
    expect(rig.until(() => ai.attack === 'burst' && rig.combat.projectiles.length > 0, 8)).toBe(true);
    const p = rig.combat.projectiles[0]!;
    const centre = rig.player.center;
    const direct = new THREE.Vector3(centre.x - p.x, centre.y - p.y, centre.z - p.z);
    const v = new THREE.Vector3(p.vx, p.vy, p.vz);
    const angle = v.angleTo(direct);
    expect(angle).toBeGreaterThan(0.08);
    expect(angle).toBeLessThan(0.45);
    // Ahead of him, on the side he is running to.
    expect(v.clone().normalize().z).toBeGreaterThan(direct.clone().normalize().z);
  });

  it('breaks off the charge when it is stunned', () => {
    const { rig, ai, id } = setup();
    expect(rig.until(() => ai.attack === 'telegraph', 6)).toBe(true);
    rig.run(0.15);
    rig.hit(id, 1, { type: 'melee' });
    expect(rig.enemies.tokensInUse).toBe(0);
    rig.step();
    expect(ai.attack).toBe('idle');
    rig.run(0.7);
    expect(rig.combat.projectiles).toHaveLength(0);
    expect(rig.sounds('riveterHurt')).toHaveLength(1);
    // It tries again later.
    expect(rig.until(() => rig.combat.projectiles.length > 0, 4)).toBe(true);
  });

  it('breaks off the charge when the player gets behind cover at once', () => {
    const { rig, actor, ai } = setup(16.5, 0.5, [{ minX: -8, minY: 0, minZ: 20, maxX: 8, maxY: 4, maxZ: 21 }]);
    expect(rig.until(() => ai.attack === 'telegraph', 6)).toBe(true);
    rig.player.position.set(0.5, 0, 24.5);
    rig.run(0.6);
    expect(rig.enemies.hasLineOfSight(actor.id)).toBe(false);
    expect(ai.attack).toBe('idle');
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.combat.projectiles).toHaveLength(0);
  });

  it('does not charge without line of sight, and goes looking instead', () => {
    const { rig, actor, ai } = setup(16.5, 0.5, [WALL]);
    rig.run(1.5);
    expect(rig.enemies.hasLineOfSight(actor.id)).toBe(false);
    expect(ai.attack).toBe('idle');
    expect(ai.move).toBe('approach');
    expect(rig.sounds('riveterTelegraph')).toHaveLength(0);
    expect(rig.combat.projectiles).toHaveLength(0);
    // Around the wall it finds him.
    expect(rig.until(() => rig.combat.projectiles.length > 0, 14)).toBe(true);
    expect(rig.nav.isWalkable(actor.position.x, actor.position.z)).toBe(true);
  });

  it('drops the charge and the token when enemies stand down', () => {
    const { rig, ai } = setup();
    expect(rig.until(() => ai.attack === 'telegraph', 6)).toBe(true);
    rig.run(0.1);
    rig.game.mode = 'paused';
    rig.run(0.5);
    expect(ai.attack).toBe('idle');
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.combat.projectiles).toHaveLength(0);
    rig.game.mode = 'playing';
    rig.run(0.5);
    expect(rig.combat.projectiles).toHaveLength(0);
  });

  it('shares one token fairly among a group', () => {
    const rig = createEnemyRig();
    rig.mods.attackTokens = 1;
    const group: ManagedActor[] = [];
    for (let i = 0; i < 4; i++) group.push(rig.spawn('riveter', 14.5 + (i % 2) * 3, -6.5 + i * 4, { instant: true })!);
    let most = 0;
    for (let t = 0; t < 20; t += STEP) {
      rig.step();
      const busy = group.filter((g) => riveterOf(g).attack === 'telegraph' || riveterOf(g).attack === 'burst').length;
      most = Math.max(most, busy);
      expect(rig.enemies.tokensInUse).toBeLessThanOrEqual(1);
    }
    expect(most).toBe(1);
    const shots = group.map((g) => rig.combat.projectiles.filter((p) => p.ownerId === g.id).length);
    for (const n of shots) {
      expect(n % tuning.burstCount).toBe(0);
      expect(n).toBeGreaterThanOrEqual(tuning.burstCount * 2);
    }
    // Nobody got more than twice the turns of anybody else.
    expect(Math.max(...shots)).toBeLessThanOrEqual(Math.min(...shots) * 2);
    expect(rig.game.errors).toEqual([]);
  });

  it('trails smoke when it is badly hurt', () => {
    const { rig, actor, id } = setup();
    rig.run(0.5);
    expect(rig.fxIds('enemySmoke')).toHaveLength(0);
    rig.hit(id, actor.maxHp * 0.7);
    rig.run(0.5);
    expect(rig.fxIds('enemySmoke').length).toBeGreaterThanOrEqual(5);
  });

  it('frees its token and its loop when it dies in the middle of a burst', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.attack === 'burst' && rig.combat.projectiles.length === 1, 8)).toBe(true);
    rig.hit(id, 1e6);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.audio.loops.every((l) => !l.active)).toBe(true);
    rig.run(1);
    expect(rig.combat.projectiles).toHaveLength(1);
    const again = rig.spawn('riveter', 16.5, 0.5, { instant: true })!;
    expect(again).toBe(actor);
    expect(ai.attack).toBe('idle');
    expect(ai.move).toBe('approach');
    expect(ai.shotsLeft).toBe(0);
  });
});
