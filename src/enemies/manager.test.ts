/**
 * The enemy manager against the plug-in contract (core/types.ts §18): the life of one enemy from the
 * arrival to the pool, hp arithmetic, the boss-death order, error containment, culling, pooling, reset.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ENEMY_ARRIVAL_SECONDS, ENEMY_TYPES, KNOCKBACK_MAX, MAX_ENEMIES } from '../core/constants';
import type { EnemyActor, EnemyBehavior, EnemyHandle } from '../core/types';
import { ENEMIES } from '../data/enemies';
import { STUN_MELEE_SECONDS, STUN_RAIL_SECONDS } from './damage';
import { ARRIVAL_FLASH_MAX, BOSS_CLEANUP_SECONDS, LOS_INTERVAL_SECONDS } from './index';
import { ZONE_SPLIT_X, createEnemyRig, scriptedKind } from './testkit';
import type { EnemyRig, RigEvent } from './testkit';

const killedOf = (rig: EnemyRig, id?: number): RigEvent[] =>
  rig.events.filter((e) => e.name === 'enemy:killed' && (id === undefined || e.id === id));

const callsOf = (calls: string[], id: number): string[] =>
  calls.filter((c) => c.endsWith(`:${id}`)).map((c) => c.slice(0, c.indexOf(':')));

/** Collapse runs of the same entry: ['a','a','b','a'] -> ['a','b','a']. */
const runs = (list: string[]): string[] => list.filter((entry, i) => i === 0 || list[i - 1] !== entry);

describe('init', () => {
  it('makes every type spawnable, warms one actor per type, and does it once', () => {
    const rig = createEnemyRig();
    expect(rig.render.warmed).toBe(ENEMY_TYPES.length);
    rig.enemies.init();
    expect(rig.render.warmed).toBe(ENEMY_TYPES.length);
    let x = -20;
    for (const type of ENEMY_TYPES) {
      const actor = rig.spawn(type, (x += 5), 12, { instant: true }, type === 'wasp' ? 5 : 0);
      expect(actor, type).not.toBeNull();
      expect(actor?.type).toBe(type);
      expect(actor?.spheres.length, type).toBeGreaterThan(0);
    }
    expect(rig.enemies.aliveCount).toBe(ENEMY_TYPES.length);
    rig.run(0.2);
    expect(rig.game.errors).toEqual([]);
  });

  it('builds the opening pack ahead of time: a first wave allocates no slots', () => {
    const rig = createEnemyRig();
    const root = rig.ctx.scene.getObjectByName('enemies') as THREE.Object3D;
    const built = root.children.length;
    expect(built).toBeGreaterThanOrEqual(30);
    for (let i = 0; i < 12; i++) rig.spawn('skitter', -15 + i * 2, 15, { instant: true });
    for (let i = 0; i < 6; i++) rig.spawn('riveter', -15 + i * 3, 20, { instant: true });
    for (let i = 0; i < 6; i++) rig.spawn('tick', -15 + i * 2, 25, { instant: true });
    expect(root.children.length).toBe(built);
    rig.spawn('skitter', 20, 15, { instant: true });
    expect(root.children.length).toBe(built + 1);
  });
});

describe('spawn', () => {
  it('fills in every field the contract gives to the manager', () => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind] });
    rig.mods.enemyHealthMul = 1.5;
    rig.mods.enemySpeedMul = 1.2;
    const seen: unknown[] = [];
    const k2 = scriptedKind('riveter', { onSpawn: (opts) => void seen.push({ ...opts }) });
    rig.enemies.registerKind(k2);
    const a = rig.spawn('skitter', 10.5, 0.5, { hpMul: 2 })!;
    const def = ENEMIES.skitter;
    expect(a.hp).toBeCloseTo(def.hp * 1.5 * 2);
    expect(a.maxHp).toBe(a.hp);
    expect(a.speed).toBeCloseTo(def.speed * 1.2);
    expect(a.alive).toBe(true);
    expect(a.spawning).toBe(true);
    expect(a.dying).toBe(false);
    expect(a.summoned).toBe(false);
    expect(a.isBoss).toBe(false);
    expect(a.zone).toBe('deck');
    expect(a.age).toBe(0);
    expect(a.stun).toBe(0);
    expect(a.name).toBe(def.name);
    expect(a.phase).toBe(1);
    expect(a.invulnerable).toBe(false);
    expect(a.radius).toBe(def.radius);
    // It faces the player (forward is -Z at yaw 0; the player stands toward -X from here).
    expect(Math.sin(a.yaw)).toBeCloseTo(1, 3);
    expect(rig.enemies.get(a.id)).toBe(a);
    expect(rig.enemies.list).toContain(a);

    const b = rig.spawn('riveter', 5, 5, { summoned: true, instant: true })!;
    expect(b.summoned).toBe(true);
    expect(seen).toEqual([{ instant: true, hpMul: 1, summoned: true }]);
    expect(rig.enemies.aliveCount).toBe(2);
    expect(rig.enemies.waveCount).toBe(1);
    expect(rig.enemies.countOf('skitter')).toBe(1);
    expect(rig.enemies.countOf('riveter')).toBe(1);
    expect(rig.enemies.countOf('wasp')).toBe(0);
    expect(a.id).not.toBe(b.id);
  });

  it('refuses a broken position (reported, never thrown) and anything above MAX_ENEMIES', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('skitter')] });
    expect(rig.enemies.spawn('skitter', { x: Number.NaN, y: 0, z: 0 })).toBeNull();
    expect(rig.game.errors).toHaveLength(1);
    expect(rig.game.errors[0]?.source).toBe('enemy:skitter');
    for (let i = 0; i < 10; i++) rig.enemies.spawn('skitter', { x: 0, y: Number.POSITIVE_INFINITY, z: 0 });
    expect(rig.game.errors.length).toBeLessThanOrEqual(3);
    for (let i = 0; i < MAX_ENEMIES; i++) expect(rig.spawn('skitter', -30 + (i % 16) * 2, 10 + Math.floor(i / 16) * 2)).not.toBeNull();
    expect(rig.spawn('skitter', 30, 30)).toBeNull();
    expect(rig.enemies.list).toHaveLength(MAX_ENEMIES);
    expect(rig.count('enemy:spawned')).toBe(MAX_ENEMIES);
  });

  it('gives up quietly when a kind throws in onSpawn or cannot be built', () => {
    const bad = scriptedKind('skitter', {
      onSpawn: () => {
        throw new Error('bad spawn');
      },
    });
    const rig = createEnemyRig({ kinds: [bad] });
    expect(rig.spawn('skitter', 5, 5)).toBeNull();
    expect(rig.game.errors).toEqual([{ source: 'enemy:skitter', message: 'bad spawn' }]);
    expect(rig.events).toEqual([]);
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.enemies.aliveCount).toBe(0);
    expect(rig.fx.telegraphs.filter((t) => t.active)).toHaveLength(0);

    rig.enemies.registerKind({
      type: 'tick',
      create: () => {
        throw new Error('no mesh');
      },
    });
    expect(rig.spawn('tick', 5, 5)).toBeNull();
    expect(rig.game.errors[1]).toEqual({ source: 'enemy:tick', message: 'no mesh' });
    rig.step();
    expect(rig.enemies.aliveCount).toBe(0);
  });
});

describe('arrival', () => {
  it('telegraphs for 0.8 s of world time, then strikes and stands there', () => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8.5, 3.5)!;
    // The moment of the request: announced on the bus, a ring on the floor, a warning sound.
    expect(rig.events).toEqual([{ name: 'enemy:spawned', id: a.id, type: 'skitter' }]);
    expect(rig.fx.telegraphs).toHaveLength(1);
    expect(rig.fx.telegraphs[0]).toMatchObject({ kind: 'spawn', owner: a.id, seconds: ENEMY_ARRIVAL_SECONDS, x: 8.5, y: 0, z: 3.5 });
    expect(rig.audio.sounds.map((s) => [s.id, s.owner])).toEqual([['spawnTelegraph', a.id]]);
    expect(callsOf(kind.calls, a.id)).toEqual(['onSpawn']);

    rig.run(ENEMY_ARRIVAL_SECONDS - 0.1);
    // Still on its way: invisible, no target, not there for queries, no AI.
    expect(a.spawning).toBe(true);
    expect(a.root.visible).toBe(false);
    expect(rig.combat.targets.has(a.id)).toBe(false);
    expect(rig.enemies.nearest(a.position, 5)).toBeNull();
    expect(rig.hit(a.id, 999).dealt).toBe(0);
    expect(a.hp).toBe(a.maxHp);
    expect(a.age).toBe(0);
    expect(rig.fx.bolts).toHaveLength(0);
    expect(callsOf(kind.calls, a.id)).toEqual(['onSpawn']);

    rig.run(0.15);
    expect(a.spawning).toBe(false);
    expect(a.root.visible).toBe(true);
    expect(rig.combat.targets.get(a.id)?.enemy).toBe(a);
    expect(rig.fx.bolts).toHaveLength(1);
    expect(rig.fx.bolts[0]).toMatchObject({ x: 8.5, z: 3.5 });
    expect(rig.fx.bolts[0]!.fromY).toBeGreaterThan(40);
    expect(rig.fxIds()).toEqual(['spawnFlash']);
    expect(rig.sounds()).toEqual(['spawnTelegraph', 'spawnStrike', 'skitterSpawn']);
    expect(rig.render.flashes).toHaveLength(1);
    expect(rig.render.flashes[0]).toBeGreaterThan(0);
    expect(rig.render.flashes[0]).toBeLessThanOrEqual(ARRIVAL_FLASH_MAX);
    expect(rig.count('enemy:spawned')).toBe(1);
    // From the next substep on it thinks.
    expect(runs(callsOf(kind.calls, a.id))).toEqual(['onSpawn', 'update']);
    expect(a.age).toBeGreaterThan(0);
    expect(a.age).toBeLessThan(0.1);
  });

  it('runs on the world clock and does not need the AI', () => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind] });
    rig.time.scale = 0.5;
    rig.debug.freezeAi = true;
    const a = rig.spawn('skitter', 8.5, 3.5)!;
    rig.run(1.2);
    expect(a.spawning).toBe(true);
    rig.run(0.6);
    expect(a.spawning).toBe(false);
    expect(a.root.visible).toBe(true);
    expect(runs(callsOf(kind.calls, a.id))).toEqual(['onSpawn', 'animate']);
    // A frozen world keeps the machine in the bolt.
    const b = rig.spawn('skitter', 12.5, 3.5)!;
    rig.time.scale = 0;
    rig.run(3);
    expect(b.spawning).toBe(true);
  });

  it('lights the sky once for a pack that lands together, and again for the next pack', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('skitter')] });
    for (let i = 0; i < 5; i++) rig.spawn('skitter', 6 + i * 2, 6);
    rig.run(1);
    expect(rig.fx.bolts).toHaveLength(5);
    expect(rig.render.flashes).toHaveLength(1);
    for (let i = 0; i < 3; i++) rig.spawn('skitter', 6 + i * 2, 12);
    rig.run(1);
    expect(rig.fx.bolts).toHaveLength(8);
    expect(rig.render.flashes).toHaveLength(2);
    for (const flash of rig.render.flashes) expect(flash).toBeLessThanOrEqual(ARRIVAL_FLASH_MAX);
  });

  it('skips the bolt for an instant spawn but still registers and announces it', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('riveter')] });
    const a = rig.spawn('riveter', 8, 3, { instant: true })!;
    expect(a.spawning).toBe(false);
    expect(a.root.visible).toBe(true);
    expect(rig.combat.targets.has(a.id)).toBe(true);
    expect(rig.fx.telegraphs).toHaveLength(0);
    expect(rig.fx.bolts).toHaveLength(0);
    expect(rig.render.flashes).toHaveLength(0);
    expect(rig.sounds()).toEqual(['riveterSpawn']);
    expect(rig.events).toEqual([{ name: 'enemy:spawned', id: a.id, type: 'riveter' }]);
  });

  it('always brings a boss in instantly and announces it after the spawn event', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('conductor')] });
    rig.mods.bossHealthMul = 1.25;
    rig.mods.enemyHealthMul = 3;
    expect(rig.enemies.boss).toBeNull();
    const boss = rig.spawn('conductor', 0, -12, {}, 6)!;
    expect(boss.isBoss).toBe(true);
    expect(boss.spawning).toBe(false);
    expect(boss.hp).toBeCloseTo(ENEMIES.conductor.hp * 1.25);
    expect(rig.enemies.boss).toBe(boss);
    expect(rig.order).toEqual(['enemy:spawned', 'boss:spawned']);
    expect(rig.combat.targets.has(boss.id)).toBe(true);
  });

  it('lets a machine die in the bolt: one event, no death staging, ring gone', () => {
    const kind = scriptedKind('skitter', { corpse: 2 });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8.5, 3.5)!;
    const id = a.id;
    rig.run(0.3);
    expect(rig.enemies.kill(id)).toBe(true);
    expect(killedOf(rig, id)).toHaveLength(1);
    expect(killedOf(rig, id)[0]).toMatchObject({ byPlayer: false, score: 0, weapon: 'world' });
    expect(callsOf(kind.calls, id)).toEqual(['onSpawn', 'onDespawn']);
    expect(rig.fx.telegraphs[0]?.active).toBe(false);
    expect(rig.enemies.list).toHaveLength(0);
    rig.run(1);
    expect(rig.fx.bolts).toHaveLength(0);
    expect(rig.count('enemy:killed')).toBe(1);
  });

  it('puts the ring of a flyer on the floor under it', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('wasp')] });
    rig.spawn('wasp', 6, 6, {}, 7);
    expect(rig.fx.telegraphs[0]).toMatchObject({ kind: 'spawn', x: 6, z: 6 });
    expect(rig.fx.telegraphs[0]!.y).toBeCloseTo(0);
  });
});

describe('each substep', () => {
  it('keeps age, stun, knockback and zone', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('skitter')] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    rig.run(0.5);
    expect(a.age).toBeCloseTo(0.5, 5);
    rig.hit(a.id, 1, { type: 'melee', knockback: 8, dir: new THREE.Vector3(0, 0, 1) });
    expect(a.stun).toBe(STUN_MELEE_SECONDS);
    expect(a.knock.z).toBeCloseTo(8);
    rig.run(0.1);
    expect(a.stun).toBeCloseTo(STUN_MELEE_SECONDS - 0.1, 5);
    expect(a.knock.z).toBeLessThan(5);
    expect(a.knock.z).toBeGreaterThan(3);
    rig.run(1);
    expect(a.stun).toBe(0);
    expect(a.knock.length()).toBeLessThan(0.05);
    expect(a.zone).toBe('deck');
  });

  it('follows an enemy from zone to zone in the substep it crosses the boundary', () => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind] });
    const born = rig.spawn('skitter', ZONE_SPLIT_X + 3, 3, { instant: true })!;
    expect(born.zone).toBe('refinery');
    const handle = rig.spawn('skitter', ZONE_SPLIT_X - 1, 3, { instant: true })!;
    const a = kind.actors.get(handle.id)!;
    rig.step();
    expect(handle.zone).toBe('deck');
    a.position.x = ZONE_SPLIT_X + 0.01;
    rig.step();
    expect(handle.zone).toBe('refinery');
    // Exactly on the line the world decides, not the cached rectangle.
    a.position.x = ZONE_SPLIT_X;
    rig.step();
    expect(handle.zone).toBe('refinery');
    a.position.x = ZONE_SPLIT_X - 0.01;
    rig.step();
    expect(handle.zone).toBe('deck');
    a.position.set(-12, 0, -30);
    rig.step();
    expect(handle.zone).toBe('deck');
    expect(handle.alive).toBe(true);
  });

  it('calls update while enemies may attack and animate while they may not', () => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    expect(rig.enemies.canAttack).toBe(true);
    rig.run(0.1);
    rig.debug.freezeAi = true;
    expect(rig.enemies.canAttack).toBe(false);
    rig.run(0.1);
    rig.debug.freezeAi = false;
    rig.run(0.1);
    rig.game.mode = 'paused';
    expect(rig.enemies.canAttack).toBe(false);
    rig.run(0.1);
    rig.game.mode = 'playing';
    rig.run(0.1);
    rig.player.alive = false;
    expect(rig.enemies.canAttack).toBe(false);
    rig.run(0.1);
    expect(runs(callsOf(kind.calls, a.id))).toEqual(['onSpawn', 'update', 'animate', 'update', 'animate', 'update', 'animate']);
  });

  it('calls off telegraphs, loops and tokens exactly once when enemies have to stand down', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('riveter')] });
    const a = rig.spawn('riveter', 8, 3, { instant: true })!;
    const arriving = rig.spawn('riveter', 12, 3)!;
    rig.run(0.1);
    rig.enemies.tryAcquireAttackToken(a.id);
    const ring = rig.ctx.fx.telegraph({ kind: 'circle', position: a.position, radius: 2, seconds: 5, owner: a.id });
    const hum = rig.ctx.audio.loop('riveterHover', { owner: a.id });
    expect(rig.fx.cancelled).toEqual([]);
    rig.debug.freezeAi = true;
    rig.run(0.2);
    expect(ring.active).toBe(false);
    expect(hum.active).toBe(false);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.fx.cancelled).toEqual([a.id]);
    expect(rig.audio.stopped).toEqual([a.id]);
    // The arrival of the other one is not an attack: its ring stays.
    expect(rig.fx.telegraphs[0]).toMatchObject({ kind: 'spawn', owner: arriving.id, active: true });
  });

  it('stands down in the middle of a substep when one machine kills the player', () => {
    const order: string[] = [];
    let rigRef: EnemyRig | null = null;
    const kind = scriptedKind('skitter', {
      update: () => {
        order.push('update');
        if (rigRef) rigRef.player.alive = false;
      },
      animate: () => void order.push('animate'),
    });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    const b = rig.spawn('skitter', 11, 3, { instant: true })!;
    rig.ctx.fx.telegraph({ kind: 'circle', position: b.position, radius: 1, seconds: 5, owner: b.id });
    rigRef = rig;
    rig.step();
    expect(order).toEqual(['update', 'animate']);
    expect(rig.fx.cancelled).toEqual([a.id, b.id]);
    expect(rig.fx.telegraphs[0]?.active).toBe(false);
  });

  it('survives a substep of zero or broken length', () => {
    const rig = createEnemyRig();
    const a = rig.spawn('skitter', 6, 2, { instant: true })!;
    const b = rig.spawn('tick', 7, -3, { instant: true })!;
    const c = rig.spawn('riveter', 14, 4, { instant: true })!;
    rig.run(0.3);
    rig.enemies.update(0);
    rig.enemies.update(Number.NaN);
    rig.enemies.update(-1);
    rig.time.scale = 0;
    rig.run(0.5);
    rig.time.scale = 1;
    rig.run(0.3);
    for (const actor of [a, b, c]) {
      if (!actor.alive) continue;
      expect(Number.isFinite(actor.position.x + actor.position.y + actor.position.z), actor.type).toBe(true);
      expect(Number.isFinite(actor.root.position.x + actor.root.quaternion.w), actor.type).toBe(true);
    }
    expect(rig.game.errors).toEqual([]);
  });
});

describe('damage', () => {
  const setup = (hooks: Partial<EnemyBehavior> = {}) => {
    const kind = scriptedKind('bulwark', hooks);
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('bulwark', 8, 3, { instant: true })!;
    return { rig, kind, a };
  };
  const def = ENEMIES.bulwark;

  it('takes body damage, tells the kind and the bus, and answers with what was dealt', () => {
    const { rig, kind, a } = setup();
    const result = rig.hit(a.id, 25);
    expect(a.hp).toBe(def.hp - 25);
    expect(result).toMatchObject({ dealt: 25, healthDamage: 25, shieldDamage: 0, killed: false, crit: false, absorbed: false, part: 'body' });
    expect(rig.events.filter((e) => e.name === 'enemy:damaged')).toEqual([{ name: 'enemy:damaged', id: a.id, dealt: 25 }]);
    expect(callsOf(kind.calls, a.id)).toEqual(['onSpawn', 'onDamaged']);
  });

  it('applies weak-point, armour and shield multipliers by the part that was hit', () => {
    const { rig, a } = setup();
    const weak = rig.hit(a.id, 10, { part: 'weak', critScale: 1.5 });
    expect(weak.dealt).toBeCloseTo(10 * def.weakMul * 1.5);
    expect(weak.crit).toBe(true);
    const armor = rig.hit(a.id, 10, { part: 'armor' });
    expect(armor.dealt).toBeCloseTo(10 * def.armorMul);
    expect(armor.crit).toBe(false);
    const before = a.hp;
    const shield = rig.hit(a.id, 10, { part: 'shield' });
    expect(shield).toMatchObject({ dealt: 0, absorbed: true, killed: false, part: 'shield' });
    expect(a.hp).toBe(before);
    const splash = rig.hit(a.id, 10, { part: 'weak', splash: true, type: 'explosion' });
    expect(splash.dealt).toBe(10);
    expect(splash.crit).toBe(false);
    // The absorbed hit raised no event and did not reach the kind.
    expect(rig.count('enemy:damaged')).toBe(3);
  });

  it('lets the kind filter the amount, clamps it, and adds what a shield soaked', () => {
    let seenBase = -1;
    let mode: 'half' | 'soak' | 'huge' | 'negative' | 'nan' = 'half';
    const { rig, kind, a } = setup({
      filterDamage: (_info, base, result) => {
        seenBase = base;
        if (mode === 'half') return base * 0.5;
        if (mode === 'huge') return 1e9;
        if (mode === 'negative') return -50;
        if (mode === 'nan') return Number.NaN;
        result.shieldDamage = base;
        return 0;
      },
    });
    const half = rig.hit(a.id, 40, { part: 'weak' });
    expect(seenBase).toBeCloseTo(40 * def.weakMul);
    expect(half.dealt).toBeCloseTo(20 * def.weakMul);
    expect(a.hp).toBeCloseTo(def.hp - 20 * def.weakMul);

    mode = 'soak';
    const hp = a.hp;
    const soak = rig.hit(a.id, 30);
    expect(soak).toMatchObject({ dealt: 30, healthDamage: 0, shieldDamage: 30, absorbed: true, killed: false });
    expect(a.hp).toBe(hp);
    // Shield damage is damage the player dealt: the kind and the bus hear about it.
    expect(rig.events.filter((e) => e.name === 'enemy:damaged').map((e) => e.dealt)).toEqual([half.dealt, 30]);
    expect(callsOf(kind.calls, a.id).filter((c) => c === 'onDamaged')).toHaveLength(2);

    mode = 'negative';
    expect(rig.hit(a.id, 30)).toMatchObject({ dealt: 0, absorbed: true });
    mode = 'nan';
    expect(rig.hit(a.id, 30)).toMatchObject({ dealt: 0, absorbed: true });
    expect(a.hp).toBe(hp);

    mode = 'huge';
    const kill = rig.hit(a.id, 1);
    expect(kill.dealt).toBe(hp);
    expect(kill.killed).toBe(true);
    expect(a.alive).toBe(false);
  });

  it('never deals more than the hp that was left', () => {
    const { rig, a } = setup();
    const result = rig.hit(a.id, def.hp * 10);
    expect(result).toMatchObject({ dealt: def.hp, healthDamage: def.hp, killed: true, absorbed: false });
    expect(a.hp).toBe(0);
  });

  it('absorbs everything while the kind says invulnerable', () => {
    const { rig, kind, a } = setup();
    a.invulnerable = true;
    const result = rig.hit(a.id, 500, { type: 'rail', knockback: 9, dir: new THREE.Vector3(1, 0, 0) });
    expect(result).toMatchObject({ dealt: 0, absorbed: true, killed: false });
    expect(a.hp).toBe(def.hp);
    expect(a.knock.length()).toBe(0);
    expect(rig.count('enemy:damaged')).toBe(0);
    expect(callsOf(kind.calls, a.id)).toEqual(['onSpawn']);
  });

  it('knocks back by mass, capped, and stuns only light frames', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('bulwark'), scriptedKind('skitter'), scriptedKind('riveter')] });
    const heavy = rig.spawn('bulwark', 8, 3, { instant: true })!;
    const light = rig.spawn('skitter', 12, 3, { instant: true })!;
    const mid = rig.spawn('riveter', 16, 3, { instant: true })!;
    const dir = new THREE.Vector3(1, 0, 0);
    rig.hit(heavy.id, 1, { type: 'melee', knockback: 12, dir });
    expect(heavy.knock.x).toBeCloseTo(12 / def.mass);
    expect(heavy.stun).toBe(0);
    rig.hit(light.id, 1, { type: 'rail', knockback: 30, dir });
    expect(light.knock.x).toBeCloseTo(KNOCKBACK_MAX);
    expect(light.stun).toBe(STUN_RAIL_SECONDS);
    rig.hit(light.id, 1, { type: 'melee' });
    expect(light.stun).toBe(STUN_MELEE_SECONDS);
    rig.hit(light.id, 1, { type: 'rail' });
    expect(light.stun).toBe(STUN_MELEE_SECONDS);
    rig.hit(mid.id, 1, { type: 'bullet', knockback: 5, dir });
    expect(mid.stun).toBe(0);
    expect(mid.knock.x).toBeCloseTo(5 / ENEMIES.riveter.mass);
  });

  it('ignores hits on a corpse and on a target of an earlier life', () => {
    const { rig, kind, a } = setup({});
    const old = rig.combat.targets.get(a.id)!;
    const oldId = a.id;
    rig.hit(a.id, 1e6);
    expect(old.alive).toBe(false);
    expect(rig.combat.targets.has(oldId)).toBe(false);
    const again = rig.spawn('bulwark', 8, 3, { instant: true })!;
    expect(again).toBe(a);
    expect(again.id).not.toBe(oldId);
    // Someone still holds the old target (a blast walking its list): nothing must happen to the new life.
    const info = { ...rig.hit(again.id, 0) };
    expect(info.dealt).toBe(0);
    const stale = old.takeDamage(Object.assign(Object.create(null), { amount: 50, part: 'body', type: 'bullet', faction: 'player' }));
    expect(stale.dealt).toBe(0);
    expect(again.hp).toBe(def.hp);
    expect(callsOf(kind.calls, again.id)).toEqual(['onSpawn']);
  });
});

describe('death', () => {
  it('goes arrival -> alive -> dead -> pooled with every event and hook exactly once', () => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3)!;
    const id = a.id;
    rig.run(1);
    rig.enemies.tryAcquireAttackToken(id, 1);
    rig.ctx.fx.telegraph({ kind: 'circle', position: a.position, radius: 1, seconds: 5, owner: id });
    const result = rig.hit(id, 15, { part: 'weak' });
    expect(result.killed).toBe(false);
    const last = rig.hit(id, 15, { part: 'weak' });
    expect(last).toMatchObject({ killed: true, crit: true, dealt: 10 });

    expect(rig.order).toEqual(['enemy:spawned', 'enemy:damaged', 'enemy:killed']);
    expect(killedOf(rig, id)).toEqual([
      { name: 'enemy:killed', id, type: 'skitter', byPlayer: true, score: ENEMIES.skitter.score, crit: true, silent: false, weapon: 'vector', dying: false, alive: false },
    ]);
    expect(runs(callsOf(kind.calls, id))).toEqual(['onSpawn', 'update', 'onDamaged', 'onKilled', 'onDespawn']);
    expect(callsOf(kind.calls, id).filter((c) => c === 'onKilled' || c === 'onDespawn' || c === 'onSpawn')).toHaveLength(3);
    expect(a.alive).toBe(false);
    expect(a.hp).toBe(0);
    expect(a.root.visible).toBe(false);
    expect(rig.combat.targets.has(id)).toBe(false);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.fx.cancelled).toContain(id);
    expect(rig.audio.stopped).toContain(id);
    expect(rig.fx.telegraphs.every((t) => !t.active)).toBe(true);
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.enemies.get(id)).toBeUndefined();
    expect(rig.enemies.aliveCount).toBe(0);
    expect(rig.enemies.waveCount).toBe(0);
    expect(rig.enemies.countOf('skitter')).toBe(0);
    rig.run(1);
    expect(rig.order).toHaveLength(3);
  });

  it('tells the kind before the bus, and reports the aim point', () => {
    const seen: string[] = [];
    const kind = scriptedKind('skitter', { onKilled: () => void seen.push('onKilled') });
    const rig = createEnemyRig({ kinds: [kind] });
    const at = new THREE.Vector3();
    rig.ctx.events.on('enemy:killed', (e) => {
      seen.push('event');
      at.copy(e.position);
    });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    rig.hit(a.id, 1e6);
    expect(seen).toEqual(['onKilled', 'event']);
    expect(at.toArray()).toEqual([8, 0.5, 3]);
  });

  it('keeps a corpse for the seconds the kind asked for, on the player clock', () => {
    const dts: number[][] = [];
    const kind = scriptedKind('skitter', { corpse: 1.2, updateDying: (dt, playerDt) => void dts.push([dt, playerDt]) });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    const b = rig.spawn('skitter', 12, 3, { instant: true })!;
    const id = a.id;
    rig.run(0.1);
    rig.hit(id, 1e6);
    expect(a.alive).toBe(false);
    expect(a.dying).toBe(true);
    expect(killedOf(rig, id)[0]).toMatchObject({ dying: true, alive: false });
    // A corpse is in the list but is no enemy any more: not counted, not found, not hit, not thinking.
    expect(rig.enemies.list).toContain(a);
    expect(rig.enemies.aliveCount).toBe(1);
    expect(rig.enemies.nearest(a.aimPoint, 1)).toBeNull();
    const found: EnemyHandle[] = [];
    expect(rig.enemies.queryRadius(a.aimPoint, 50, found)).toBe(1);
    expect(found[0]).toBe(b);
    expect(rig.combat.targets.has(id)).toBe(false);
    expect(rig.enemies.kill(id)).toBe(false);

    // Slow motion staged for the death: the world crawls, the player clock does not.
    rig.time.scale = 0.2;
    rig.run(1.1);
    expect(a.dying).toBe(true);
    expect(dts.length).toBeGreaterThan(60);
    expect(dts[5]![0]).toBeCloseTo(0.2 / 60);
    expect(dts[5]![1]).toBeCloseTo(1 / 60);
    rig.run(0.2);
    expect(a.dying).toBe(false);
    expect(rig.enemies.list).not.toContain(a);
    expect(callsOf(kind.calls, id).filter((c) => c === 'onDespawn')).toHaveLength(1);
    expect(callsOf(kind.calls, id).filter((c) => c === 'onKilled')).toHaveLength(1);
    expect(callsOf(kind.calls, id).filter((c) => c === 'update' || c === 'animate').length).toBeLessThan(10);
    expect(killedOf(rig, id)).toHaveLength(1);
    expect(b.alive).toBe(true);
  });

  it('credits the player only for his own kills', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('riveter')] });
    const kill = (over: Parameters<EnemyRig['hit']>[2]): RigEvent => {
      const a = rig.spawn('riveter', 8, 3, { instant: true })!;
      rig.hit(a.id, 1e6, over);
      return killedOf(rig, a.id)[0]!;
    };
    const score = ENEMIES.riveter.score;
    expect(kill({})).toMatchObject({ byPlayer: true, score });
    expect(kill({ faction: 'enemy', sourceId: 77, weapon: 'enemy' })).toMatchObject({ byPlayer: false, score: 0 });
    expect(kill({ faction: 'enemy', sourceId: 77, weapon: 'enemy', creditPlayer: true })).toMatchObject({ byPlayer: true, score });
    expect(kill({ faction: 'neutral', weapon: null })).toMatchObject({ byPlayer: false, score: 0 });
    expect(kill({ faction: 'player', weapon: 'world' })).toMatchObject({ byPlayer: false, score: 0 });
    expect(kill({ silent: true })).toMatchObject({ byPlayer: true, score: 0, silent: true });
  });

  it('kill() is a world kill; silent skips the staging but not the event', () => {
    const kind = scriptedKind('riveter', { corpse: 3 });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('riveter', 8, 3, { instant: true })!;
    const b = rig.spawn('riveter', 12, 3, { instant: true })!;
    const [ida, idb] = [a.id, b.id];
    expect(rig.enemies.kill(ida)).toBe(true);
    expect(killedOf(rig, ida)).toEqual([
      { name: 'enemy:killed', id: ida, type: 'riveter', byPlayer: false, score: 0, crit: false, silent: false, weapon: 'world', dying: true, alive: false },
    ]);
    expect(callsOf(kind.calls, ida)).toContain('onKilled');
    expect(rig.enemies.kill(ida)).toBe(false);

    expect(rig.enemies.kill(idb, { silent: true })).toBe(true);
    expect(killedOf(rig, idb)[0]).toMatchObject({ silent: true, score: 0, byPlayer: false, dying: false });
    expect(callsOf(kind.calls, idb)).toEqual(['onSpawn', 'onDespawn']);
    expect(rig.enemies.kill(idb)).toBe(false);
    expect(rig.enemies.kill(99999)).toBe(false);
  });

  it('killAll() removes every live machine once; silently it frees the corpses too', () => {
    const kind = scriptedKind('tick', { corpse: 2 });
    const rig = createEnemyRig({ kinds: [kind] });
    for (let i = 0; i < 5; i++) rig.spawn('tick', 6 + i * 2, 4, { instant: i % 2 === 0 });
    rig.step();
    expect(rig.enemies.killAll()).toBe(5);
    expect(rig.count('enemy:killed')).toBe(5);
    expect(rig.enemies.aliveCount).toBe(0);
    // The three that had landed left staged corpses.
    expect(rig.enemies.list).toHaveLength(3);
    expect(rig.enemies.killAll()).toBe(0);
    for (let i = 0; i < 4; i++) rig.spawn('tick', 6 + i * 2, 8, { instant: true });
    expect(rig.enemies.killAll(true)).toBe(4);
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.count('enemy:killed')).toBe(9);
    expect(killedOf(rig).slice(5).every((e) => e.silent === true && e.score === 0)).toBe(true);
    expect(kind.calls.filter((c) => c.startsWith('onKilled'))).toHaveLength(3);
    expect(kind.calls.filter((c) => c.startsWith('onDespawn'))).toHaveLength(9);
    expect(rig.combat.targets.size).toBe(1);
  });

  it('gives every nested death its own answer and its own event', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('skitter'), scriptedKind('riveter')] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    const b = rig.spawn('riveter', 12, 3, { instant: true })!;
    const c = rig.spawn('skitter', 16, 3, { instant: true })!;
    const [ida, idb, idc] = [a.id, b.id, c.id];
    const inner: { dealt: number; killed: boolean }[] = [];
    rig.ctx.events.on('enemy:killed', (e) => {
      // A listener that hits the next machine while the first death is still being told.
      if (e.enemy.id === ida) inner.push(rig.hit(idb, 1e6));
      if (e.enemy.id === idb) rig.enemies.kill(idc);
    });
    const outer = rig.hit(ida, 1e6, { part: 'weak' });
    expect(outer).toMatchObject({ killed: true, dealt: ENEMIES.skitter.hp, crit: true, part: 'weak' });
    expect(inner).toHaveLength(1);
    expect(inner[0]).toMatchObject({ killed: true, dealt: ENEMIES.riveter.hp });
    expect(killedOf(rig).map((e) => [e.id, e.type, e.byPlayer, e.weapon])).toEqual([
      [ida, 'skitter', true, 'vector'],
      [idb, 'riveter', true, 'vector'],
      [idc, 'skitter', false, 'world'],
    ]);
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.enemies.aliveCount).toBe(0);
  });
});

describe('boss', () => {
  const arena = (corpse = 2.5) => {
    const bossKind = scriptedKind('conductor', { corpse });
    const add = scriptedKind('skitter', { corpse: 0.4 });
    const rig = createEnemyRig({ kinds: [bossKind, add, scriptedKind('riveter')] });
    const boss = rig.spawn('conductor', 0, -14, {}, 6)!;
    const adds = [];
    for (let i = 0; i < 6; i++) adds.push(rig.spawn('skitter', -10 + i * 4, 10, { instant: true, summoned: true })!);
    const arriving = rig.spawn('riveter', 14, 14)!;
    rig.run(0.1);
    return { rig, bossKind, add, boss, adds, arriving };
  };

  it('dies in the order of the contract: shots cleared, defeat announced, then the rest', () => {
    const { rig, bossKind, add, boss, adds, arriving } = arena();
    const bossId = boss.id;
    const addIds = adds.map((a) => a.id);
    const from = rig.order.length;
    rig.hit(bossId, 1e9);
    expect(rig.order.slice(from)).toEqual(['enemy:killed', 'combat:clearProjectiles', 'boss:defeated']);
    expect(rig.combat.cleared).toEqual(['enemy']);
    expect(rig.events.find((e) => e.name === 'boss:defeated')).toEqual({ name: 'boss:defeated', id: bossId, sequenceSeconds: 2.5 });
    expect(killedOf(rig, bossId)[0]).toMatchObject({ byPlayer: true, score: ENEMIES.conductor.score, dying: true });
    expect(callsOf(bossKind.calls, bossId)).toContain('onKilled');
    // Nobody else fell in the same instant ...
    expect(rig.enemies.aliveCount).toBe(7);
    rig.step();
    const afterOne = rig.enemies.aliveCount;
    expect(afterOne).toBeLessThan(7);
    expect(afterOne).toBeGreaterThan(3);
    // ... but all of them within 0.6 s, as world kills: no score, staged by their kinds.
    rig.run(BOSS_CLEANUP_SECONDS);
    expect(rig.enemies.aliveCount).toBe(0);
    expect(rig.order.slice(from + 3)).toEqual(new Array(7).fill('enemy:killed'));
    for (const id of addIds) {
      expect(killedOf(rig, id)).toHaveLength(1);
      expect(killedOf(rig, id)[0]).toMatchObject({ byPlayer: false, score: 0, weapon: 'world', silent: false });
      expect(callsOf(add.calls, id)).toContain('onKilled');
    }
    expect(killedOf(rig, arriving.id)).toHaveLength(1);
    expect(rig.fx.bolts).toHaveLength(0);
    // The wreck of the boss stays for its sequence and is still "the boss" meanwhile.
    expect(rig.enemies.boss).toBe(boss);
    expect(boss.dying).toBe(true);
    rig.run(2.5 - BOSS_CLEANUP_SECONDS - 0.2);
    expect(boss.dying).toBe(true);
    rig.run(0.4);
    expect(rig.enemies.boss).toBeNull();
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.count('boss:defeated')).toBe(1);
    expect(rig.count('enemy:killed')).toBe(8);
    expect(callsOf(bossKind.calls, bossId).filter((c) => c === 'onDespawn')).toHaveLength(1);
  });

  it('cleans up and runs the wreck on the player clock even when the world stands still', () => {
    const { rig, boss } = arena(1.5);
    rig.hit(boss.id, 1e9);
    rig.time.scale = 0;
    rig.run(BOSS_CLEANUP_SECONDS + 0.05);
    expect(rig.enemies.aliveCount).toBe(0);
    expect(boss.dying).toBe(true);
    rig.run(1);
    expect(rig.enemies.boss).toBeNull();
    expect(rig.enemies.list).toHaveLength(0);
  });

  it('a silent boss kill is just a removal', () => {
    const { rig, boss } = arena();
    const from = rig.order.length;
    rig.enemies.kill(boss.id, { silent: true });
    expect(rig.order.slice(from)).toEqual(['enemy:killed']);
    expect(rig.combat.cleared).toEqual([]);
    expect(rig.enemies.boss).toBeNull();
    rig.run(1);
    expect(rig.enemies.aliveCount).toBe(7);
    expect(rig.count('boss:defeated')).toBe(0);
  });

  it('a boss without a death sequence is defeated with sequenceSeconds 0', () => {
    const { rig, boss } = arena(0);
    const id = boss.id;
    rig.hit(id, 1e9);
    expect(rig.events.find((e) => e.name === 'boss:defeated')).toEqual({ name: 'boss:defeated', id, sequenceSeconds: 0 });
    expect(rig.enemies.boss).toBeNull();
    rig.run(BOSS_CLEANUP_SECONDS + 0.05);
    expect(rig.enemies.aliveCount).toBe(0);
  });

  it('announces phase changes once, inside the range the kind declared', () => {
    const { rig, boss, adds } = arena();
    boss.phaseCount = 3;
    rig.enemies.setBossPhase(boss.id, 2);
    rig.enemies.setBossPhase(boss.id, 2);
    expect(boss.phase).toBe(2);
    rig.enemies.setBossPhase(boss.id, 9);
    expect(boss.phase).toBe(3);
    rig.enemies.setBossPhase(boss.id, Number.NaN);
    rig.enemies.setBossPhase(adds[0]!.id, 2);
    rig.enemies.setBossPhase(424242, 2);
    expect(adds[0]!.phase).toBe(1);
    expect(rig.events.filter((e) => e.name === 'boss:phase')).toEqual([
      { name: 'boss:phase', id: boss.id, phase: 2, prev: 1 },
      { name: 'boss:phase', id: boss.id, phase: 3, prev: 2 },
    ]);
  });
});

describe('error containment', () => {
  type Hook = 'update' | 'animate' | 'onDamaged' | 'filterDamage' | 'onKilled' | 'updateDying' | 'onDespawn';
  const boom = (): never => {
    throw new Error('kind bug');
  };

  const run = (hook: Hook) => {
    let armed = false;
    const hooks: Partial<EnemyBehavior> & { corpse?: number } = { corpse: hook === 'updateDying' ? 1 : 0 };
    const guard = (): void => {
      if (armed) boom();
    };
    if (hook === 'filterDamage') hooks.filterDamage = (_i, base) => (armed ? boom() : base);
    else hooks[hook] = guard;
    const bad = scriptedKind('skitter', hooks);
    const good = scriptedKind('riveter');
    const rig = createEnemyRig({ kinds: [bad, good] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    const b = rig.spawn('riveter', 12, 3, { instant: true })!;
    const id = a.id;
    rig.run(0.1);
    armed = true;
    if (hook === 'animate') rig.debug.freezeAi = true;
    if (hook === 'onDamaged' || hook === 'filterDamage') rig.hit(id, 5);
    if (hook === 'onKilled' || hook === 'updateDying' || hook === 'onDespawn') rig.hit(id, 1e6);
    rig.run(0.2);
    armed = false;
    rig.debug.freezeAi = false;
    return { rig, bad, good, a, b, id };
  };

  for (const hook of ['update', 'animate', 'onDamaged', 'filterDamage', 'onKilled', 'updateDying', 'onDespawn'] as const) {
    it(`contains a kind that throws in ${hook}: reported, that one actor removed, the frame goes on`, () => {
      const { rig, bad, good, a, b, id } = run(hook);
      expect(rig.game.errors.length).toBeGreaterThanOrEqual(1);
      expect(rig.game.errors.length).toBeLessThanOrEqual(2);
      expect(rig.game.errors[0]).toEqual({ source: 'enemy:skitter', message: 'kind bug' });
      // Gone from every book, with exactly one death on the bus.
      expect(rig.enemies.list).not.toContain(a);
      expect(rig.enemies.get(id)).toBeUndefined();
      expect(rig.combat.targets.has(id)).toBe(false);
      expect(rig.enemies.countOf('skitter')).toBe(0);
      expect(killedOf(rig, id)).toHaveLength(1);
      expect(rig.fx.cancelled).toContain(id);
      // The neighbour never noticed.
      expect(b.alive).toBe(true);
      const before = callsOf(good.calls, b.id).length;
      rig.run(0.1);
      expect(callsOf(good.calls, b.id).length).toBeGreaterThan(before);
      // The slot is retired: the next spawn of the type gets a different actor that works.
      const next = rig.spawn('skitter', 8, 6, { instant: true })!;
      expect(next).not.toBeNull();
      expect(next).not.toBe(a);
      rig.run(0.1);
      expect(next.alive).toBe(true);
      expect(callsOf(bad.calls, next.id)).toContain('update');
    });
  }

  it('removes a live actor of a broken kind without score and without staging', () => {
    const { rig, bad, id } = run('update');
    expect(killedOf(rig, id)[0]).toMatchObject({ silent: true, score: 0, byPlayer: false, weapon: 'world' });
    expect(callsOf(bad.calls, id)).not.toContain('onKilled');
  });
});

describe('culling', () => {
  const setup = () => {
    const kind = scriptedKind('skitter', { corpse: 1 });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    rig.step();
    return { rig, kind, a, id: a.id };
  };

  it('world-kills what leaves the bounds or falls below the kill height', () => {
    for (const move of [
      (a: EnemyActor, rig: EnemyRig) => void a.position.set(rig.bounds.maxX + 1, 0, 0),
      (a: EnemyActor, rig: EnemyRig) => void a.position.set(0, 0, rig.bounds.minZ - 1),
      (a: EnemyActor, rig: EnemyRig) => void a.position.set(0, rig.bounds.maxY + 1, 0),
      (a: EnemyActor, rig: EnemyRig) => void (rig.world.killY = 2),
    ]) {
      const { rig, kind, a, id } = setup();
      move(a, rig);
      rig.step();
      expect(a.alive).toBe(false);
      expect(killedOf(rig, id)).toEqual([
        { name: 'enemy:killed', id, type: 'skitter', byPlayer: false, score: 0, crit: false, silent: false, weapon: 'world', dying: true, alive: false },
      ]);
      expect(callsOf(kind.calls, id)).toContain('onKilled');
    }
  });

  it('silently removes an actor whose position is not a number any more', () => {
    const { rig, kind, a, id } = setup();
    a.position.x = Number.NaN;
    rig.step();
    expect(a.alive).toBe(false);
    expect(rig.enemies.list).toHaveLength(0);
    expect(killedOf(rig, id)[0]).toMatchObject({ silent: true, score: 0 });
    expect(callsOf(kind.calls, id)).not.toContain('onKilled');
    rig.run(0.2);
    expect(rig.game.errors).toEqual([]);
  });

  it('leaves machines inside the world alone', () => {
    const { rig, a } = setup();
    a.position.set(rig.bounds.maxX - 0.5, 3, rig.bounds.minZ + 0.5);
    rig.run(0.5);
    expect(a.alive).toBe(true);
    expect(rig.count('enemy:killed')).toBe(0);
  });
});

describe('pool', () => {
  it('reuses a slot with a new id, a new hit target and clean fields', () => {
    let built = 0;
    const kind = scriptedKind('skitter', { onCreate: () => void built++ });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    const firstId = a.id;
    const firstTarget = rig.combat.targets.get(firstId)!;
    rig.run(0.5);
    rig.hit(firstId, 5, { type: 'melee', knockback: 6, dir: new THREE.Vector3(1, 0, 0) });
    a.invulnerable = true;
    a.name = 'CHANGED';
    a.velocity.set(3, 0, 3);
    rig.enemies.kill(firstId);
    expect(built).toBe(1);

    const again = rig.spawn('skitter', -6, -9)!;
    expect(again).toBe(a);
    expect(built).toBe(1);
    expect(again.id).not.toBe(firstId);
    expect(rig.enemies.get(firstId)).toBeUndefined();
    expect(again).toMatchObject({ hp: ENEMIES.skitter.hp, maxHp: ENEMIES.skitter.hp, alive: true, spawning: true, dying: false, stun: 0, age: 0, invulnerable: false, name: 'SKITTER', phase: 1 });
    expect(again.knock.length()).toBe(0);
    expect(again.velocity.length()).toBe(0);
    expect(again.position.toArray()).toEqual([-6, 0, -9]);
    expect(again.root.visible).toBe(false);
    rig.run(1);
    const target = rig.combat.targets.get(again.id)!;
    expect(target).not.toBe(firstTarget);
    expect(target.id).toBe(again.id);
    expect(target.alive).toBe(true);
    expect(firstTarget.alive).toBe(false);
    expect(callsOf(kind.calls, firstId).filter((c) => c === 'onSpawn' || c === 'onDespawn')).toEqual(['onSpawn', 'onDespawn']);
    expect(callsOf(kind.calls, again.id)[0]).toBe('onSpawn');
    expect(rig.count('enemy:spawned')).toBe(2);
  });

  it('measures the hit target around the posed hit spheres', () => {
    const kind = scriptedKind('bulwark', { spheres: 'body+weak+armor+shield' });
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('bulwark', 8, 3, { instant: true })!;
    const target = rig.combat.targets.get(a.id)!;
    expect(target.faction).toBe('enemy');
    expect(target.center).toBe(a.aimPoint);
    expect(target.spheres).toBe(a.spheres);
    expect(target.boundRadius).toBeCloseTo(0.5);
  });

  it('a kind registered later replaces the factory; actors of the old one finish and are dropped', () => {
    const first = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [first] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    const second = scriptedKind('skitter');
    rig.enemies.registerKind(second);
    const b = rig.spawn('skitter', 10, 3, { instant: true })!;
    expect(second.calls).toEqual([`onSpawn:${b.id}`]);
    rig.enemies.kill(a.id);
    const c = rig.spawn('skitter', 12, 3, { instant: true })!;
    expect(c).not.toBe(a);
    expect(second.calls).toContain(`onSpawn:${c.id}`);
  });
});

describe('reset', () => {
  it('silently frees everything and leaves a manager that works', () => {
    const kind = scriptedKind('skitter', { corpse: 5 });
    const bossKind = scriptedKind('conductor', { corpse: 5 });
    const rig = createEnemyRig({ kinds: [kind, bossKind] });
    const actors = [];
    for (let i = 0; i < 4; i++) actors.push(rig.spawn('skitter', 6 + i * 2, 4, { instant: true })!);
    actors.push(rig.spawn('skitter', 20, 4)!);
    rig.spawn('conductor', 0, -12, {}, 6);
    rig.run(0.2);
    rig.hit(actors[0]!.id, 1e6);
    rig.enemies.tryAcquireAttackToken(actors[1]!.id, 2);
    const ids = rig.enemies.list.map((e) => e.id);
    expect(ids).toHaveLength(6);
    const events = rig.events.length;

    rig.enemies.reset();
    expect(rig.events).toHaveLength(events);
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.enemies.aliveCount).toBe(0);
    expect(rig.enemies.waveCount).toBe(0);
    expect(rig.enemies.countOf('skitter')).toBe(0);
    expect(rig.enemies.boss).toBeNull();
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.combat.targets.size).toBe(1);
    for (const id of ids) {
      expect(rig.enemies.get(id)).toBeUndefined();
      expect(rig.fx.cancelled).toContain(id);
      expect(rig.audio.stopped).toContain(id);
    }
    expect(rig.fx.telegraphs.every((t) => !t.active)).toBe(true);
    expect(kind.calls.filter((c) => c.startsWith('onDespawn'))).toHaveLength(5);
    expect(bossKind.calls.filter((c) => c.startsWith('onDespawn'))).toHaveLength(1);
    for (const actor of actors) expect(actor.root.visible).toBe(false);
    rig.run(1);
    expect(rig.events).toHaveLength(events);
    expect(rig.fx.bolts).toHaveLength(0);

    // A second run: the same slots, nothing left over from the first.
    const again = rig.spawn('skitter', 6, 4, { instant: true })!;
    expect(actors).toContain(again);
    expect(again.hp).toBe(ENEMIES.skitter.hp);
    rig.run(0.2);
    expect(again.alive).toBe(true);
    expect(rig.enemies.aliveCount).toBe(1);
    rig.enemies.reset();
    rig.enemies.reset();
    expect(rig.game.errors).toEqual([]);
  });

  it('may be called from a listener in the middle of a substep', () => {
    const kind = scriptedKind('skitter', {});
    const rig = createEnemyRig({ kinds: [kind] });
    const a = rig.spawn('skitter', 8, 3, { instant: true })!;
    for (let i = 0; i < 5; i++) rig.spawn('skitter', 10 + i * 2, 3, { instant: true });
    rig.ctx.events.on('enemy:killed', () => rig.enemies.reset());
    a.position.x = 500;
    rig.step();
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.enemies.aliveCount).toBe(0);
    expect(rig.count('enemy:killed')).toBe(1);
    rig.run(0.2);
    const b = rig.spawn('skitter', 8, 3, { instant: true })!;
    rig.run(0.2);
    expect(b.alive).toBe(true);
    expect(rig.game.errors).toEqual([]);
  });

  it('dispose() takes the enemies out of the scene', () => {
    const rig = createEnemyRig();
    rig.spawn('skitter', 8, 3, { instant: true });
    expect(rig.ctx.scene.getObjectByName('enemies')).toBeDefined();
    rig.enemies.dispose();
    expect(rig.ctx.scene.getObjectByName('enemies')).toBeUndefined();
    expect(rig.enemies.list).toHaveLength(0);
    expect(rig.spawn('skitter', 8, 3)).toBeNull();
  });
});

describe('queries', () => {
  it('nearest and queryRadius measure from the aim point and skip what is not there yet', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('skitter')] });
    const a = rig.spawn('skitter', 5, 0, { instant: true })!;
    const b = rig.spawn('skitter', 9, 0, { instant: true })!;
    rig.spawn('skitter', 6, 0);
    const from = { x: 6.5, y: 0.5, z: 0 };
    expect(rig.enemies.nearest(from, 50)).toBe(a);
    expect(rig.enemies.nearest(from, 1)).toBeNull();
    expect(rig.enemies.nearest({ x: 8, y: 0.5, z: 0 }, 50)).toBe(b);
    const out: EnemyHandle[] = [a, a, a];
    expect(rig.enemies.queryRadius(from, 3, out)).toBe(2);
    expect(out).toEqual([a, b]);
    expect(rig.enemies.queryRadius(from, 1.6, out)).toBe(1);
    expect(out).toEqual([a]);
    expect(rig.enemies.queryRadius({ x: -20, y: 0, z: -20 }, 2, out)).toBe(0);
    expect(out).toEqual([]);
  });

  it('caches line of sight to the player for a moment per enemy', () => {
    const wall = { minX: 10, minY: 0, minZ: -6, maxX: 11, maxY: 4, maxZ: 6 };
    const rig = createEnemyRig({ kinds: [scriptedKind('riveter')], boxes: [wall] });
    const a = rig.spawn('riveter', 5, 0.5, { instant: true })!;
    const hidden = rig.spawn('riveter', 15, 0.5, { instant: true })!;
    const arriving = rig.spawn('riveter', 6, 3)!;
    rig.step();
    expect(rig.enemies.hasLineOfSight(a.id)).toBe(true);
    expect(rig.enemies.hasLineOfSight(hidden.id)).toBe(false);
    expect(rig.enemies.hasLineOfSight(arriving.id)).toBe(false);
    expect(rig.enemies.hasLineOfSight(31337)).toBe(false);
    // It slips behind the wall: the cached answer holds for a moment, then follows.
    a.position.set(15, 0, 3);
    rig.step();
    expect(rig.enemies.hasLineOfSight(a.id)).toBe(true);
    rig.run(LOS_INTERVAL_SECONDS * 2 + 0.05);
    expect(rig.enemies.hasLineOfSight(a.id)).toBe(false);
    a.position.set(5, 0, 0.5);
    rig.run(LOS_INTERVAL_SECONDS + 0.05);
    expect(rig.enemies.hasLineOfSight(a.id)).toBe(true);
  });
});
