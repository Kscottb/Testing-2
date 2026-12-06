/**
 * Separation maths on the spatial hash, and the two integrators that apply it together with knockback,
 * the nav grid and the floor.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createSpatialHash, PERSONAL_SPACE } from './spatial';
import type { SpatialBody } from './spatial';
import { createEnemyRig, scriptedKind } from './testkit';

let ids = 0;
function body(x: number, z: number, over: Partial<SpatialBody> & { mass?: number; y?: number } = {}): SpatialBody {
  const y = over.y ?? 0;
  return {
    id: ++ids,
    position: { x, y, z },
    aimPoint: { x, y: y + 0.5, z },
    radius: 0.5,
    height: 1,
    alive: true,
    spawning: false,
    isBoss: false,
    def: { mass: over.mass ?? 1 },
    cellX: 0,
    cellZ: 0,
    hashNext: -1,
    hashed: false,
    ...over,
  };
}

function push(bodies: SpatialBody[], self: SpatialBody, radius: number): THREE.Vector3 {
  const hash = createSpatialHash();
  hash.rebuild(bodies, bodies.length);
  return hash.push(self, radius, new THREE.Vector3());
}

describe('separation', () => {
  it('is zero without neighbours in range', () => {
    const a = body(0, 0);
    const b = body(5, 0);
    expect(push([a, b], a, 2).length()).toBe(0);
  });

  it('pushes straight away from a neighbour, harder the closer it is', () => {
    const a = body(0, 0);
    const near = push([a, body(0.5, 0)], a, 2);
    const far = push([a, body(1.5, 0)], a, 2);
    expect(near.x).toBeCloseTo(-0.75);
    expect(far.x).toBeCloseTo(-0.25);
    expect(near.z).toBeCloseTo(0);
    expect(near.y).toBe(0);
  });

  it('is equal and opposite for a pair of equals', () => {
    const a = body(0, 0);
    const b = body(0.6, 0.8);
    const pa = push([a, b], a, 3);
    const pb = push([a, b], b, 3);
    expect(pa.x).toBeCloseTo(-pb.x);
    expect(pa.z).toBeCloseTo(-pb.z);
    expect(pa.x / pa.z).toBeCloseTo(0.75);
  });

  it('cancels between opposite neighbours and never exceeds length 1 in a crowd', () => {
    const a = body(0, 0);
    expect(push([a, body(1, 0), body(-1, 0)], a, 2).length()).toBeCloseTo(0);
    const crowd = [a, body(0.2, 0.1), body(0.3, 0), body(0.25, -0.1), body(0.1, 0.05)];
    expect(push(crowd, a, 2).length()).toBeCloseTo(1);
  });

  it('finds neighbours across hash cell borders', () => {
    const a = body(2.9, 2.9);
    expect(push([a, body(3.2, 3.1)], a, 1).length()).toBeGreaterThan(0.5);
  });

  it('sends two exactly stacked units in opposite directions', () => {
    const a = body(4, 4);
    const b = body(4, 4);
    const pa = push([a, b], a, 1);
    const pb = push([a, b], b, 1);
    expect(pa.length()).toBeCloseTo(1);
    expect(pa.x).toBeCloseTo(-pb.x);
    expect(pa.z).toBeCloseTo(-pb.z);
  });

  it('ignores arriving and dead units, bosses, and units on another level', () => {
    const a = body(0, 0);
    expect(push([a, body(0.5, 0, { spawning: true })], a, 2).length()).toBe(0);
    expect(push([a, body(0.5, 0, { alive: false })], a, 2).length()).toBe(0);
    expect(push([a, body(0.5, 0, { isBoss: true })], a, 2).length()).toBe(0);
    expect(push([a, body(0.5, 0, { y: 4 })], a, 2).length()).toBe(0);
    const boss = body(0, 0, { isBoss: true });
    expect(push([boss, body(0.5, 0)], boss, 2).length()).toBe(0);
  });

  it('in size-aware mode keeps hulls a personal space apart and lets mass decide who yields', () => {
    const a = body(0, 0);
    // Hulls 0.5 + 0.5 and the gap: nothing beyond 1.25 m.
    expect(push([a, body(1 + PERSONAL_SPACE + 0.01, 0)], a, 0).length()).toBe(0);
    expect(push([a, body(1, 0)], a, 0).x).toBeLessThan(0);
    const light = body(0, 0, { mass: 1 });
    const heavy = body(0.8, 0, { mass: 12 });
    const onLight = push([light, heavy], light, 0).length();
    const onHeavy = push([light, heavy], heavy, 0).length();
    expect(onLight).toBeGreaterThan(onHeavy * 5);
  });
});

describe('EnemySystem.separation', () => {
  it('returns the raw push among live neighbours', () => {
    const rig = createEnemyRig({ kinds: [scriptedKind('skitter')] });
    const a = rig.spawn('skitter', 5, 5, { instant: true })!;
    rig.spawn('skitter', 5.6, 5, { instant: true });
    const out = rig.enemies.separation(a, 2, new THREE.Vector3(9, 9, 9));
    expect(out.x).toBeCloseTo(-0.7);
    expect(out.y).toBe(0);
    expect(out.z).toBeCloseTo(0);
    expect(rig.enemies.separation(a, 0.3, new THREE.Vector3()).length()).toBe(0);
  });
});

describe('moveGround', () => {
  const WALL = { minX: 10, minY: 0, minZ: -6, maxX: 11, maxY: 4, maxZ: 6 };
  const setup = (boxes = [WALL]) => {
    const kind = scriptedKind('skitter');
    const rig = createEnemyRig({ kinds: [kind], boxes });
    // Park the player far away so that his personal space plays no part.
    rig.player.position.set(-30, 0, -30);
    return { rig, kind };
  };

  it('moves by the desired velocity and reports the velocity achieved', () => {
    const { rig } = setup();
    const a = rig.spawn('skitter', 0.5, 0.5, { instant: true })!;
    for (let i = 0; i < 30; i++) rig.enemies.moveGround(a, { x: 4, y: 0, z: 0 }, 1 / 60);
    expect(a.position.x).toBeCloseTo(2.5, 3);
    expect(a.velocity.x).toBeCloseTo(4, 3);
    expect(a.velocity.z).toBeCloseTo(0, 3);
  });

  it('never enters a wall and slides along it', () => {
    const { rig } = setup();
    const a = rig.spawn('skitter', 8.5, 0.5, { instant: true })!;
    for (let i = 0; i < 120; i++) rig.enemies.moveGround(a, { x: 5, y: 0, z: 2 }, 1 / 60);
    expect(rig.nav.isWalkable(a.position.x, a.position.z)).toBe(true);
    expect(a.position.x).toBeLessThan(10);
    // Blocked in x, it kept moving in z.
    expect(a.position.z).toBeGreaterThan(3);
    expect(Math.abs(a.velocity.x)).toBeLessThan(0.01);
  });

  it('adds knockback, and knockback cannot push a unit through a wall either', () => {
    const { rig } = setup();
    const a = rig.spawn('skitter', 0.5, 0.5, { instant: true })!;
    rig.hit(a.id, 1, { knockback: 6, dir: new THREE.Vector3(1, 0, 0) });
    expect(a.knock.x).toBeCloseTo(6);
    rig.enemies.moveGround(a, { x: 0, y: 0, z: 0 }, 0.1);
    expect(a.position.x).toBeCloseTo(1.1, 3);
    const b = rig.spawn('skitter', 9.4, 0.5, { instant: true })!;
    b.knock.set(12, 0, 0);
    for (let i = 0; i < 60; i++) rig.enemies.moveGround(b, { x: 0, y: 0, z: 0 }, 1 / 60);
    expect(b.position.x).toBeLessThan(10);
  });

  it('pushes neighbours apart and keeps units out of the player', () => {
    const { rig } = setup();
    const a = rig.spawn('skitter', 0.5, 0.5, { instant: true })!;
    const b = rig.spawn('skitter', 0.9, 0.5, { instant: true })!;
    for (let i = 0; i < 90; i++) {
      rig.enemies.moveGround(a, { x: 0, y: 0, z: 0 }, 1 / 60);
      rig.enemies.moveGround(b, { x: 0, y: 0, z: 0 }, 1 / 60);
    }
    expect(b.position.x - a.position.x).toBeGreaterThan(a.radius + b.radius);
    const c = rig.spawn('skitter', 20.5, 20.5, { instant: true })!;
    rig.player.position.set(20.7, 0, 20.5);
    for (let i = 0; i < 90; i++) rig.enemies.moveGround(c, { x: 0, y: 0, z: 0 }, 1 / 60);
    expect(Math.hypot(c.position.x - 20.7, c.position.z - 20.5)).toBeGreaterThan(c.radius + 0.3);
  });

  it('follows the floor height of the grid', () => {
    const step = { minX: 4, minY: 0, minZ: -3, maxX: 9, maxY: 0.5, maxZ: 3 };
    const { rig } = setup([step]);
    const a = rig.spawn('skitter', 2.5, 0.5, { instant: true })!;
    for (let i = 0; i < 120; i++) rig.enemies.moveGround(a, { x: 3, y: 0, z: 0 }, 1 / 60);
    expect(a.position.x).toBeGreaterThan(6);
    expect(a.position.y).toBeCloseTo(0.5, 2);
  });

  it('lets a unit that stands off the grid only move back toward it', () => {
    const { rig } = setup();
    // Inside the wall: not a walkable cell.
    const a = rig.spawn('skitter', 10.5, 0.5, { instant: true })!;
    expect(rig.nav.isWalkable(a.position.x, a.position.z)).toBe(false);
    a.knock.set(0, 0, 8);
    rig.enemies.moveGround(a, { x: 0, y: 0, z: 0 }, 0.1);
    expect(a.position.z).toBeCloseTo(0.5);
    for (let i = 0; i < 60; i++) rig.enemies.moveGround(a, { x: -4, y: 0, z: 0 }, 1 / 60);
    expect(rig.nav.isWalkable(a.position.x, a.position.z)).toBe(true);
  });

  it('does nothing for dt = 0', () => {
    const { rig } = setup();
    const a = rig.spawn('skitter', 0.5, 0.5, { instant: true })!;
    a.velocity.set(1, 2, 3);
    rig.enemies.moveGround(a, { x: 4, y: 0, z: 0 }, 0);
    expect(a.position.x).toBe(0.5);
    expect(a.velocity.toArray()).toEqual([1, 2, 3]);
  });
});

describe('moveFlying', () => {
  const setup = (boxes: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }[] = []) => {
    const rig = createEnemyRig({ kinds: [scriptedKind('wasp')], boxes });
    rig.player.position.set(-30, 0, -30);
    return rig;
  };

  it('flies in three dimensions and reports the velocity achieved', () => {
    const rig = setup();
    const a = rig.spawn('wasp', 0, 0, { instant: true }, 6)!;
    for (let i = 0; i < 60; i++) rig.enemies.moveFlying(a, { x: 3, y: 1, z: -2 }, 1 / 60, 2);
    expect(a.position.x).toBeCloseTo(3, 3);
    expect(a.position.y).toBeCloseTo(7, 3);
    expect(a.position.z).toBeCloseTo(-2, 3);
    expect(a.velocity.y).toBeCloseTo(1, 3);
  });

  it('stays above the minimum altitude and inside the world', () => {
    const rig = setup();
    const a = rig.spawn('wasp', 0, 0, { instant: true }, 4)!;
    for (let i = 0; i < 120; i++) rig.enemies.moveFlying(a, { x: 0, y: -6, z: 0 }, 1 / 60, 3);
    expect(a.position.y).toBeCloseTo(3, 5);
    for (let i = 0; i < 600; i++) rig.enemies.moveFlying(a, { x: 30, y: 30, z: 0 }, 1 / 30, 3);
    expect(a.position.x).toBeLessThanOrEqual(rig.bounds.maxX - a.radius + 1e-6);
    expect(a.position.y).toBeLessThanOrEqual(rig.bounds.maxY - a.radius + 1e-6);
  });

  it('steers around or over geometry instead of flying into it', () => {
    const tower = { minX: 8, minY: 0, minZ: -2, maxX: 10, maxY: 9, maxZ: 2 };
    const rig = setup([tower]);
    const a = rig.spawn('wasp', 0, 0, { instant: true }, 5)!;
    let inside = false;
    for (let i = 0; i < 360; i++) {
      rig.enemies.moveFlying(a, { x: 6, y: 0, z: 0 }, 1 / 60, 2);
      if (rig.collision.overlapSphere(a.position, a.radius * 0.95, 0xffff)) inside = true;
    }
    expect(inside).toBe(false);
    expect(a.position.x).toBeGreaterThan(10);
  });
});
