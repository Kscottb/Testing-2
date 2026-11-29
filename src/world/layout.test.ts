/**
 * Layout validation of MERIDIAN-7 against the REAL CollisionWorld and NavGrid: start, spawn points,
 * drop pads, gates, pockets, corridor widths, perimeter, jump-pad arcs, the menu camera tube, the boss
 * volume and the victory orbit ring.
 */
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { COL, PLAYER, ZONE_IDS } from '../core/constants';
import { makeMoveResult } from '../core/make';
import type { Aabb, BoxDesc, CollisionWorld, NavGrid, ZoneId } from '../core/types';
import { ENEMIES } from '../data/enemies';
import { sampleArc, solvePadArc } from './arcs';
import { WORLD_BOUNDS, ZONE_BOUNDS } from './assemble';
import { MINIMAP_ORDER } from './builder';
import { buildCinematicPath, cinematicCurves, sampleCinematicPath } from './cinematic';
import {
  ARENA,
  BOSS_VOLUME,
  CHANNEL_FLOOR,
  GATE_BEACON_HEIGHT,
  GATE_HEAD_TOP,
  KILL_Y,
  MAP,
  MAP_COLS,
  MAP_ROWS,
  RAMP_STEP,
  TERRACE_HIGH,
  TERRACE_LOW,
  zoneOfX,
} from './defs';
import type { LevelData } from './defs';
import { MINIMAP_MAX } from './layout';
import { buildTestLevel } from './testkit';
import { PLAYER_START } from './zone-deck';

/** Real geometry: everything except pure player clips (which are invisible). */
const GEOMETRY = COL.ENEMY | COL.PROJECTILE | COL.SIGHT;
const ALL_GATES = ['deck-refinery:main', 'deck-refinery:side', 'refinery-spire:main', 'refinery-spire:side'];
const START = { x: PLAYER_START.x, y: PLAYER_START.y, z: PLAYER_START.z };

let level: LevelData;
let collision: CollisionWorld;
let nav: NavGrid;

beforeAll(() => {
  ({ level, collision, nav } = buildTestLevel());
});

const cellX = (c: number): number => MAP.minX + c + 0.5;
const cellZ = (r: number): number => MAP.minZ + r + 0.5;
const walkable = (c: number, r: number): boolean => c >= 0 && r >= 0 && c < MAP_COLS && r < MAP_ROWS && nav.isWalkable(cellX(c), cellZ(r));

/** Horizontal distance from a point to the footprint of a box (0 inside). */
function footprintDistance(box: Aabb, x: number, z: number): number {
  const dx = Math.max(box.minX - x, 0, x - box.maxX);
  const dz = Math.max(box.minZ - z, 0, z - box.maxZ);
  return Math.hypot(dx, dz);
}

/** Smallest horizontal distance from (x, z) to any body-blocking obstacle standing on the floor at `y`. */
function clearance(x: number, y: number, z: number, height: number): number {
  let best = Infinity;
  for (const box of collision.boxes) {
    if (!box.enabled || (box.flags & COL.ENEMY) === 0) continue;
    if (box.maxY <= y + 0.76 || box.minY >= y + height) continue;
    best = Math.min(best, footprintDistance(box, x, z));
  }
  return best;
}

function sphereBoxDistance(box: Aabb, p: { x: number; y: number; z: number }): number {
  const dx = Math.max(box.minX - p.x, 0, p.x - box.maxX);
  const dy = Math.max(box.minY - p.y, 0, p.y - box.maxY);
  const dz = Math.max(box.minZ - p.z, 0, p.z - box.maxZ);
  return Math.hypot(dx, dy, dz);
}

describe('zones, bounds and data lists', () => {
  it('tiles the bounds with the three zone rectangles', () => {
    expect(ZONE_BOUNDS[0]!.minX).toBe(WORLD_BOUNDS.minX);
    expect(ZONE_BOUNDS[2]!.maxX).toBe(WORLD_BOUNDS.maxX);
    for (let i = 0; i < 2; i++) expect(ZONE_BOUNDS[i]!.maxX).toBe(ZONE_BOUNDS[i + 1]!.minX);
    for (const zone of ZONE_BOUNDS) {
      expect(zone.minZ).toBe(WORLD_BOUNDS.minZ);
      expect(zone.maxZ).toBe(WORLD_BOUNDS.maxZ);
    }
    // Every nav cell carries a zone label, also inside the gate corridors.
    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) expect(nav.zoneAt(cellX(c), cellZ(r))).toBe(zoneOfX(cellX(c)));
    }
  });

  it('keeps every collision box inside the playable bounds', () => {
    for (const box of collision.boxes) {
      expect(box.minX).toBeGreaterThanOrEqual(WORLD_BOUNDS.minX);
      expect(box.maxX).toBeLessThanOrEqual(WORLD_BOUNDS.maxX);
      expect(box.minZ).toBeGreaterThanOrEqual(WORLD_BOUNDS.minZ);
      expect(box.maxZ).toBeLessThanOrEqual(WORLD_BOUNDS.maxZ);
      expect(box.maxY).toBeLessThanOrEqual(WORLD_BOUNDS.maxY);
      expect(box.minY).toBeGreaterThanOrEqual(WORLD_BOUNDS.minY);
    }
    expect(KILL_Y).toBeLessThan(WORLD_BOUNDS.minY);
  });

  it('names its gates as the contract prescribes, two per boundary', () => {
    expect(level.gates.map((g) => g.id).sort()).toEqual([...ALL_GATES].sort());
    for (const gate of level.gates) {
      expect(gate.tag).toBe(`gate:${gate.id}`);
      const boxes = collision.boxes.filter((b) => b.tag === gate.tag);
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box.flags).toBe(COL.GATE);
        expect(box.decals).toBe(false);
        expect(box.surface).toBe('energy');
      }
      const width = gate.aabb.maxZ - gate.aabb.minZ;
      expect(width).toBe(gate.kind === 'main' ? 10 : 6);
      expect(gate.aabb.maxX - gate.aabb.minX).toBeGreaterThanOrEqual(1);
    }
  });

  it('provides the minimap in draw order under the cap', () => {
    expect(level.minimap.length).toBeGreaterThan(50);
    expect(level.minimap.length).toBeLessThanOrEqual(MINIMAP_MAX);
    let last = 0;
    for (const rect of level.minimap) {
      const order = MINIMAP_ORDER.indexOf(rect.kind);
      expect(order).toBeGreaterThanOrEqual(last);
      last = order;
      expect(rect.maxX).toBeGreaterThan(rect.minX);
      expect(rect.maxZ).toBeGreaterThan(rect.minZ);
      if (rect.kind === 'gate') expect(ALL_GATES).toContain(rect.gateId);
      else expect(rect.gateId).toBeNull();
    }
    for (const kind of MINIMAP_ORDER) expect(level.minimap.some((r) => r.kind === kind)).toBe(true);
  });

  it('flags ramp steps as 0.25 m risers that take no decals', () => {
    const steps = collision.boxes.filter((b) => b.tag === 'ramp');
    expect(steps.length).toBeGreaterThan(60);
    for (const step of steps) expect(step.decals).toBe(false);
    expect(RAMP_STEP).toBe(0.25);
  });
});

describe('player start', () => {
  it('stands on walkable deck with room for the body, looking east', () => {
    expect(nav.isWalkable(START.x, START.z)).toBe(true);
    expect(nav.heightAt(START.x, START.z, -99)).toBe(START.y);
    expect(nav.zoneAt(START.x, START.z)).toBe('deck');
    const body: Aabb = {
      minX: START.x - PLAYER.HALF_WIDTH,
      maxX: START.x + PLAYER.HALF_WIDTH,
      minZ: START.z - PLAYER.HALF_WIDTH,
      maxZ: START.z + PLAYER.HALF_WIDTH,
      minY: START.y,
      maxY: START.y + PLAYER.HEIGHT,
    };
    expect(collision.overlapBox(body, COL.PLAYER)).toBe(-1);
    expect(clearance(START.x, START.y, START.z, 2)).toBeGreaterThanOrEqual(3);
    expect(PLAYER_START.yaw).toBeCloseTo(-Math.PI / 2);
    // No spawn point on top of the start.
    for (const s of level.spawns) expect(Math.hypot(s.x - START.x, s.z - START.z)).toBeGreaterThan(12);
  });
});

describe('spawn points and drop pads', () => {
  it('offers at least 12 ground, 6 air and 3 heavy points per zone', () => {
    for (const zone of ZONE_IDS) {
      const of = (kind: string): number => level.spawns.filter((s) => s.zone === zone && s.kind === kind).length;
      expect(of('ground')).toBeGreaterThanOrEqual(12);
      expect(of('air')).toBeGreaterThanOrEqual(6);
      expect(of('heavy')).toBeGreaterThanOrEqual(3);
    }
  });

  it('puts ground and heavy points on walkable floor with their clearance, reachable from the start', () => {
    for (const s of level.spawns) {
      if (s.kind === 'air') continue;
      const label = `${s.kind} spawn at (${s.x}, ${s.z})`;
      const need = s.kind === 'heavy' ? 3.5 : 2;
      expect(nav.isWalkable(s.x, s.z), label).toBe(true);
      expect(nav.heightAt(s.x, s.z, -99), label).toBe(s.y);
      expect(nav.zoneAt(s.x, s.z), label).toBe(s.zone);
      expect(nav.isReachable(START, s), label).toBe(true);
      expect(clearance(s.x, s.y, s.z, s.kind === 'heavy' ? ENEMIES.bulwark.height : 2), label).toBeGreaterThanOrEqual(need);
      // Solid ground all around: every cell centre within reach of the body is walkable, level floor.
      const reach = s.kind === 'heavy' ? ENEMIES.bulwark.radius + 0.6 : 1;
      for (let dx = -Math.ceil(reach); dx <= Math.ceil(reach); dx++) {
        for (let dz = -Math.ceil(reach); dz <= Math.ceil(reach); dz++) {
          const cx = Math.floor(s.x + dx) + 0.5;
          const cz = Math.floor(s.z + dz) + 0.5;
          if (Math.hypot(cx - s.x, cz - s.z) > reach) continue;
          expect(nav.isWalkable(cx, cz), `${label}: floor at (${cx}, ${cz})`).toBe(true);
          expect(Math.abs(nav.heightAt(cx, cz, -99) - s.y), label).toBeLessThanOrEqual(0.75);
        }
      }
    }
  });

  it('puts air points 4-9 m above the floor in clear air', () => {
    for (const s of level.spawns) {
      if (s.kind !== 'air') continue;
      const label = `air spawn at (${s.x}, ${s.y}, ${s.z})`;
      const floor = collision.groundHeight(s.x, s.z, s.y, COL.ENEMY);
      expect(s.y - floor, label).toBeGreaterThanOrEqual(4);
      expect(s.y - floor, label).toBeLessThanOrEqual(9);
      expect(collision.overlapSphere(s, 2.5, COL.ANY), label).toBe(false);
      expect(zoneOfX(s.x), label).toBe(s.zone);
      expect(s.x).toBeGreaterThan(MAP.minX + 2);
      expect(s.x).toBeLessThan(MAP.maxX - 2);
      // The arrival ring goes on the floor under the hover point: a real, walkable floor (not a roof, a
      // tank top or the slag bed), and no hazard volume right below.
      expect(nav.isWalkable(s.x, s.z), label).toBe(true);
      expect(nav.heightAt(s.x, s.z, -99), label).toBe(floor);
      expect(collision.groundHeight(s.x, s.z, 60, COL.ANY), `${label}: open sky`).toBe(floor);
      for (const hazard of level.hazards) expect(footprintDistance(hazard.aabb, s.x, s.z), label).toBeGreaterThan(0);
    }
  });

  it('keeps every heavy route at least 4 m wide from its spawn point to the open floor of its zone', () => {
    // Cells covered by a fully walkable 4 x 4 block: where a 2.8 m wide frame fits with room to spare.
    const wide = new Uint8Array(MAP_COLS * MAP_ROWS);
    for (let r = 0; r + 3 < MAP_ROWS; r++) {
      for (let c = 0; c + 3 < MAP_COLS; c++) {
        let all = true;
        for (let i = 0; i < 4 && all; i++) for (let j = 0; j < 4 && all; j++) all = walkable(c + j, r + i);
        if (!all) continue;
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) wide[(r + i) * MAP_COLS + c + j] = 1;
      }
    }
    const anchors: Record<ZoneId, [number, number]> = { deck: [-50, 0], refinery: [12, 0], spire: [38, 0] };
    for (const zone of ZONE_IDS) {
      const [ax, az] = anchors[zone];
      // Flood the wide set from the anchor, stepping only between cells the grid connects.
      const seen = new Uint8Array(MAP_COLS * MAP_ROWS);
      const start = Math.floor(az - MAP.minZ) * MAP_COLS + Math.floor(ax - MAP.minX);
      expect(wide[start], `anchor of ${zone}`).toBe(1);
      const stack = [start];
      seen[start] = 1;
      while (stack.length > 0) {
        const cell = stack.pop() as number;
        const c = cell % MAP_COLS;
        const r = (cell - c) / MAP_COLS;
        for (const [dc, dr] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nc = c + dc;
          const nr = r + dr;
          if (nc < 0 || nr < 0 || nc >= MAP_COLS || nr >= MAP_ROWS) continue;
          const next = nr * MAP_COLS + nc;
          if (seen[next] === 1 || wide[next] === 0) continue;
          if (Math.abs(nav.heightAt(cellX(nc), cellZ(nr)) - nav.heightAt(cellX(c), cellZ(r))) > 0.75) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
      for (const s of level.spawns) {
        if (s.kind !== 'heavy' || s.zone !== zone) continue;
        const cell = Math.floor(s.z - MAP.minZ) * MAP_COLS + Math.floor(s.x - MAP.minX);
        expect(seen[cell], `heavy spawn at (${s.x}, ${s.z})`).toBe(1);
      }
    }
  });

  it('has drop pads in every zone on walkable, reachable, open floor', () => {
    for (const zone of ZONE_IDS) expect(level.dropPads.some((d) => d.zone === zone)).toBe(true);
    for (const d of level.dropPads) {
      const label = `drop pad at (${d.x}, ${d.z})`;
      expect(nav.isWalkable(d.x, d.z), label).toBe(true);
      expect(nav.heightAt(d.x, d.z, -99), label).toBe(d.y);
      expect(nav.zoneAt(d.x, d.z), label).toBe(d.zone);
      expect(nav.isReachable(START, d), label).toBe(true);
      expect(clearance(d.x, d.y, d.z, 3), label).toBeGreaterThanOrEqual(2);
      // Clear sky above: the supply pod falls straight down.
      expect(collision.groundHeight(d.x, d.z, 60, COL.ANY), label).toBe(d.y);
    }
  });
});

describe('gates', () => {
  it('seals a zone while its gates are closed and opens it through either gate', () => {
    const refinery = level.spawns.find((s) => s.zone === 'refinery' && s.kind === 'ground')!;
    const spire = level.spawns.find((s) => s.zone === 'spire' && s.kind === 'ground')!;
    const closed = buildTestLevel(ALL_GATES);
    for (const s of closed.level.spawns) {
      if (s.kind === 'air') continue;
      expect(closed.nav.isReachable(START, s), `${s.zone} spawn with all gates closed`).toBe(s.zone === 'deck');
    }
    for (const d of closed.level.dropPads) expect(closed.nav.isReachable(START, d)).toBe(d.zone === 'deck');

    for (const open of ['deck-refinery:main', 'deck-refinery:side']) {
      const one = buildTestLevel(ALL_GATES.filter((id) => id !== open));
      expect(one.nav.isReachable(START, refinery), `only ${open} open`).toBe(true);
      expect(one.nav.isReachable(START, spire), `only ${open} open`).toBe(false);
    }
    for (const open of ['refinery-spire:main', 'refinery-spire:side']) {
      const one = buildTestLevel(['deck-refinery:side', ...ALL_GATES.filter((id) => id.startsWith('refinery-spire') && id !== open)]);
      expect(one.nav.isReachable(START, spire), `only ${open} open`).toBe(true);
    }
  });

  it('covers the cell centres across each doorway with its blocking volume', () => {
    const closed = buildTestLevel(ALL_GATES);
    for (const gate of level.gates) {
      const a = gate.aabb;
      let covered = 0;
      for (let z = Math.floor(a.minZ) + 0.5; z < a.maxZ; z++) {
        // With the gate open the whole doorway is walkable; closed, a full column of it is not.
        for (let x = a.minX - 1.5; x <= a.maxX + 1.5; x += 0.5) expect(nav.isWalkable(x, z), `${gate.id} open at (${x}, ${z})`).toBe(true);
        let blockedColumns = 0;
        for (let x = Math.floor(a.minX) + 0.5; x < a.maxX; x++) if (!closed.nav.isWalkable(x, z)) blockedColumns++;
        expect(blockedColumns, `${gate.id} at z ${z}`).toBeGreaterThanOrEqual(1);
        covered++;
      }
      expect(covered).toBe(a.maxZ - a.minZ);
      // The closed field stops bodies and shots but not sight.
      const from = { x: a.minX - 2, y: 1.2, z: gate.z };
      const to = { x: a.maxX + 2, y: 1.2, z: gate.z };
      expect(closed.collision.lineOfSight(from, to, COL.SIGHT)).toBe(true);
      expect(closed.collision.lineOfSight(from, to, COL.PROJECTILE)).toBe(false);
      expect(closed.collision.lineOfSight(from, to, COL.PLAYER)).toBe(false);
      expect(collision.lineOfSight(from, to, COL.PLAYER)).toBe(true);
    }
  });
});

describe('walkable space', () => {
  it('is one connected region with all gates open', () => {
    let count = 0;
    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) {
        if (!walkable(c, r)) continue;
        count++;
        expect(nav.isReachable(START, { x: cellX(c), y: 0, z: cellZ(r) })).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(9000);
  });

  it('only has walkable floors at the terrace heights (ramps and low ducts aside)', () => {
    const terraces = [0, TERRACE_LOW, TERRACE_HIGH];
    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) {
        if (!walkable(c, r)) continue;
        const x = cellX(c);
        const z = cellZ(r);
        const h = nav.heightAt(x, z);
        const base = level.levels[r * MAP_COLS + c] as number;
        expect(terraces).toContain(base);
        expect(h).toBeGreaterThanOrEqual(base);
        if (h === base) continue;
        // Above its terrace only on a ramp step or on a duct low enough to step over.
        const onRamp = collision.boxes.some((b) => b.tag === 'ramp' && Math.abs(b.maxY - h) < 1e-6 && x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ);
        if (!onRamp) expect(h - base, `floor at (${x}, ${z})`).toBeLessThanOrEqual(PLAYER.STEP_UP);
      }
    }
  });

  it('has no pockets: every floor cell a body fits on is part of the nav grid', () => {
    const blocked = (x: number, z: number): boolean => level.navBlocked.some((a) => x >= a.minX && x <= a.maxX && z >= a.minZ && z <= a.maxZ);
    const pockets: string[] = [];
    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) {
        const x = cellX(c);
        const z = cellZ(r);
        const base = level.levels[r * MAP_COLS + c] as number;
        if (base === CHANNEL_FLOOR || blocked(x, z) || walkable(c, r)) continue;
        // Is there floor at the authored level with room for an agent (0.4 m radius, 1.6 m tall)?
        const floor = collision.groundHeight(x, z, base + 0.75, COL.ENEMY);
        if (floor < base) continue;
        const body: Aabb = { minX: x - 0.41, maxX: x + 0.41, minZ: z - 0.41, maxZ: z + 0.41, minY: floor + 0.76, maxY: floor + 1.59 };
        if (collision.overlapBox(body, COL.ENEMY) === -1) pockets.push(`(${x}, ${z})`);
      }
    }
    expect(pockets).toEqual([]);
  });

  it('has no corridor narrower than 3 m: every walkable cell lies in a walkable 3 x 3 block', () => {
    const thin: string[] = [];
    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) {
        if (!walkable(c, r)) continue;
        let ok = false;
        for (let dr = -2; dr <= 0 && !ok; dr++) {
          for (let dc = -2; dc <= 0 && !ok; dc++) {
            let all = true;
            for (let i = 0; i < 3 && all; i++) for (let j = 0; j < 3 && all; j++) all = walkable(c + dc + j, r + dr + i);
            ok = all;
          }
        }
        if (!ok) thin.push(`(${cellX(c)}, ${cellZ(r)})`);
      }
    }
    expect(thin).toEqual([]);
  });

  it('hangs nothing lower than 3.3 m over a walkable floor', () => {
    // The nav grid only knows a 1.6 m agent, so every ground unit walks wherever it is walkable: an
    // overhang must clear the tallest of them (the 3.2 m bulwark at baseline), or it would walk through it.
    const low: string[] = [];
    for (let r = 0; r < MAP_ROWS; r++) {
      for (let c = 0; c < MAP_COLS; c++) {
        if (!walkable(c, r)) continue;
        const x = cellX(c);
        const z = cellZ(r);
        const floor = nav.heightAt(x, z);
        for (const box of collision.boxes) {
          if ((box.flags & COL.ENEMY) === 0 || box.minX >= x + 0.5 || box.maxX <= x - 0.5 || box.minZ >= z + 0.5 || box.maxZ <= z - 0.5) continue;
          if (box.minY > floor + 0.76 && box.minY < floor + 3.3 - 1e-6) low.push(`(${x}, ${z}) under ${box.tag || 'a box'} at ${box.minY}`);
        }
      }
    }
    expect(low).toEqual([]);
  });

  it('keeps hazards out of the nav grid and the slag below the banks', () => {
    for (const hazard of level.hazards) {
      const a = hazard.aabb;
      for (let x = Math.floor(a.minX) + 0.5; x < a.maxX; x++) {
        for (let z = Math.floor(a.minZ) + 0.5; z < a.maxZ; z++) expect(nav.isWalkable(x, z), `${hazard.kind} at (${x}, ${z})`).toBe(false);
      }
      expect(hazard.dps).toBeGreaterThan(0);
      if (hazard.kind === 'slag') expect(a.maxY).toBeLessThan(0);
    }
    expect(level.hazards.filter((h) => h.kind === 'slag').length).toBeGreaterThanOrEqual(1);
    expect(level.hazards.filter((h) => h.kind === 'steam').length).toBeGreaterThanOrEqual(2);
    expect(level.hazards.filter((h) => h.kind === 'arc').length).toBeGreaterThanOrEqual(1);
  });
});

describe('perimeter', () => {
  it('is sealed: no walkable cell on the rim, a player-blocking wall up to y = 40 all around', () => {
    for (let c = 0; c < MAP_COLS; c++) {
      expect(walkable(c, 0)).toBe(false);
      expect(walkable(c, MAP_ROWS - 1)).toBe(false);
    }
    for (let r = 0; r < MAP_ROWS; r++) {
      expect(walkable(0, r)).toBe(false);
      expect(walkable(MAP_COLS - 1, r)).toBe(false);
    }
    const probe = (x: number, y: number, z: number): boolean =>
      collision.overlapBox({ minX: x - 0.1, maxX: x + 0.1, minY: y - 0.1, maxY: y + 0.1, minZ: z - 0.1, maxZ: z + 0.1 }, COL.PLAYER) !== -1;
    for (let y = -1.5; y < MAP.maxY; y += 0.5) {
      for (let x = MAP.minX + 0.5; x < MAP.maxX; x += 0.5) {
        expect(probe(x, y, MAP.minZ + 0.5), `north rim at x ${x}, y ${y}`).toBe(true);
        expect(probe(x, y, MAP.maxZ - 0.5), `south rim at x ${x}, y ${y}`).toBe(true);
      }
      for (let z = MAP.minZ + 0.5; z < MAP.maxZ; z += 0.5) {
        expect(probe(MAP.minX + 0.5, y, z), `west rim at z ${z}, y ${y}`).toBe(true);
        expect(probe(MAP.maxX - 0.5, y, z), `east rim at z ${z}, y ${y}`).toBe(true);
      }
    }
  });

  it('cannot be left by walking: a body pushed outward from the rim cells stays inside', () => {
    const out = makeMoveResult();
    const pos = new THREE.Vector3();
    const delta = new THREE.Vector3();
    for (let i = 0; i < 400; i++) {
      // Points all around the inside of the parapet, pushed 6 m straight out.
      const t = i / 400;
      const side = Math.floor(t * 4);
      const u = t * 4 - side;
      if (side === 0) pos.set(MAP.minX + 2 + u * 146, 0, MAP.minZ + 1.6), delta.set(0, 0, -6);
      else if (side === 1) pos.set(MAP.minX + 2 + u * 146, 0, MAP.maxZ - 1.6), delta.set(0, 0, 6);
      else if (side === 2) pos.set(MAP.minX + 1.6, 0, MAP.minZ + 2 + u * 86), delta.set(-6, 0, 0);
      else pos.set(MAP.maxX - 1.6, 0, MAP.minZ + 2 + u * 86), delta.set(6, 0, 0);
      pos.y = Math.max(0, collision.groundHeight(pos.x, pos.z, 4, COL.PLAYER)) + 1.3;
      collision.moveAndSlide(pos, PLAYER.HALF_WIDTH, PLAYER.HEIGHT, delta, COL.PLAYER, PLAYER.STEP_UP, 0, out);
      expect(pos.x).toBeGreaterThan(MAP.minX + 1);
      expect(pos.x).toBeLessThan(MAP.maxX - 1);
      expect(pos.z).toBeGreaterThan(MAP.minZ + 1);
      expect(pos.z).toBeLessThan(MAP.maxZ - 1);
    }
  });

  it('has a floor under every interior point (nothing to fall through)', () => {
    for (let r = 1; r < MAP_ROWS - 1; r++) {
      for (let c = 1; c < MAP_COLS - 1; c++) {
        const floor = collision.groundHeight(cellX(c), cellZ(r), 60, COL.PLAYER);
        expect(floor).toBeGreaterThanOrEqual(CHANNEL_FLOOR);
      }
    }
  });

  it('keeps the zone walls unclimbable', () => {
    for (const x of [-25, 29]) {
      for (let z = MAP.minZ + 0.5; z < MAP.maxZ; z += 1) {
        const inGate = level.gates.some((g) => Math.abs(g.x - x) < 0.01 && z > g.aabb.minZ && z < g.aabb.maxZ);
        for (let y = inGate ? 5.5 : 0.5; y < MAP.maxY; y += 1) {
          const hit = collision.overlapBox({ minX: x - 0.1, maxX: x + 0.1, minY: y - 0.1, maxY: y + 0.1, minZ: z - 0.1, maxZ: z + 0.1 }, COL.PLAYER);
          expect(hit, `wall band at x ${x}, z ${z}, y ${y}`).not.toBe(-1);
        }
      }
    }
  });
});

describe('everything visible below 16 m inside the perimeter is collidable', () => {
  const need = COL.ENEMY | COL.PROJECTILE;
  const inside = (x: number, z: number): boolean => x > MAP.minX && x < MAP.maxX && z > MAP.minZ && z < MAP.maxZ;
  const solidAt = (x: number, y: number, z: number): boolean => {
    for (const box of level.solids as BoxDesc[]) {
      const flags = box.flags ?? COL.SOLID;
      // Railings are the contract's own see-through, shoot-through exception.
      if ((flags & need) !== need && flags !== COL.RAILING) continue;
      if (x >= box.minX - 0.02 && x <= box.maxX + 0.02 && y >= box.minY - 0.02 && y <= box.maxY + 0.02 && z >= box.minZ - 0.02 && z <= box.maxZ + 0.02) return true;
    }
    return false;
  };

  it('backs every substantial visual box with collision', () => {
    for (const v of level.boxes) {
      const size = Math.min(v.x1 - v.x0, v.y1 - v.y0, v.z1 - v.z0);
      const cx = (v.x0 + v.x1) / 2;
      const cy = (v.y0 + v.y1) / 2;
      const cz = (v.z0 + v.z1) / 2;
      // Flat faces, paint and thin flush trim ride on their parent; set dressing lives outside or above.
      if (size < 0.3 || !inside(cx, cz) || v.y0 >= 16 || cy < 0) continue;
      const probeY = Math.min(cy, 15.9);
      expect(solidAt(cx, probeY, cz), `visual box at (${cx}, ${cy}, ${cz})`).toBe(true);
    }
  });

  it('backs wedges, cylinders and instanced props with collision', () => {
    for (const w of level.wedges) {
      const cx = (w.x0 + w.x1) / 2;
      const cz = (w.z0 + w.z1) / 2;
      if (!inside(cx, cz) || w.y0 >= 16) continue;
      expect(solidAt(cx, (w.y0 + (w.yLow + w.yHigh) / 2) / 2 + 0.01, cz), `wedge at (${cx}, ${cz})`).toBe(true);
    }
    for (const c of level.cylinders) {
      if (!inside(c.x, c.z) || c.y0 >= 16 || c.y0 < -1.5) continue;
      const upright = c.axis === 'y';
      // Flush floor markings (pad plates, 5 cm) ride on their floor like paint does.
      if (upright && c.y1 - c.y0 < 0.1) continue;
      const x = c.axis === 'x' ? c.x + c.y1 / 2 : c.x;
      const z = c.axis === 'z' ? c.z + c.y1 / 2 : c.z;
      const y = upright ? Math.min((c.y0 + c.y1) / 2, 15.9) : c.y0;
      expect(solidAt(x, y, z), `cylinder at (${x}, ${y}, ${z})`).toBe(true);
    }
    for (const kind of ['container', 'crate', 'post', 'mast', 'pipe'] as const) {
      for (const p of level.instances[kind]) {
        if (!inside(p.x, p.z) || p.y >= 16 || p.y < 0) continue;
        // Unit shapes: boxes sit on their base centre; pipes run from their start along an axis.
        let x = p.x;
        let y = p.y + Math.min(p.sy / 2, 15.9 - p.y);
        let z = p.z;
        if (kind === 'pipe' && p.turns !== 0) {
          y = p.y;
          if (p.turns === 1) x = p.x + p.sy / 2;
          else z = p.z + p.sy / 2;
        }
        expect(solidAt(x, y, z), `${kind} at (${x}, ${y}, ${z})`).toBe(true);
      }
    }
  });
});

describe('round shells', () => {
  it('keeps the collision of every tank, column and drum within 6.5 % of its radius of the round wall', () => {
    let checked = 0;
    for (const c of level.cylinders) {
      if (c.axis !== 'y' || c.r0 !== c.r1 || c.y1 - c.y0 < 0.5) continue;
      const boxes = (level.solids as BoxDesc[]).filter(
        (b) => b.tag === 'round' && b.minY === c.y0 && b.maxY === c.y1 && Math.abs((b.minX + b.maxX) / 2 - c.x) < 1e-6 && Math.abs((b.minZ + b.maxZ) / 2 - c.z) < 1e-6,
      );
      if (boxes.length === 0) continue;
      checked++;
      const r = c.r0;
      const tolerance = r * (boxes.length >= 5 ? 0.041 : 0.066);
      // Outward: no box corner pokes further out of the round wall than the tolerance.
      for (const b of boxes) expect(Math.hypot(b.maxX - c.x, b.maxZ - c.z) - r, `overhang at (${c.x}, ${c.z})`).toBeLessThanOrEqual(tolerance);
      // Inward: no point of the round wall is further from the collision than the tolerance.
      for (let k = 0; k < 360; k++) {
        const angle = (k / 360) * Math.PI * 2;
        const x = c.x + Math.cos(angle) * r;
        const z = c.z + Math.sin(angle) * r;
        let gap = Infinity;
        for (const b of boxes) gap = Math.min(gap, footprintDistance(b, x, z));
        expect(gap, `gap at (${c.x}, ${c.z}), ${k} degrees`).toBeLessThanOrEqual(tolerance);
      }
    }
    // Three tanks, three columns and the three drums of the cradle.
    expect(checked).toBeGreaterThanOrEqual(9);
  });
});

describe('jump pads', () => {
  it('has two in the refinery, two on the spire and one on the deck', () => {
    const count = (zone: ZoneId): number => level.jumpPads.filter((p) => p.zone === zone).length;
    expect(count('refinery')).toBe(2);
    expect(count('spire')).toBe(2);
    expect(count('deck')).toBeGreaterThanOrEqual(1);
  });

  it('flies every arc clear of geometry and lands it on its walkable target', () => {
    const p = new THREE.Vector3();
    for (const pad of level.jumpPads) {
      const label = `pad at (${pad.x}, ${pad.z})`;
      const from = { x: pad.x, y: pad.y, z: pad.z };
      const to = { x: pad.tx, y: pad.ty, z: pad.tz };
      expect(nav.isWalkable(pad.x, pad.z), label).toBe(true);
      expect(nav.heightAt(pad.x, pad.z, -99), label).toBe(pad.y);
      expect(nav.isWalkable(pad.tx, pad.tz), label).toBe(true);
      expect(nav.heightAt(pad.tx, pad.tz, -99), label).toBe(pad.ty);
      expect(nav.isReachable(START, to), label).toBe(true);
      expect(clearance(pad.tx, pad.ty, pad.tz, 2), label).toBeGreaterThanOrEqual(1.5);
      // The pad itself is open floor with clear sky for the launch.
      expect(clearance(pad.x, pad.y, pad.z, 2), label).toBeGreaterThanOrEqual(pad.radius);

      const arc = solvePadArc(from, to, pad.apex);
      sampleArc(from, arc, arc.time, p);
      expect(p.distanceTo(new THREE.Vector3(to.x, to.y, to.z)), label).toBeLessThan(1e-6);
      expect(arc.time).toBeGreaterThan(0.5);
      expect(arc.time).toBeLessThan(2.2);
      // Sweep a generous body (0.6 m half width instead of 0.35, 2 m tall) along the whole arc.
      const steps = Math.ceil(arc.time * 240);
      for (let i = 1; i < steps; i++) {
        sampleArc(from, arc, (i / steps) * arc.time, p);
        const body: Aabb = { minX: p.x - 0.6, maxX: p.x + 0.6, minZ: p.z - 0.6, maxZ: p.z + 0.6, minY: p.y + 0.02, maxY: p.y + 2 };
        const hit = collision.overlapBox(body, COL.PLAYER);
        expect(hit, `${label}: blocked at (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) by ${hit >= 0 ? collision.boxes[hit]!.tag : ''}`).toBe(-1);
      }
    }
  });

  it('lands a simulated player body next to the target at 30 Hz and 60 Hz', () => {
    const out = makeMoveResult();
    const pos = new THREE.Vector3();
    const vel = new THREE.Vector3();
    const delta = new THREE.Vector3();
    for (const pad of level.jumpPads) {
      const arc = solvePadArc({ x: pad.x, y: pad.y, z: pad.z }, { x: pad.tx, y: pad.ty, z: pad.tz }, pad.apex);
      for (const hz of [30, 60]) {
        const dt = 1 / hz;
        pos.set(pad.x, pad.y, pad.z);
        vel.set(arc.vx, arc.vy, arc.vz);
        let grounded = false;
        for (let i = 0; i < hz * 4 && !grounded; i++) {
          // Trapezoid integration: what an exact-gravity controller flies.
          delta.set(vel.x * dt, vel.y * dt - 0.5 * PLAYER.GRAVITY * dt * dt, vel.z * dt);
          vel.y -= PLAYER.GRAVITY * dt;
          collision.moveAndSlide(pos, PLAYER.HALF_WIDTH, PLAYER.HEIGHT, delta, COL.PLAYER, 0, 0, out);
          grounded = out.grounded && vel.y < 0;
          expect(out.hitX || out.hitZ || out.hitCeiling, `pad at (${pad.x}, ${pad.z}) at ${hz} Hz`).toBe(false);
        }
        expect(grounded).toBe(true);
        expect(pos.y).toBeCloseTo(pad.ty, 3);
        expect(Math.hypot(pos.x - pad.tx, pos.z - pad.tz), `pad at (${pad.x}, ${pad.z}) at ${hz} Hz`).toBeLessThan(1);
      }
    }
  });
});

describe('camera clearances', () => {
  const dressingDistance = (p: { x: number; y: number; z: number }): number => {
    let best = Infinity;
    for (const box of level.dressing) best = Math.min(best, sphereBoxDistance(box, p));
    return best;
  };

  it('keeps a 1 m tube free along the exact menu camera curve', () => {
    const path = buildCinematicPath();
    expect(path.length).toBeGreaterThanOrEqual(5);
    expect(path.length).toBeLessThanOrEqual(8);
    for (const key of path) {
      expect(key.seconds).toBeGreaterThan(0);
      expect(key.position.distanceTo(key.target)).toBeGreaterThan(3);
    }
    const curves = cinematicCurves(path);
    expect(curves.length).toBe(3);
    expect(curves.flatMap((c) => c.keys).sort((a, b) => a - b)).toEqual(path.map((_, i) => i));
    let samples = 0;
    sampleCinematicPath(path, 0.2, (point, shot) => {
      samples++;
      const label = `shot ${shot} at (${point.x.toFixed(1)}, ${point.y.toFixed(1)}, ${point.z.toFixed(1)})`;
      expect(collision.overlapSphere(point, 1.05, GEOMETRY), label).toBe(false);
      expect(dressingDistance(point), label).toBeGreaterThan(1.05);
    });
    expect(samples).toBeGreaterThan(400);
  });

  it('matches the reference curve of the contract (centripetal Catmull-Rom, open per shot)', () => {
    const path = buildCinematicPath();
    const curves = cinematicCurves(path);
    const first = curves[0]!;
    expect(first.closed).toBe(false);
    expect(first.keys).toEqual([0, 1, 2]);
    expect(first.segments).toBe(2);
    const reference = new THREE.CatmullRomCurve3([path[0]!.position, path[1]!.position, path[2]!.position], false, 'centripetal');
    for (const t of [0, 0.2, 0.5, 0.77, 1]) expect(first.position.getPoint(t).distanceTo(reference.getPoint(t))).toBeLessThan(1e-9);
    // A path without cuts is one closed loop over all keys.
    const loop = cinematicCurves(path.map((k) => ({ ...k, cut: false })));
    expect(loop.length).toBe(1);
    expect(loop[0]!.closed).toBe(true);
    expect(loop[0]!.segments).toBe(path.length);
    // A shot may wrap from the last key to key 0.
    const wrapped = cinematicCurves(path.map((k, i) => ({ ...k, cut: i === 1 || i === 4 })));
    expect(wrapped.map((c) => c.keys)).toEqual([
      [5, 6, 7, 0, 1],
      [2, 3, 4],
    ]);
  });

  it('keeps the boss volume free of all geometry and the hover height inside the boss band', () => {
    // The design band of the anchor (9-13 m). Deliberately NOT read from the conductor's data row: its
    // hoverMin / hoverMax are the bob range AROUND this anchor (WorldSystem.bossArena), tuned by the boss.
    expect(ARENA.hoverHeight).toBeGreaterThanOrEqual(9);
    expect(ARENA.hoverHeight).toBeLessThanOrEqual(13);
    // The clear cylinder holds the whole machine at its anchor (10 m across, 10 m tall) with room to bob.
    expect(ARENA.hoverHeight - BOSS_VOLUME.fromY).toBeGreaterThanOrEqual(6);
    expect(BOSS_VOLUME.toY - ARENA.hoverHeight).toBeGreaterThanOrEqual(6);
    expect(BOSS_VOLUME.radius).toBeGreaterThanOrEqual(12);
    const intersects = (box: Aabb): boolean => {
      if (box.maxY <= BOSS_VOLUME.fromY || box.minY >= BOSS_VOLUME.toY) return false;
      return footprintDistance(box, ARENA.x, ARENA.z) < BOSS_VOLUME.radius;
    };
    for (const box of collision.boxes) {
      if ((box.flags & GEOMETRY) === 0) continue;
      expect(intersects(box), `solid ${box.tag} at (${box.minX}, ${box.minY}, ${box.minZ})`).toBe(false);
    }
    for (const box of level.dressing) expect(intersects(box)).toBe(false);
    for (const v of level.boxes) {
      expect(intersects({ minX: v.x0, minY: v.y0, minZ: v.z0, maxX: v.x1, maxY: v.y1, maxZ: v.z1 })).toBe(false);
    }
    for (const l of level.lights) {
      expect(intersects({ minX: l.x0, minY: l.y0, minZ: l.z0, maxX: l.x1, maxY: l.y1, maxZ: l.z1 })).toBe(false);
    }
    // In plain sight from the pit floor: the anchor is visible from a ring of points around the arena.
    const anchor = { x: ARENA.x, y: ARENA.hoverHeight, z: ARENA.z };
    let seen = 0;
    let total = 0;
    for (let k = 0; k < 48; k++) {
      for (const radius of [6, 10, 14, 18]) {
        const a = (k / 48) * Math.PI * 2;
        const x = ARENA.x + Math.cos(a) * radius;
        const z = ARENA.z + Math.sin(a) * radius;
        if (!nav.isWalkable(x, z)) continue;
        total++;
        if (collision.lineOfSight({ x, y: nav.heightAt(x, z) + PLAYER.EYE, z }, anchor, COL.PROJECTILE)) seen++;
      }
    }
    expect(total).toBeGreaterThan(120);
    expect(seen / total).toBeGreaterThan(0.95);
  });

  it('keeps the victory orbit ring clear by 1.5 m', () => {
    const radius = ARENA.radius * 1.25;
    const y = ARENA.hoverHeight * 0.8;
    const p = new THREE.Vector3();
    // Only the lights anywhere near the ring matter (they are flush on solids, but check them anyway).
    const lights: Aabb[] = level.lights
      .map((l) => ({ minX: l.x0, minY: l.y0, minZ: l.z0, maxX: l.x1, maxY: l.y1, maxZ: l.z1 }))
      .filter((box) => box.maxY > y - 3 && box.minY < y + 3);
    let nearestLight = Infinity;
    let nearestDressing = Infinity;
    const blocked: string[] = [];
    for (let k = 0; k < 720; k++) {
      const a = (k / 720) * Math.PI * 2;
      p.set(ARENA.x + Math.cos(a) * radius, y, ARENA.z + Math.sin(a) * radius);
      if (collision.overlapSphere(p, 1.55, GEOMETRY)) blocked.push(`(${p.x.toFixed(1)}, ${p.z.toFixed(1)})`);
      nearestDressing = Math.min(nearestDressing, dressingDistance(p));
      for (const box of lights) nearestLight = Math.min(nearestLight, sphereBoxDistance(box, p));
    }
    expect(blocked).toEqual([]);
    expect(nearestDressing).toBeGreaterThan(1.55);
    expect(nearestLight).toBeGreaterThan(1.5);
    // The ring crosses the east wall band over its gate portals: the beacons on their headers (drawn by
    // the view, flush on the header) stay below it too.
    for (const kind of ['main', 'side'] as const) expect(y - (GATE_HEAD_TOP[kind] + GATE_BEACON_HEIGHT)).toBeGreaterThanOrEqual(1.5);
  });
});
