/**
 * The elite kinds inside the real manager (real nav grid and collision, recording feedback): the wasp's
 * altitude, strafing run and staged death; the lancer's lock timing, beam and cover; the bulwark's
 * shield, stagger, mortars, stomp and enrage; tokens, feedback ownership and reset.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PALETTE } from '../core/palette';
import type { EnemyType } from '../core/types';
import { ENEMIES } from '../data/enemies';
import type { ManagedActor } from './actor';
import type { BulwarkBehavior } from './kinds/bulwark';
import type { LancerBehavior } from './kinds/lancer';
import type { WaspBehavior } from './kinds/wasp';
import { createEnemyRig } from './testkit';
import type { EnemyRig, RigProjectile, RigSound } from './testkit';

const STEP = 1 / 60;
const TYPES: readonly EnemyType[] = ['wasp', 'lancer', 'bulwark'];

const waspOf = (actor: ManagedActor): WaspBehavior => actor.behavior as WaspBehavior;
const lancerOf = (actor: ManagedActor): LancerBehavior => actor.behavior as LancerBehavior;
const bulwarkOf = (actor: ManagedActor): BulwarkBehavior => actor.behavior as BulwarkBehavior;

const distanceToPlayer = (rig: EnemyRig, actor: ManagedActor): number =>
  Math.hypot(actor.position.x - rig.player.position.x, actor.position.z - rig.player.position.z);
const meshesOf = (actor: ManagedActor): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  actor.root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
};
const soundsOf = (rig: EnemyRig, id: string): RigSound[] => rig.audio.sounds.filter((s) => s.id === id);
/** Step until `predicate` stops holding; returns the seconds that took. */
const timeWhile = (rig: EnemyRig, predicate: () => boolean, limit = 20): number => {
  let t = 0;
  while (predicate() && t < limit) {
    rig.step();
    t += STEP;
  }
  return t;
};
/** Where a lobbed shell comes down `seconds` after its launch. */
const landing = (p: RigProjectile, seconds: number): THREE.Vector3 =>
  new THREE.Vector3(p.x + p.vx * seconds, p.y + p.vy * seconds - 0.5 * p.gravity * seconds * seconds, p.z + p.vz * seconds);

/** Shots that travel along +X hit a machine east of the player from the front; along -X from behind. */
const FROM_FRONT = { dir: new THREE.Vector3(1, 0, 0) };
const FROM_BEHIND = { dir: new THREE.Vector3(-1, 0, 0) };

describe('every elite kind', () => {
  it('stays inside the render budget, brings no lights, and its hull casts a shadow', () => {
    const rig = createEnemyRig();
    const expected: Record<string, number> = { wasp: 6, lancer: 6, bulwark: 8 };
    for (const type of TYPES) {
      const actor = rig.spawn(type, 14, 3, { instant: true }, type === 'wasp' ? 6 : 0)!;
      const meshes = meshesOf(actor);
      expect(meshes.length, type).toBe(expected[type]);
      expect(meshes.length, type).toBeLessThanOrEqual(8);
      let casters = 0;
      actor.root.traverse((o) => expect((o as THREE.Light).isLight, type).not.toBe(true));
      for (const mesh of meshes) {
        const material = mesh.material as THREE.Material;
        if (mesh.castShadow) casters++;
        // Glowing and see-through parts are light, not matter: they never cast, and never write depth when they blend.
        if (material.type !== 'MeshStandardMaterial') expect(mesh.castShadow, type).toBe(false);
        if (material.transparent) expect(material.depthWrite, type).toBe(false);
        expect(mesh.geometry.getAttribute('position').count, type).toBeGreaterThan(0);
      }
      expect(casters, type).toBeGreaterThanOrEqual(1);
      rig.enemies.kill(actor.id, { silent: true });
    }
  });

  it('wears the accent of its table row', () => {
    expect(ENEMIES.wasp.accent).toBe(PALETTE.enemy);
    expect(ENEMIES.lancer.accent).toBe(PALETTE.elite);
    expect(ENEMIES.bulwark.accent).toBe(PALETTE.elite);
    const rig = createEnemyRig();
    for (const type of TYPES) {
      const actor = rig.spawn(type, 14, 3, { instant: true }, type === 'wasp' ? 6 : 0)!;
      const lit = meshesOf(actor).map((m) => m.material as THREE.MeshStandardMaterial).find((m) => m.type === 'MeshStandardMaterial')!;
      expect(lit.emissive.getHex(), type).toBe(ENEMIES[type].accent);
    }
  });

  it('is completely posed by onSpawn and animate alone (frozen AI)', () => {
    const rig = createEnemyRig();
    rig.debug.freezeAi = true;
    const aimHeight: Record<string, [number, number]> = { wasp: [5.5, 6.5], lancer: [1, 2], bulwark: [2, 2.8] };
    const reach: Record<string, number> = { wasp: 0.9, lancer: 1.4, bulwark: 2.4 };
    for (const type of TYPES) {
      const y = type === 'wasp' ? 6 : 0;
      const actor = rig.spawn(type, 12, -4, { instant: true }, y)!;
      const check = (): void => {
        expect(actor.root.position.x, type).toBeCloseTo(12);
        // (A flyer's hull bobs a few centimetres around the point it holds.)
        expect(Math.abs(actor.root.position.y - y), type).toBeLessThan(0.12);
        expect(actor.root.position.z, type).toBeCloseTo(-4);
        expect(actor.aimPoint.y, type).toBeGreaterThan(aimHeight[type]![0]);
        expect(actor.aimPoint.y, type).toBeLessThan(aimHeight[type]![1]);
        expect(actor.spheres.length, type).toBeGreaterThanOrEqual(3);
        for (const sphere of actor.spheres) {
          expect(sphere.radius, type).toBeGreaterThanOrEqual(0.2);
          expect(sphere.center.distanceTo(actor.aimPoint), type).toBeLessThan(reach[type]!);
          expect(sphere.center.y, type).toBeGreaterThan(y - 0.5);
        }
        for (const mesh of meshesOf(actor)) {
          mesh.updateWorldMatrix(true, false);
          for (const e of mesh.matrixWorld.elements) expect(Number.isFinite(e), type).toBe(true);
        }
      };
      check();
      rig.run(0.5);
      check();
      expect(actor.velocity.length(), type).toBe(0);
      rig.enemies.kill(actor.id, { silent: true });
    }
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.combat.projectiles).toHaveLength(0);
    expect(rig.fx.telegraphs).toHaveLength(0);
    expect(rig.fx.beams).toHaveLength(0);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.game.errors).toEqual([]);
  });

  it('keeps moving its parts while the AI is frozen: wings beat, lights breathe', () => {
    const rig = createEnemyRig();
    rig.debug.freezeAi = true;
    const actor = rig.spawn('wasp', 12, -4, { instant: true }, 6)!;
    const pose = (): number[] => meshesOf(actor).flatMap((m) => [m.rotation.x, m.rotation.y, m.rotation.z, m.scale.x, m.scale.y]);
    const before = pose();
    rig.run(0.05);
    const after = pose();
    expect(after.some((v, i) => Math.abs(v - before[i]!) > 1e-4)).toBe(true);
  });

  it('never emits bus events, screen flashes or sky flashes of its own, and never writes a stun', () => {
    const rig = createEnemyRig();
    const wasp = rig.spawn('wasp', 16, 2, { instant: true }, 6)!;
    const lancer = rig.spawn('lancer', 30, -3, { instant: true })!;
    const bulwark = rig.spawn('bulwark', 14, 6, { instant: true })!;
    let top = 0;
    for (let t = 0; t < 14; t += STEP) {
      rig.step();
      top = Math.max(top, rig.enemies.tokensInUse);
      // The bulwark is too heavy to be stunned by anyone, and its own stagger is not a stun.
      expect(bulwark.stun).toBe(0);
    }
    expect(rig.render.flashes).toHaveLength(0);
    expect(rig.fx.bolts).toHaveLength(0);
    for (const e of rig.events) expect(['enemy:spawned', 'enemy:damaged', 'enemy:killed']).toContain(e.name);
    // All three fought, and never with more tokens than the budget.
    expect(rig.combat.projectiles.some((p) => p.kind === 'lightBolt' && p.ownerId === wasp.id)).toBe(true);
    expect(rig.combat.projectiles.some((p) => p.kind === 'mortar' && p.ownerId === bulwark.id)).toBe(true);
    expect(rig.player.taken.some((h) => h.type === 'laser' && h.sourceId === lancer.id)).toBe(true);
    expect(top).toBeGreaterThanOrEqual(2);
    expect(top).toBeLessThanOrEqual(rig.mods.attackTokens);
    // No telegraph of a mortar landing and no impact of a bolt comes from a kind: those are combat's.
    for (const t of rig.fx.telegraphs) expect(['circle', 'shock']).toContain(t.kind);
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.game.errors).toEqual([]);
  });

  it('plays its death sound without an owner, at the end of its death', () => {
    const rig = createEnemyRig();
    const deathFx: Record<string, string> = { wasp: 'deathWasp', lancer: 'deathLancer', bulwark: 'deathBulwark' };
    for (const type of TYPES) {
      const actor = rig.spawn(type, 16, 5, { instant: true }, type === 'wasp' ? 6 : 0)!;
      const id = actor.id;
      rig.run(0.3);
      const before = rig.audio.sounds.length;
      rig.hit(id, 1, FROM_BEHIND);
      rig.hit(id, 1e6, FROM_BEHIND);
      expect(rig.count('enemy:killed', id), type).toBe(1);
      expect(rig.until(() => rig.enemies.list.length === 0, 12), type).toBe(true);
      const mine = rig.audio.sounds.filter((s) => s.id.startsWith(type));
      const death = mine.filter((s) => s.id === `${type}Death`);
      expect(death, type).toHaveLength(1);
      expect(death[0]?.owner, type).toBe(0);
      // Everything it said while it lived carried its id (so the manager could cut it when it died).
      for (const s of rig.audio.sounds.slice(0, before)) if (s.id.startsWith(type)) expect(s.owner, s.id).toBe(id);
      expect(rig.fxIds('death'), type).toContain(deathFx[type]);
      expect(rig.fxIds(deathFx[type]!), type).toHaveLength(1);
      for (const loop of rig.audio.loops) expect(loop.active, loop.id).toBe(false);
      for (const beam of rig.fx.beams) expect(beam.active, beam.kind).toBe(false);
      for (const t of rig.fx.telegraphs) expect(t.active, t.kind).toBe(false);
      expect(rig.enemies.tokensInUse, type).toBe(0);
    }
    // No death of these three hurts anyone.
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.game.errors).toEqual([]);
  });

  it('starts every life fresh (reset and pooled reuse)', () => {
    const rig = createEnemyRig();
    const bulwark = rig.spawn('bulwark', 14, 0.5, { instant: true })!;
    const lancer = rig.spawn('lancer', 30, 6, { instant: true })!;
    const wasp = rig.spawn('wasp', 18, -6, { instant: true }, 6)!;
    // Make a mess: a broken shield, an enraged frame, a charge and a run in progress.
    rig.hit(bulwark.id, 400, FROM_FRONT);
    rig.hit(bulwark.id, 300, FROM_BEHIND);
    expect(rig.until(() => lancerOf(lancer).state === 'track', 8)).toBe(true);
    rig.run(0.4);
    expect(bulwarkOf(bulwark).shieldUp).toBe(false);
    expect(bulwarkOf(bulwark).enraged).toBe(true);
    expect(rig.fx.beams.some((b) => b.active)).toBe(true);
    void wasp;

    rig.enemies.reset();
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.enemies.tokensInUse).toBe(0);
    for (const beam of rig.fx.beams) expect(beam.active).toBe(false);
    for (const loop of rig.audio.loops) expect(loop.active).toBe(false);
    for (const t of rig.fx.telegraphs) expect(t.active).toBe(false);

    const again = rig.spawn('bulwark', 14, 0.5, { instant: true })!;
    const ai = bulwarkOf(again);
    expect(ai.attack).toBe('idle');
    expect(ai.shield).toBe(ENEMIES.bulwark.tuning.shieldHp);
    expect(ai.shieldUp).toBe(true);
    expect(ai.enraged).toBe(false);
    expect(ai.front).toBe(0);
    expect(again.spheres.filter((s) => s.part === 'shield').every((s) => s.enabled)).toBe(true);
    for (const mesh of meshesOf(again)) expect(mesh.visible).toBe(true);
    const lancer2 = rig.spawn('lancer', 30, 6, { instant: true })!;
    expect(lancerOf(lancer2).state).toBe('seek');
    expect(lancerOf(lancer2).shots).toBe(0);
    const wasp2 = rig.spawn('wasp', 18, -6, { instant: true }, 6)!;
    expect(waspOf(wasp2).state).toBe('approach');
    expect(waspOf(wasp2).crashed).toBe(false);
    expect(waspOf(wasp2).shotsLeft).toBe(0);
    for (const mesh of meshesOf(wasp2)) expect(mesh.parent?.visible).toBe(true);
    rig.run(1);
    expect(rig.game.errors).toEqual([]);
  });
});

describe('wasp', () => {
  const def = ENEMIES.wasp;
  const setup = (x = 18.5, z = 0.5, y = 6) => {
    const rig = createEnemyRig();
    const actor = rig.spawn('wasp', x, z, { instant: true }, y)!;
    return { rig, actor, ai: waspOf(actor), id: actor.id };
  };

  it('has a weak eye in front of its body', () => {
    const { rig, actor } = setup();
    expect(actor.spheres.map((s) => s.part).sort()).toEqual(['body', 'body', 'weak']);
    const weak = actor.spheres.find((s) => s.part === 'weak')!;
    // It faces the player at -X.
    expect(weak.center.x).toBeLessThan(actor.position.x - 0.2);
    expect(rig.hit(actor.id, 10, { part: 'weak' })).toMatchObject({ dealt: 10 * def.weakMul, crit: true });
  });

  it('holds its altitude band while it circles, and leaves it only on a run', () => {
    const { rig, actor, ai } = setup(18.5, 0.5, 6);
    let low = Infinity;
    let high = 0;
    let lowest = Infinity;
    let banked = 0;
    for (let t = 0; t < 12; t += STEP) {
      rig.step();
      lowest = Math.min(lowest, actor.position.y);
      if (ai.state === 'orbit' || ai.state === 'approach') {
        expect(ai.wantedY).toBeGreaterThanOrEqual(def.hoverMin - 1e-6);
        expect(ai.wantedY).toBeLessThanOrEqual(def.hoverMax + 1e-6);
      }
      if (ai.state === 'orbit') {
        low = Math.min(low, actor.position.y);
        high = Math.max(high, actor.position.y);
        for (const child of actor.root.children) banked = Math.max(banked, Math.abs(child.rotation.z));
      }
    }
    // In the band while it orbits (it may still be on its way back up right after a run).
    expect(low).toBeGreaterThan(def.tuning.diveAltitude! - 0.1);
    expect(high).toBeLessThan(def.hoverMax + 0.3);
    // Never lower than the floor of its dive, wherever it was.
    expect(lowest).toBeGreaterThanOrEqual(def.tuning.diveAltitude! * 0.85 - 0.02);
    // It circles at about its orbit radius and banks into the turn.
    expect(distanceToPlayer(rig, actor)).toBeGreaterThan(def.rangeMin * 0.6);
    expect(distanceToPlayer(rig, actor)).toBeLessThan(def.rangeMax);
    expect(banked).toBeGreaterThan(0.08);
    expect(rig.audio.loops.filter((l) => l.id === 'waspBuzz' && l.owner === actor.id && l.active)).toHaveLength(1);
  });

  it('climbs back into its band when it is spawned on the floor of it', () => {
    const { rig, actor, ai } = setup(14.5, 0.5, 4);
    rig.run(1.2);
    expect(actor.position.y).toBeGreaterThanOrEqual(def.hoverMin - 0.05);
    expect(ai.wantedY).toBeGreaterThanOrEqual(def.hoverMin);
  });

  it('telegraphs, takes a token, dives and stitches a burst of light bolts along its run', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'windup', 8)).toBe(true);
    expect(rig.sounds('waspTelegraph')).toHaveLength(1);
    expect(rig.enemies.tokensInUse).toBe(def.tokenCost);
    expect(rig.combat.projectiles).toHaveLength(0);

    const windup = timeWhile(rig, () => ai.state === 'windup', 2);
    expect(ai.state).toBe('run');
    expect(windup).toBeGreaterThan(def.telegraphSeconds - 0.03);
    expect(windup).toBeLessThan(def.telegraphSeconds + 0.06);
    expect(ai.shotsLeft).toBe(def.tuning.burstCount);

    const startY = actor.position.y;
    const fireTimes: number[] = [];
    let lowest = Infinity;
    let freedAt = -1;
    let t = 0;
    while (ai.state === 'run' && t < 4) {
      const before = rig.combat.projectiles.length;
      rig.step();
      t += STEP;
      if (rig.combat.projectiles.length > before) fireTimes.push(t);
      lowest = Math.min(lowest, actor.position.y);
      if (freedAt < 0 && rig.enemies.tokensInUse === 0) freedAt = t;
    }
    expect(ai.state).toBe('climb');
    expect(t).toBeLessThanOrEqual(def.tuning.runSeconds! + 0.05);

    // The burst: every bolt of it, evenly spaced, at the table's damage and speed, from its own guns.
    const bolts = rig.combat.projectiles;
    expect(bolts).toHaveLength(def.tuning.burstCount!);
    for (let i = 1; i < fireTimes.length; i++) expect(fireTimes[i]! - fireTimes[i - 1]!).toBeCloseTo(def.tuning.burstInterval!, 1);
    for (const bolt of bolts) {
      expect(bolt).toMatchObject({ kind: 'lightBolt', faction: 'enemy', ownerId: id, damage: def.damage });
      expect(Math.hypot(bolt.vx, bolt.vy, bolt.vz)).toBeCloseTo(def.projectileSpeed, 3);
      // Forward and down, toward the player.
      const toPlayer = new THREE.Vector3(rig.player.position.x - bolt.x, 0, rig.player.position.z - bolt.z).normalize();
      expect(bolt.vx * toPlayer.x + bolt.vz * toPlayer.z).toBeGreaterThan(def.projectileSpeed * 0.8);
      expect(bolt.vy).toBeLessThan(0);
      expect(bolt.y).toBeGreaterThan(def.tuning.diveAltitude! * 0.85 - 0.5);
      expect(bolt.y).toBeLessThan(def.hoverMax + 0.5);
    }
    expect(rig.sounds('waspAttack')).toHaveLength(bolts.length);
    expect(rig.fxIds('waspMuzzle')).toHaveLength(bolts.length);
    // The token goes back with the last bolt, not at the end of the pass.
    expect(freedAt).toBeGreaterThan(0);
    expect(freedAt).toBeLessThanOrEqual(fireTimes[fireTimes.length - 1]! + 1e-6);
    // It dived below its band for the pass...
    expect(lowest).toBeLessThan(Math.min(startY, def.hoverMin) - 0.3);
    expect(lowest).toBeGreaterThanOrEqual(def.tuning.diveAltitude! * 0.85 - 0.02);
    // ...and waits before the next one, back in its band.
    expect(ai.cooldown).toBeGreaterThan(def.attackCooldown * 0.8);
    expect(rig.until(() => ai.state === 'orbit', 3)).toBe(true);
    rig.run(1.5);
    expect(actor.position.y).toBeGreaterThan(def.hoverMin - 0.3);
    // Its bolts are combat's from the moment they leave: it never hurts the player itself.
    expect(rig.player.taken).toHaveLength(0);
  });

  it('calls a run off when the AI is frozen, and gives the token back', () => {
    const { rig, ai } = setup();
    expect(rig.until(() => ai.state === 'run', 8)).toBe(true);
    rig.debug.freezeAi = true;
    rig.step();
    expect(ai.state).toBe('climb');
    expect(ai.shotsLeft).toBe(0);
    expect(rig.enemies.tokensInUse).toBe(0);
    const fired = rig.combat.projectiles.length;
    rig.run(1);
    expect(rig.combat.projectiles).toHaveLength(fired);
  });

  it('spins down trailing smoke and bursts where it meets the ground, harming nobody', () => {
    const { rig, actor, ai, id } = setup(8.5, 0.5, 6);
    rig.run(0.5);
    // Right over the player's head: its wreck must not hurt him.
    rig.player.position.set(actor.position.x, 0, actor.position.z);
    const from = actor.position.y;
    const result = rig.hit(id, 1e6);
    expect(result.killed).toBe(true);
    expect(actor.dying).toBe(true);
    expect(rig.count('enemy:killed', id)).toBe(1);
    expect(rig.fxIds('deathWasp')).toHaveLength(0);
    expect(soundsOf(rig, 'waspDeath')).toHaveLength(0);
    // Its buzz was cut with everything else it owned; the whine of the fall is a new loop of its own.
    expect(rig.audio.loops.filter((l) => l.active)).toHaveLength(1);
    expect(rig.audio.loops.filter((l) => l.active)[0]).toMatchObject({ id: 'waspBuzz', owner: id });

    let last = actor.position.y;
    let fell = 0;
    while (!ai.crashed && fell < 5) {
      rig.step();
      fell += STEP;
      if (fell > 0.4 && !ai.crashed) expect(actor.position.y).toBeLessThan(last);
      last = actor.position.y;
    }
    expect(ai.crashed).toBe(true);
    // About as long as a body falls that far.
    expect(fell).toBeGreaterThan(Math.sqrt((2 * (from - 0.5)) / def.tuning.fallGravity!) * 0.6);
    expect(fell).toBeLessThan(Math.sqrt((2 * from) / def.tuning.fallGravity!) * 1.5);
    expect(actor.position.y).toBeLessThan(0.6);
    expect(rig.fxIds('enemySmoke').length).toBeGreaterThanOrEqual(3);
    const bursts = rig.fx.spawns.filter((s) => s.id === 'deathWasp');
    expect(bursts).toHaveLength(1);
    expect(bursts[0]!.y).toBeLessThan(0.8);
    expect(soundsOf(rig, 'waspDeath')).toHaveLength(1);
    expect(soundsOf(rig, 'waspDeath')[0]!.owner).toBe(0);
    expect(rig.fx.decals.filter((d) => d.kind === 'scorch')).toHaveLength(1);
    for (const loop of rig.audio.loops) expect(loop.active).toBe(false);
    // Cosmetic only.
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.player.taken).toHaveLength(0);
    // The wreck is gone at once; the actor follows when its corpse time is over.
    for (const mesh of meshesOf(actor)) expect(mesh.visible && mesh.parent!.visible).toBe(false);
    const smoke = rig.fxIds('enemySmoke').length;
    expect(rig.until(() => rig.enemies.list.length === 0, 12)).toBe(true);
    expect(rig.fxIds('enemySmoke')).toHaveLength(smoke);
    expect(rig.fxIds('deathWasp')).toHaveLength(1);
    expect(rig.count('enemy:killed', id)).toBe(1);
    expect(rig.game.errors).toEqual([]);
  });

  it('falls on the world clock and still bursts before its corpse is cleared (Overclock)', () => {
    const { rig, actor, ai, id } = setup(8.5, 0.5, 8);
    rig.run(0.3);
    rig.time.scale = 0.4;
    rig.hit(id, 1e6);
    const from = actor.position.y;
    let fell = 0;
    while (!ai.crashed && rig.enemies.list.length > 0 && fell < 12) {
      rig.step();
      fell += STEP;
    }
    expect(ai.crashed).toBe(true);
    expect(actor.position.y).toBeLessThan(0.6);
    // Real seconds: the fall is slowed with the world.
    expect(fell).toBeGreaterThan((Math.sqrt((2 * (from - 0.5)) / def.tuning.fallGravity!) * 0.6) / 0.4);
    expect(rig.fxIds('deathWasp')).toHaveLength(1);
    expect(rig.until(() => rig.enemies.list.length === 0, 12)).toBe(true);
  });
});

describe('lancer', () => {
  const def = ENEMIES.lancer;
  const telegraph = def.telegraphSeconds;
  const lock = def.tuning.lockSeconds!;
  /** A wall across the firing line, beyond the player as seen from a lancer east of him. */
  const WALL_BEHIND = { minX: -4, minY: 0, minZ: -3, maxX: -3.5, maxY: 4, maxZ: 4 };
  const setup = (boxes: (typeof WALL_BEHIND)[] = [], x = 30.5, z = 0.5) => {
    const rig = createEnemyRig({ boxes });
    const actor = rig.spawn('lancer', x, z, { instant: true })!;
    return { rig, actor, ai: lancerOf(actor), id: actor.id };
  };

  it('has a glowing lens as its weak point, up front on the head', () => {
    const { rig, actor } = setup();
    const weak = actor.spheres.filter((s) => s.part === 'weak');
    expect(weak).toHaveLength(1);
    expect(actor.spheres.length).toBe(4);
    expect(weak[0]!.center.x).toBeLessThan(actor.position.x - 0.5);
    expect(weak[0]!.center.y).toBeGreaterThan(actor.aimPoint.y);
    expect(rig.hit(actor.id, 10, { part: 'weak' })).toMatchObject({ dealt: 10 * def.weakMul, crit: true });
    expect(rig.hit(actor.id, 10)).toMatchObject({ dealt: 10, crit: false });
  });

  it('plants where it has a line, then tracks, locks and fires on the table timing', () => {
    const { rig, actor, ai, id } = setup();
    // In its band with a clear line: it plants on the spot.
    expect(rig.until(() => ai.state === 'ready', 2)).toBe(true);
    expect(distanceToPlayer(rig, actor)).toBeCloseTo(30, 0);
    expect(rig.fx.beams).toHaveLength(0);
    expect(rig.until(() => ai.state === 'track', 4)).toBe(true);
    expect(rig.enemies.tokensInUse).toBe(def.tokenCost);
    expect(rig.sounds('lancerTelegraph')).toHaveLength(1);
    const laser = rig.fx.beams[0]!;
    expect(laser).toMatchObject({ kind: 'lockLaser', owner: id, seconds: 0, active: true, color: def.accent });

    // TRACK: the laser follows the player; nothing hurts yet.
    let tracked = 0;
    while (ai.state === 'track' && tracked < 4) {
      rig.step();
      tracked += STEP;
      if (tracked > 0.5 && ai.state === 'track') {
        expect(ai.aimAt.distanceTo(rig.player.center)).toBeLessThan(0.2);
        // From the lens, through the tracked point, to whatever the beam would stop at.
        expect(laser.from.distanceTo(actor.aimPoint)).toBeLessThan(1.6);
        expect(laser.to.x).toBeLessThan(rig.player.position.x);
      }
    }
    expect(ai.state).toBe('lock');
    expect(tracked).toBeGreaterThan(telegraph - lock - 0.03);
    expect(tracked).toBeLessThan(telegraph - lock + 0.05);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.fx.beams).toHaveLength(1);

    // LOCK: the colour changes, the lock sound plays, the line holds still.
    expect(laser.color).toBe(PALETTE.hazard);
    expect(laser.intensity).toBe(1);
    expect(rig.sounds('lancerLock')).toHaveLength(1);
    const held = ai.aimAt.clone();
    const locked = timeWhile(rig, () => ai.state === 'lock', 2);
    expect(locked).toBeGreaterThan(lock - 0.03);
    expect(locked).toBeLessThan(lock + 0.05);
    expect(ai.aimAt.distanceTo(held)).toBe(0);

    // FIRE: one hit of the table's damage, through combat, as a laser from this lancer.
    expect(ai.state).toBe('recover');
    expect(rig.player.taken).toHaveLength(1);
    expect(rig.player.taken[0]).toMatchObject({ amount: def.damage, type: 'laser', faction: 'enemy', sourceId: id, weapon: 'enemy' });
    expect(rig.player.taken[0]!.point.distanceTo(rig.player.center)).toBeLessThan(1);
    expect(laser.active).toBe(false);
    const shot = rig.fx.beams.filter((b) => b.kind === 'laser');
    expect(shot).toHaveLength(1);
    expect(shot[0]!.seconds).toBeGreaterThan(0);
    expect(shot[0]!.owner).toBe(0);
    expect(rig.sounds('lancerAttack')).toHaveLength(1);
    expect(rig.fxIds('lancerMuzzle')).toHaveLength(1);
    expect(rig.fxIds('lancerCharge').length).toBeGreaterThanOrEqual(5);
    // Where the beam met the world behind him: the shared impact, its sound and a burn.
    expect(rig.fxIds('impactLaser')).toHaveLength(1);
    expect(rig.sounds('impact')).toHaveLength(1);
    expect(rig.fx.decals.filter((d) => d.kind === 'plasmaBurn')).toHaveLength(1);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(ai.shots).toBe(1);
    expect(ai.cooldown).toBeGreaterThan(def.attackCooldown * 0.85);
    for (const loop of rig.audio.loops) expect(loop.active).toBe(false);
    expect(rig.game.errors).toEqual([]);
  });

  it('trails a moving target, so a steady strafe walks out of the beam', () => {
    const { rig, ai } = setup();
    expect(rig.until(() => ai.state === 'track', 6)).toBe(true);
    // Strafing across its line at 7 m/s for the whole charge.
    const strafe = (): void => {
      rig.player.velocity.set(0, 0, 7);
      rig.player.position.z += 7 * STEP;
    };
    let trailed = 0;
    while (ai.state === 'track') {
      strafe();
      rig.step();
      trailed = rig.player.center.z - ai.aimAt.z;
    }
    expect(trailed).toBeGreaterThan(7 * def.tuning.trackLag! * 0.7);
    expect(trailed).toBeLessThan(7 * def.tuning.trackLag! * 1.4);
    while (ai.state === 'lock') {
      strafe();
      rig.step();
    }
    expect(ai.state).toBe('recover');
    expect(rig.sounds('lancerAttack')).toHaveLength(1);
    expect(rig.player.taken).toHaveLength(0);
  });

  it('misses a player who leaves the locked line', () => {
    const { rig, ai } = setup();
    expect(rig.until(() => ai.state === 'lock', 8)).toBe(true);
    rig.player.position.z += 3;
    timeWhile(rig, () => ai.state === 'lock', 2);
    expect(ai.state).toBe('recover');
    expect(rig.fx.beams.filter((b) => b.kind === 'laser')).toHaveLength(1);
    expect(rig.player.taken).toHaveLength(0);
  });

  it('does not hurt a player who is still on the line but behind cover', () => {
    // Control: without the wall, a player who backs away along the line is hit.
    const open = setup();
    expect(open.rig.until(() => open.ai.state === 'lock', 8)).toBe(true);
    open.rig.player.position.x = -6;
    timeWhile(open.rig, () => open.ai.state === 'lock', 2);
    expect(open.rig.player.taken).toHaveLength(1);

    // With the wall between: the beam stops at it.
    const { rig, ai } = setup([WALL_BEHIND]);
    expect(rig.until(() => ai.state === 'lock', 8)).toBe(true);
    rig.player.position.x = -6;
    timeWhile(rig, () => ai.state === 'lock', 2);
    expect(ai.state).toBe('recover');
    expect(rig.player.taken).toHaveLength(0);
    const shot = rig.fx.beams.find((b) => b.kind === 'laser')!;
    expect(shot.to.x).toBeCloseTo(WALL_BEHIND.maxX, 1);
    const burn = rig.fx.decals.find((d) => d.kind === 'plasmaBurn')!;
    expect(burn.x).toBeCloseTo(WALL_BEHIND.maxX, 1);
    expect(rig.fxIds('impactLaser')).toHaveLength(1);
  });

  it('does not start a charge without a line of fire, and looks for another perch', () => {
    const wall = { minX: 12, minY: 0, minZ: -6, maxX: 13, maxY: 4, maxZ: 7 };
    const { rig, actor, ai } = setup([wall]);
    const start = actor.position.clone();
    // No line from where it stands: it walks to a point that has one before it ever charges.
    let charged = false;
    let walked = false;
    for (let t = 0; t < 30 && !charged; t += STEP) {
      rig.step();
      if (ai.state === 'walk') walked = true;
      if (ai.state === 'track') charged = true;
      else expect(rig.fx.beams).toHaveLength(0);
    }
    expect(walked).toBe(true);
    expect(charged).toBe(true);
    expect(actor.position.distanceTo(start)).toBeGreaterThan(3);
    const lens = actor.spheres.find((s) => s.part === 'weak')!.center;
    expect(rig.collision.lineOfSight(lens, rig.player.center)).toBe(true);
    expect(distanceToPlayer(rig, actor)).toBeLessThanOrEqual(def.rangeMax);
  });

  it('relocates after its shots from one perch', () => {
    const { rig, actor, ai } = setup();
    const perch = actor.position.clone();
    const shots = def.tuning.shotsPerPerch!;
    expect(rig.until(() => rig.sounds('lancerAttack').length === shots, 30)).toBe(true);
    expect(actor.position.distanceTo(perch)).toBeLessThan(0.5);
    expect(rig.fxIds('lancerRelocate')).toHaveLength(0);
    expect(rig.until(() => ai.state === 'walk', 4)).toBe(true);
    expect(rig.fxIds('lancerRelocate')).toHaveLength(1);
    expect(rig.sounds('lancerRelocate')).toHaveLength(1);
    expect(ai.shots).toBe(0);
    // It walks on three legs to a new perch in its band, plants, and goes on.
    expect(rig.until(() => ai.state === 'ready', 25)).toBe(true);
    expect(actor.position.distanceTo(perch)).toBeGreaterThanOrEqual(def.tuning.relocateMin! - 1);
    expect(distanceToPlayer(rig, actor)).toBeLessThanOrEqual(def.rangeMax);
    expect(actor.position.y).toBeCloseTo(0, 2);
    expect(rig.until(() => rig.sounds('lancerAttack').length === shots + 1, 12)).toBe(true);
  });

  it('gives up its perch when it is rushed, once', () => {
    const { rig, actor, ai } = setup();
    expect(rig.until(() => ai.state === 'ready', 2)).toBe(true);
    const perch = actor.position.clone();
    rig.player.position.set(actor.position.x - 5, 0, actor.position.z);
    rig.step();
    rig.step();
    expect(['seek', 'walk']).toContain(ai.state);
    expect(rig.until(() => ai.state === 'walk', 5)).toBe(true);
    expect(rig.fxIds('lancerRelocate')).toHaveLength(1);
    // It hurries away.
    rig.run(0.6);
    expect(Math.hypot(actor.velocity.x, actor.velocity.z)).toBeGreaterThan(def.speed * 1.1);
    expect(rig.until(() => ai.state === 'ready', 25)).toBe(true);
    expect(actor.position.distanceTo(perch)).toBeGreaterThan(5);
    // Rushed again right away: this time it stands its ground and shoots.
    rig.player.position.set(actor.position.x - 5, 0, actor.position.z);
    expect(rig.until(() => ai.state === 'track', def.tuning.rushCooldown! - 1)).toBe(true);
    expect(rig.fxIds('lancerRelocate')).toHaveLength(1);
    // Only for a while: with the player still on top of it after that, it moves again.
    expect(rig.until(() => rig.fxIds('lancerRelocate').length === 2, def.tuning.rushCooldown! + 6)).toBe(true);
  });

  it('loses its charge to a stun: laser off, token back, nobody hurt', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.until(() => ai.state === 'track', 6)).toBe(true);
    rig.run(0.5);
    const laser = rig.fx.beams[0]!;
    rig.hit(id, 1, { type: 'melee' });
    expect(actor.stun).toBeGreaterThan(0);
    rig.step();
    expect(ai.state).toBe('ready');
    expect(laser.active).toBe(false);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(ai.cooldown).toBeGreaterThan(0.5);
    rig.run(0.7);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.sounds('lancerAttack')).toHaveLength(0);
    // It charges again afterwards.
    expect(rig.until(() => ai.state === 'track', 4)).toBe(true);
  });

  it('is thrown off its target by a hit while it tracks, not once it has locked', () => {
    const { rig, ai, id } = setup();
    expect(rig.until(() => ai.state === 'track', 6)).toBe(true);
    rig.run(0.6);
    expect(ai.aimAt.distanceTo(rig.player.center)).toBeLessThan(0.05);
    rig.hit(id, 5);
    expect(ai.aimAt.distanceTo(rig.player.center)).toBeGreaterThan(0.1);
    expect(rig.sounds('lancerHurt')).toHaveLength(1);
    expect(rig.until(() => ai.state === 'lock', 3)).toBe(true);
    const held = ai.aimAt.clone();
    rig.hit(id, 5);
    expect(ai.aimAt.distanceTo(held)).toBe(0);
  });

  it('dies mid-charge without firing: the manager cuts its laser and its whine', () => {
    const { rig, ai, id } = setup();
    expect(rig.until(() => ai.state === 'lock', 8)).toBe(true);
    rig.hit(id, 1e6);
    expect(rig.enemies.list).toHaveLength(0);
    for (const beam of rig.fx.beams) expect(beam.active).toBe(false);
    for (const loop of rig.audio.loops) expect(loop.active).toBe(false);
    expect(rig.enemies.tokensInUse).toBe(0);
    rig.run(1);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.fx.beams.filter((b) => b.kind === 'laser')).toHaveLength(0);
  });

  it('stands down when the AI is frozen in the middle of a charge', () => {
    const { rig, ai } = setup();
    expect(rig.until(() => ai.state === 'lock', 8)).toBe(true);
    rig.debug.freezeAi = true;
    rig.step();
    expect(ai.state).toBe('ready');
    expect(rig.enemies.tokensInUse).toBe(0);
    rig.run(1);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.sounds('lancerAttack')).toHaveLength(0);
  });
});

describe('bulwark', () => {
  const def = ENEMIES.bulwark;
  const tune = def.tuning;
  const setup = (x = 15.5, z = 0.5, boxes: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }[] = []) => {
    const rig = createEnemyRig({ boxes });
    const actor = rig.spawn('bulwark', x, z, { instant: true })!;
    return { rig, actor, ai: bulwarkOf(actor), id: actor.id };
  };
  const plates = (actor: ManagedActor) => actor.spheres.filter((s) => s.part === 'shield');

  it('is built as the table says: shield plates in front, vents behind, armour on legs and shoulders', () => {
    const { actor, ai } = setup();
    expect(ai.shield).toBe(tune.shieldHp);
    expect(ai.shieldUp).toBe(true);
    expect(plates(actor).length).toBeGreaterThanOrEqual(3);
    // It faces the player at -X: plates on that side, vents on the other.
    for (const plate of plates(actor)) {
      expect(plate.enabled).toBe(true);
      expect(plate.center.x).toBeLessThan(actor.position.x - 0.7);
    }
    const vents = actor.spheres.filter((s) => s.part === 'weak');
    expect(vents).toHaveLength(2);
    for (const vent of vents) expect(vent.center.x).toBeGreaterThan(actor.position.x + 0.8);
    expect(actor.spheres.filter((s) => s.part === 'armor').length).toBeGreaterThanOrEqual(2);
    expect(actor.spheres.filter((s) => s.part === 'body').length).toBeGreaterThanOrEqual(1);
    // As tall as its row says.
    const top = Math.max(...actor.spheres.map((s) => s.center.y + s.radius));
    expect(top).toBeGreaterThan(def.height * 0.85);
    expect(top).toBeLessThan(def.height * 1.25);
  });

  it('soaks every hit from inside its frontal arc and reports it as a shield hit', () => {
    const { rig, actor, ai, id } = setup();
    for (const part of ['shield', 'body', 'weak', 'armor'] as const) {
      const before = ai.shield;
      const result = rig.hit(id, 20, { ...FROM_FRONT, part });
      expect(result, part).toMatchObject({ dealt: 20, healthDamage: 0, shieldDamage: 20, part: 'shield', crit: false, absorbed: true, killed: false });
      expect(ai.shield, part).toBe(before - 20);
    }
    expect(actor.hp).toBe(def.hp);
    // The edge of the arc, either side of straight ahead (it faces -X: a shot from there flies along +X).
    const from = (angle: number) => ({ dir: new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)) });
    const inside = tune.shieldArc! - 0.08;
    const outside = tune.shieldArc! + 0.08;
    expect(rig.hit(id, 10, from(inside)).part).toBe('shield');
    expect(rig.hit(id, 10, from(-inside)).part).toBe('shield');
    expect(rig.hit(id, 10, from(outside))).toMatchObject({ part: 'body', healthDamage: 10, shieldDamage: 0 });
    expect(rig.hit(id, 10, from(-outside))).toMatchObject({ part: 'body', healthDamage: 10, shieldDamage: 0 });
    // A hit without a direction is judged by where it struck; with neither it is not covered.
    const struck = { point: new THREE.Vector3(actor.position.x - 2, 1.5, actor.position.z) };
    expect(rig.hit(id, 10, struck).part).toBe('shield');
    expect(rig.hit(id, 10)).toMatchObject({ part: 'body', healthDamage: 10 });
    // Shield hits are not hurt: no flinch sound for them, one for the frame hits.
    expect(rig.sounds('bulwarkHurt')).toHaveLength(1);
    expect(rig.count('enemy:damaged', id)).toBe(10);
  });

  it('is open from behind: vents take the weak multiplier, a clipped plate counts as the frame', () => {
    const { rig, actor, ai, id } = setup();
    expect(rig.hit(id, 20, { ...FROM_BEHIND, part: 'weak' })).toMatchObject({ dealt: 20 * def.weakMul, crit: true, part: 'weak', shieldDamage: 0 });
    expect(rig.hit(id, 20, { ...FROM_BEHIND, part: 'body' })).toMatchObject({ dealt: 20, crit: false, part: 'body' });
    expect(rig.hit(id, 20, { ...FROM_BEHIND, part: 'armor' })).toMatchObject({ dealt: 20 * def.armorMul, part: 'armor' });
    // A shot from outside the arc that clips a shield plate lands on the frame, in full.
    expect(rig.hit(id, 20, { ...FROM_BEHIND, part: 'shield' })).toMatchObject({ dealt: 20, healthDamage: 20, part: 'body', absorbed: false });
    expect(ai.shield).toBe(tune.shieldHp);
    expect(actor.hp).toBe(def.hp - 20 * def.weakMul - 20 - 20 * def.armorMul - 20);
  });

  it('breaks on the hit that empties the pool: the rest goes through and it staggers', () => {
    const { rig, actor, ai, id } = setup();
    // In the middle of a wind-up, so that there is something to interrupt.
    expect(rig.until(() => ai.attack === 'mortarWindup', 8)).toBe(true);
    expect(rig.enemies.tokensInUse).toBe(def.tokenCost);
    rig.hit(id, tune.shieldHp! - 50, FROM_FRONT);
    expect(ai.shieldUp).toBe(true);
    expect(ai.attack).toBe('mortarWindup');
    const shakes = rig.player.shakes.length;
    const result = rig.hit(id, 120, FROM_FRONT);
    expect(result).toMatchObject({ dealt: 120, shieldDamage: 50, healthDamage: 70, part: 'shield', killed: false });
    expect(actor.hp).toBe(def.hp - 70);
    expect(ai.shield).toBe(0);
    expect(ai.shieldUp).toBe(false);
    expect(ai.staggered).toBe(true);
    expect(rig.fxIds('bulwarkShieldBreak')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkShieldBreak')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkShieldBreak')[0]!.owner).toBe(id);
    expect(rig.player.shakes.length).toBeGreaterThan(shakes);
    for (const plate of plates(actor)) expect(plate.enabled).toBe(false);
    // Whatever it was doing is over: token back, no shell leaves the tubes.
    expect(rig.enemies.tokensInUse).toBe(0);
    for (const loop of rig.audio.loops) if (loop.id === 'bulwarkShieldHum') expect(loop.active).toBe(false);

    // The stagger is its own state: about 2.5 s without a step, a turn or an attack, and not a stun.
    const at = actor.position.clone();
    const yaw = actor.yaw;
    let staggered = 0;
    while (ai.staggered && staggered < 5) {
      rig.step();
      staggered += STEP;
      expect(actor.stun).toBe(0);
    }
    expect(staggered).toBeGreaterThan(tune.staggerSeconds! - 0.05);
    expect(staggered).toBeLessThan(tune.staggerSeconds! + 0.05);
    expect(actor.position.distanceTo(at)).toBeLessThan(0.01);
    expect(actor.yaw).toBe(yaw);
    expect(rig.combat.projectiles).toHaveLength(0);
    expect(rig.fx.telegraphs.every((t) => !t.active)).toBe(true);
    // Open from the front while the shield is down.
    expect(rig.hit(id, 10, FROM_FRONT)).toMatchObject({ healthDamage: 10, shieldDamage: 0, part: 'body' });
    expect(rig.fxIds('bulwarkShieldBreak')).toHaveLength(1);
  });

  it('recharges after its delay, and a broken shield comes back at its restore share', () => {
    const { rig, actor, ai, id } = setup();
    rig.hit(id, 100, FROM_FRONT);
    rig.run(tune.shieldRegenDelay! - 0.1);
    expect(ai.shield).toBe(tune.shieldHp! - 100);
    rig.run(1.1);
    expect(ai.shield).toBeGreaterThan(tune.shieldHp! - 100 + tune.shieldRegenRate! * 0.9);
    expect(ai.shield).toBeLessThan(tune.shieldHp! - 100 + tune.shieldRegenRate! * 1.2);
    expect(rig.fxIds('bulwarkShieldRestore')).toHaveLength(0);

    rig.hit(id, ai.shield + 1, FROM_FRONT);
    expect(ai.shieldUp).toBe(false);
    expect(actor.alive).toBe(true);
    const offline = timeWhile(rig, () => !ai.shieldUp, 20);
    const expected = tune.shieldRegenDelay! + (tune.shieldHp! * tune.shieldRestore!) / tune.shieldRegenRate!;
    expect(offline).toBeGreaterThan(expected - 0.1);
    expect(offline).toBeLessThan(expected + 0.1);
    expect(ai.shield).toBeGreaterThanOrEqual(tune.shieldHp! * tune.shieldRestore!);
    expect(ai.shield).toBeLessThan(tune.shieldHp! * tune.shieldRestore! + 2);
    expect(rig.fxIds('bulwarkShieldRestore')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkShieldRestore')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkShieldRestore')[0]!.owner).toBe(id);
    for (const plate of plates(actor)) expect(plate.enabled).toBe(true);
    expect(rig.hit(id, 10, FROM_FRONT).part).toBe('shield');
    // It keeps filling to the top.
    rig.run(tune.shieldRegenDelay! + 4);
    expect(ai.shield).toBe(tune.shieldHp);
  });

  it('braces, takes a token and lobs a volley that combat flies and marks', () => {
    const { rig, ai, id } = setup();
    expect(rig.until(() => ai.attack === 'mortarWindup', 8)).toBe(true);
    expect(rig.sounds('bulwarkTelegraph')).toHaveLength(1);
    expect(rig.enemies.tokensInUse).toBe(def.tokenCost);
    expect(rig.combat.projectiles).toHaveLength(0);
    const windup = timeWhile(rig, () => ai.attack === 'mortarWindup', 3);
    expect(windup).toBeGreaterThan(tune.mortarWindup! - 0.03);
    expect(windup).toBeLessThan(tune.mortarWindup! + 0.05);

    const times: number[] = [];
    let t = 0;
    while (ai.attack === 'volley' && t < 4) {
      const before = rig.combat.projectiles.length;
      rig.step();
      t += STEP;
      if (rig.combat.projectiles.length > before) times.push(t);
      if (ai.attack === 'volley') expect(rig.enemies.tokensInUse).toBe(def.tokenCost);
    }
    expect(ai.attack).toBe('recover');
    expect(rig.enemies.tokensInUse).toBe(0);
    const shells = rig.combat.projectiles;
    expect(shells).toHaveLength(tune.mortarCount!);
    expect(times[1]! - times[0]!).toBeCloseTo(tune.mortarInterval!, 1);
    for (const shell of shells) {
      expect(shell).toMatchObject({
        kind: 'mortar',
        faction: 'enemy',
        ownerId: id,
        damage: def.damage,
        splashDamage: def.damage,
        splashRadius: tune.mortarRadius,
        landingTelegraph: tune.mortarRadius,
        gravity: tune.mortarGravity,
      });
      // Out of the tubes on its shoulders, upward.
      expect(shell.y).toBeGreaterThan(2.4);
      expect(shell.vy).toBeGreaterThan(5);
      // It comes down on the floor after exactly its flight time, within its scatter of the target.
      const at = landing(shell, tune.mortarSeconds!);
      expect(Math.abs(at.y)).toBeLessThan(0.02);
      expect(Math.abs(at.x - rig.player.position.x)).toBeLessThanOrEqual(tune.mortarScatter! + 1e-6);
      expect(Math.abs(at.z - rig.player.position.z)).toBeLessThanOrEqual(tune.mortarScatter! + 1e-6);
    }
    expect(rig.fxIds('bulwarkMortarMuzzle')).toHaveLength(shells.length);
    expect(rig.sounds('bulwarkAttack')).toHaveLength(shells.length);
    // The ground marker, the whistle, the trail and the blast are combat's: nothing of them from the kind.
    expect(rig.fx.telegraphs).toHaveLength(0);
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.sounds('mortar')).toHaveLength(0);
    expect(ai.cooldown).toBeGreaterThan(def.attackCooldown * 0.85);
    expect(rig.game.errors).toEqual([]);
  });

  it('leads a moving target with its first shell and drops the second where he stands', () => {
    const { rig, ai } = setup();
    rig.player.velocity.set(0, 0, 5);
    expect(rig.until(() => rig.combat.projectiles.length === tune.mortarCount, 12)).toBe(true);
    void ai;
    const [first, second] = rig.combat.projectiles as [RigProjectile, RigProjectile];
    const lead = 5 * tune.mortarSeconds! * tune.mortarLead!;
    const a = landing(first, tune.mortarSeconds!);
    expect(Math.abs(a.z - (rig.player.position.z + lead))).toBeLessThanOrEqual(tune.mortarScatter! + 1e-6);
    expect(Math.abs(a.x - rig.player.position.x)).toBeLessThanOrEqual(tune.mortarScatter! + 1e-6);
    const b = landing(second, tune.mortarSeconds!);
    expect(Math.abs(b.z - rig.player.position.z)).toBeLessThanOrEqual(tune.mortarScatter! + 1e-6);
    // Between them they bracket him: one ahead of his run, one on him.
    expect(a.z - b.z).toBeGreaterThan(lead - 2 * tune.mortarScatter!);
  });

  it('flattens its arc under a roof, and holds its fire where no arc is free', () => {
    const roof = (y: number) => ({ minX: -12, minY: y, minZ: -12, maxX: 32, maxY: y + 0.4, maxZ: 12 });
    const high = setup(15.5, 0.5, [roof(5)]);
    expect(high.rig.until(() => high.rig.combat.projectiles.length > 0, 12)).toBe(true);
    for (const shell of high.rig.combat.projectiles) {
      expect(shell.gravity).toBe(tune.mortarLowGravity);
      expect(Math.abs(landing(shell, tune.mortarSeconds!).y)).toBeLessThan(0.02);
    }

    // Too low for any arc: it does not even brace, takes no token, and closes in instead.
    const low = setup(15.5, 0.5, [roof(3.5)]);
    let top = 0;
    for (let t = 0; t < 8; t += STEP) {
      low.rig.step();
      top = Math.max(top, low.rig.enemies.tokensInUse);
      expect(['idle', 'recover']).toContain(low.ai.attack);
    }
    expect(low.rig.combat.projectiles).toHaveLength(0);
    expect(top).toBe(0);
    expect(low.rig.sounds('bulwarkTelegraph')).toHaveLength(0);
    expect(distanceToPlayer(low.rig, low.actor)).toBeLessThan(def.rangeMin + 0.5);
  });

  it('stomps a target that comes close: the ring on the floor is the damage front', () => {
    const { rig, actor, ai, id } = setup(12.5, 0.5);
    rig.run(1.2);
    expect(ai.attack).toBe('idle');
    const dist = 3.6;
    rig.player.position.set(actor.position.x - dist, 0, actor.position.z);
    expect(rig.until(() => ai.attack === 'stompWindup', 2)).toBe(true);
    // The telegraph: a circle of the stomp's radius that fills over the wind-up. No token for a stomp.
    const circle = rig.fx.telegraphs[0]!;
    expect(circle).toMatchObject({ kind: 'circle', owner: id, radius: tune.stompRadius, seconds: tune.stompWindup, active: true });
    expect(Math.hypot(circle.x - actor.position.x, circle.z - actor.position.z)).toBeLessThan(0.05);
    expect(rig.sounds('bulwarkTelegraph')).toHaveLength(1);
    expect(rig.enemies.tokensInUse).toBe(0);
    const windup = timeWhile(rig, () => ai.attack === 'stompWindup', 3);
    expect(windup).toBeGreaterThan(tune.stompWindup! - 0.03);
    expect(windup).toBeLessThan(tune.stompWindup! + 0.05);
    expect(rig.player.taken).toHaveLength(0);

    // The slam.
    expect(ai.attack).toBe('ring');
    expect(rig.fxIds('bulwarkStomp')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkStomp')).toHaveLength(1);
    expect(rig.player.shakes.some((s) => s.trauma >= 0.5)).toBe(true);
    const ring = rig.fx.telegraphs.find((t) => t.kind === 'shock')!;
    expect(ring).toMatchObject({ owner: id, seconds: 0, active: true });

    // The front runs out at its speed; the player is hit in the step it reaches him, once.
    let ran = 0;
    let hitAt = -1;
    let radiusAtHit = 0;
    let last = ring.radius;
    while (ai.attack === 'ring' && ran < 3) {
      rig.step();
      ran += STEP;
      if (ring.active) {
        expect(ring.radius).toBeGreaterThanOrEqual(last);
        expect(ring.radius - last).toBeLessThanOrEqual(tune.stompSpeed! * STEP + 1e-6);
        expect(ring.radius).toBeCloseTo(ai.front, 6);
        last = ring.radius;
      }
      if (hitAt < 0 && rig.player.taken.length > 0) {
        hitAt = ran;
        radiusAtHit = last;
      }
    }
    expect(rig.player.taken).toHaveLength(1);
    expect(rig.player.taken[0]).toMatchObject({ amount: tune.stompDamage, type: 'shock', faction: 'enemy', sourceId: id, knockback: tune.stompKnockback });
    // Knocked away from the machine, and up.
    expect(rig.player.taken[0]!.dir.x).toBeLessThan(-0.5);
    expect(rig.player.taken[0]!.dir.y).toBeGreaterThan(0);
    // The drawn ring had just reached his near side.
    expect(radiusAtHit).toBeGreaterThanOrEqual(dist - 0.35 - 1e-6);
    expect(radiusAtHit).toBeLessThanOrEqual(dist - 0.35 + tune.stompSpeed! * STEP + 1e-6);
    expect(hitAt).toBeCloseTo((dist - 0.35 - def.radius) / tune.stompSpeed!, 1);
    // It ends at its full radius, and the stomp cools down.
    expect(last).toBeGreaterThanOrEqual(tune.stompRadius! - tune.stompSpeed! * STEP - 1e-6);
    expect(ran).toBeCloseTo((tune.stompRadius! - def.radius) / tune.stompSpeed!, 1);
    expect(ring.active).toBe(false);
    expect(ai.front).toBe(0);
    expect(ai.attack).toBe('recover');
    expect(ai.stompCooldown).toBeGreaterThan(tune.stompCooldown! - 0.1);
    // No mortars at this range, and no second stomp before the cooldown.
    rig.run(tune.stompCooldown! - 1);
    expect(rig.combat.projectiles).toHaveLength(0);
    expect(rig.fxIds('bulwarkStomp')).toHaveLength(1);
    expect(rig.until(() => ai.attack === 'stompWindup', 2)).toBe(true);
  });

  it('is jumped over: a player in the air when the front passes is not hit', () => {
    const { rig, actor, ai } = setup(12.5, 0.5);
    rig.run(1.2);
    rig.player.position.set(actor.position.x - 3.6, 0, actor.position.z);
    expect(rig.until(() => ai.attack === 'ring', 4)).toBe(true);
    rig.player.position.y = tune.stompHeight! + 0.3;
    timeWhile(rig, () => ai.attack === 'ring', 3);
    expect(ai.attack).toBe('recover');
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.fxIds('bulwarkStomp')).toHaveLength(1);
  });

  it('turns slowly enough to be flanked, and walks with footfalls that shake the camera', () => {
    const { rig, actor, id } = setup(30.5, 0.5);
    // Walking in from far away.
    rig.run(4);
    const steps = soundsOf(rig, 'bulwarkStep');
    expect(steps.length).toBeGreaterThanOrEqual(4);
    for (const s of steps) expect(s.owner).toBe(id);
    expect(rig.player.shakes.filter((s) => s.trauma > 0 && s.trauma <= 0.3).length).toBeGreaterThanOrEqual(steps.length);
    const covered = 30 - distanceToPlayer(rig, actor);
    expect(covered).toBeGreaterThan(def.speed * 4 * 0.6);
    expect(covered).toBeLessThanOrEqual(def.speed * 4 * 1.02);
    expect(actor.position.y).toBeCloseTo(0, 3);
    expect(rig.audio.loops.filter((l) => l.id === 'bulwarkServo' && l.owner === id && l.active)).toHaveLength(1);
    expect(rig.audio.loops.filter((l) => l.id === 'bulwarkShieldHum' && l.owner === id && l.active)).toHaveLength(1);

    // The player gets behind it: it comes about at its turn rate, no faster.
    const yaw = actor.yaw;
    rig.player.position.set(actor.position.x + 9, 0, actor.position.z + 0.5);
    let turned = 0;
    let previous = yaw;
    for (let t = 0; t < 1; t += STEP) {
      rig.step();
      const d = Math.abs(Math.atan2(Math.sin(actor.yaw - previous), Math.cos(actor.yaw - previous)));
      expect(d).toBeLessThanOrEqual(tune.turnRate! * STEP + 1e-6);
      turned += d;
      previous = actor.yaw;
    }
    expect(turned).toBeGreaterThan(tune.turnRate! * 0.7);
    expect(turned).toBeLessThanOrEqual(tune.turnRate! + 1e-3);
    // For that second its back was toward the player: the vents were his to shoot.
    const vent = actor.spheres.find((s) => s.part === 'weak')!;
    expect(vent.center.x).toBeGreaterThan(actor.position.x);
  });

  it('enrages below its health threshold: one more shell, shorter pauses', () => {
    const { rig, actor, ai, id } = setup();
    rig.hit(id, def.hp * (1 - tune.enrageHealth!) - 10, FROM_BEHIND);
    rig.step();
    expect(ai.enraged).toBe(false);
    rig.hit(id, 20, FROM_BEHIND);
    rig.step();
    expect(ai.enraged).toBe(true);
    expect(actor.hp).toBeLessThan(def.hp * tune.enrageHealth!);
    expect(rig.sounds('bulwarkIdle').length).toBeGreaterThanOrEqual(1);
    expect(rig.until(() => ai.attack === 'recover', 12)).toBe(true);
    expect(rig.combat.projectiles).toHaveLength(tune.mortarCount! + tune.enrageMortars!);
    expect(ai.cooldown).toBeLessThanOrEqual(def.attackCooldown * 1.15 * tune.enrageCooldownMul! + 1e-6);
    // Once: it does not roar again on every hit.
    const roars = rig.sounds('bulwarkIdle').length;
    rig.hit(id, 5, FROM_BEHIND);
    rig.step();
    expect(rig.sounds('bulwarkIdle').length).toBe(roars);
  });

  it('dies a short staged death on the player clock, and its burst harms nobody', () => {
    const { rig, actor, id } = setup(6.5, 0.5);
    rig.run(0.5);
    rig.time.scale = 0.4;
    const result = rig.hit(id, 1e6, FROM_BEHIND);
    expect(result.killed).toBe(true);
    expect(actor.dying).toBe(true);
    expect(rig.count('enemy:killed', id)).toBe(1);
    expect(rig.fxIds('deathBulwark')).toHaveLength(0);
    for (const plate of plates(actor)) expect(plate.enabled).toBe(false);
    for (const loop of rig.audio.loops) expect(loop.active).toBe(false);
    rig.run(tune.deathSeconds! - 0.1);
    expect(rig.fxIds('deathBulwark')).toHaveLength(0);
    expect(actor.dying).toBe(true);
    expect(rig.fxIds('enemySparks').length).toBeGreaterThanOrEqual(3);
    rig.run(0.12);
    expect(rig.fxIds('deathBulwark')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkDeath')).toHaveLength(1);
    expect(soundsOf(rig, 'bulwarkDeath')[0]!.owner).toBe(0);
    expect(rig.fx.decals.filter((d) => d.kind === 'scorch')).toHaveLength(1);
    expect(rig.player.shakes.some((s) => s.trauma >= 0.7)).toBe(true);
    expect(rig.until(() => rig.enemies.list.length === 0, 1)).toBe(true);
    expect(rig.combat.explosions).toHaveLength(0);
    expect(rig.player.taken).toHaveLength(0);
    expect(rig.fxIds('deathBulwark')).toHaveLength(1);
    expect(rig.game.errors).toEqual([]);
  });

  it('survives a killing blow that also breaks its shield', () => {
    const { rig, id } = setup();
    const result = rig.hit(id, 1e6, FROM_FRONT);
    expect(result).toMatchObject({ killed: true, shieldDamage: tune.shieldHp, healthDamage: def.hp });
    expect(rig.until(() => rig.enemies.list.length === 0, 3)).toBe(true);
    expect(rig.fxIds('deathBulwark')).toHaveLength(1);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.game.errors).toEqual([]);
  });

  it('stands down when the AI is frozen: no shell, no ring, token back', () => {
    const { rig, ai } = setup();
    expect(rig.until(() => ai.attack === 'mortarWindup', 8)).toBe(true);
    rig.debug.freezeAi = true;
    rig.step();
    expect(ai.attack).toBe('idle');
    expect(rig.enemies.tokensInUse).toBe(0);
    rig.run(2);
    expect(rig.combat.projectiles).toHaveLength(0);
    expect(rig.player.taken).toHaveLength(0);
  });
});
