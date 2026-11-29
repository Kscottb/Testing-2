/**
 * Perimeter of MERIDIAN-7: base floors, parapet + railing + player clip, the two zone wall bands with
 * their gate portals, and the non-colliding rig structure outside and below the deck.
 */
import { COL } from '../core/constants';
import { PALETTE } from '../core/palette';
import type { ZoneId } from '../core/types';
import type { LevelBuilder } from './builder';
import {
  ARENA,
  BAND_EAST,
  BAND_WEST,
  CHUNK_OUTER,
  FACE,
  GATE_HALF_THICKNESS,
  GATE_HEAD_TOP,
  GATE_HEIGHT,
  GATE_PILLAR,
  MAP,
  PARAPET_HEIGHT,
  WALL_HEIGHT,
} from './defs';

/** Neutral work-light colour (never one of the five gameplay accents). */
export const LAMP_WARM = 0xffe2b8;
export const LAMP_COOL = 0xcfe0f2;
export const RAIL_COLOR = 0x8d939a;

interface Doorway {
  kind: 'main' | 'side';
  z0: number;
  z1: number;
}

export const DOORS_WEST: readonly Doorway[] = [
  { kind: 'side', z0: -33, z1: -27 },
  { kind: 'main', z0: -5, z1: 5 },
];
export const DOORS_EAST: readonly Doorway[] = [
  { kind: 'main', z0: -5, z1: 5 },
  { kind: 'side', z0: 27, z1: 33 },
];

function wallBand(b: LevelBuilder, band: { x0: number; x1: number; mid: number }, doors: readonly Doorway[], from: ZoneId, to: ZoneId): void {
  const { x0, x1, mid } = band;
  const zMin = MAP.minZ + 1;
  const zMax = MAP.maxZ - 1;
  const PILLAR = GATE_PILLAR;
  const segment = (za: number, zb: number): void => {
    b.box(x0, 0, za, x1, WALL_HEIGHT, zb, 'hull', { mini: 'wall', top: 'hullDark' });
    // Orange waistband and a dark plinth: flush trim on the solid wall.
    b.visual(x0 - 0.03, 2.6, za, x1 + 0.03, 2.9, zb, 'trim', { cast: false, faces: FACE.PX | FACE.NX });
    b.visual(x0 - 0.05, 0, za, x1 + 0.05, 0.45, zb, 'hullDark', { cast: false, faces: FACE.PX | FACE.NX | FACE.PY });
    // Buttresses break the long wall into bays; each carries a small work light.
    const bays = Math.floor((zb - za) / 8);
    for (let i = 1; i <= bays; i++) {
      const z = za + ((zb - za) * i) / (bays + 1);
      b.box(x0 - 0.3, 0, z - 0.5, x1 + 0.3, WALL_HEIGHT + 0.3, z + 0.5, 'hullDark', { cast: false });
      b.light(x0 - 0.33, 3.9, z - 0.12, x0 - 0.3, 4.5, z + 0.12, LAMP_COOL, { intensity: 2.2 });
      b.light(x1 + 0.3, 3.9, z - 0.12, x1 + 0.33, 4.5, z + 0.12, LAMP_COOL, { intensity: 2.2 });
    }
  };
  let cursor = zMin;
  for (const door of doors) {
    segment(cursor, door.z0 - PILLAR);
    cursor = door.z1 + PILLAR;
    const main = door.kind === 'main';
    // Portal: two frame pillars standing proud of the wall and a header across them. The header of the
    // east band (and the beacons on it) stays below the victory camera ring (8.8 m - 1.5 m).
    const headTop = GATE_HEAD_TOP[door.kind];
    b.box(x0 - 0.35, GATE_HEIGHT, door.z0 - PILLAR, x1 + 0.35, headTop, door.z1 + PILLAR, 'hullDark', { top: 'hull', mini: 'wall' });
    for (const zs of [door.z0 - PILLAR, door.z1]) {
      b.box(x0 - 0.35, 0, zs, x1 + 0.35, GATE_HEIGHT, zs + PILLAR, 'hullDark', { mini: 'wall' });
      // Safety-orange kick plates on the pillar feet.
      b.visual(x0 - 0.39, 0, zs - 0.03, x1 + 0.39, 0.5, zs + PILLAR + 0.03, 'trim', { cast: false, faces: FACE.SIDES });
    }
    const id = `${from}-${to}:${door.kind}`;
    b.gate({
      id,
      from,
      to,
      kind: door.kind,
      aabb: { minX: mid - GATE_HALF_THICKNESS, minY: 0, minZ: door.z0, maxX: mid + GATE_HALF_THICKNESS, maxY: GATE_HEIGHT, maxZ: door.z1 },
      tag: `gate:${id}`,
      x: mid,
      z: (door.z0 + door.z1) / 2,
    });
    // Threshold: grating through the doorway with hazard strips on both sills.
    b.floorMaterial(x0, door.z0, x1, door.z1, 'grate');
    b.paint(x0 - 0.9, door.z0, x0 - 0.35, door.z1, 0, 'hazard');
    b.paint(x1 + 0.35, door.z0, x1 + 0.9, door.z1, 0, 'hazard');
    // Zone names over the main gates, a marker over the side gates.
    const zc = (door.z0 + door.z1) / 2;
    const signY = (GATE_HEIGHT + headTop) / 2;
    if (main) {
      b.sign(to, x0 - 0.36, signY, zc, 8.4, 1.4, 'x-');
      b.sign(from, x1 + 0.36, signY, zc, 8.4, 1.4, 'x+');
    } else {
      b.sign('gateSide', x0 - 0.36, signY, zc, 4.6, 1, 'x-');
      b.sign('gateSide', x1 + 0.36, signY, zc, 4.6, 1, 'x+');
    }
  }
  segment(cursor, zMax);
  // Nobody climbs over a zone wall, whatever perks or pads are in play.
  b.collide(x0, WALL_HEIGHT, MAP.minZ, x1, MAP.maxY, MAP.maxZ, COL.PLAYER_CLIP, 'metal', 'clip', false);
}

function parapet(b: LevelBuilder): void {
  const h = PARAPET_HEIGHT;
  const { minX, maxX, minZ, maxZ, maxY } = MAP;
  const sides: [number, number, number, number][] = [
    [minX, minZ, maxX, minZ + 1],
    [minX, maxZ - 1, maxX, maxZ],
    [minX, minZ + 1, minX + 1, maxZ - 1],
    [maxX - 1, minZ + 1, maxX, maxZ - 1],
  ];
  for (const [x0, z0, x1, z1] of sides) {
    // The slag channel runs out under the north and south parapets: the wall goes down to its bed there.
    b.box(x0, -2, z0, x1, h, z1, 'hull', { mini: 'wall', top: 'trim', chunk: CHUNK_OUTER, faces: FACE.ALL, ao: true });
    b.collide(x0, h, z0, x1, maxY, z1, COL.PLAYER_CLIP, 'metal', 'clip', false);
  }
  // Railing on top of the parapet, toward the inside.
  b.railing(minX + 0.85, minZ + 0.85, maxX - 0.85, minZ + 0.85, h, RAIL_COLOR);
  b.railing(minX + 0.85, maxZ - 0.85, maxX - 0.85, maxZ - 0.85, h, RAIL_COLOR);
  b.railing(minX + 0.85, minZ + 0.85, minX + 0.85, maxZ - 0.85, h, RAIL_COLOR);
  b.railing(maxX - 0.85, minZ + 0.85, maxX - 0.85, maxZ - 0.85, h, RAIL_COLOR);
  // Guidance strip along the foot of the parapet: a thin cyan line that outlines the rig at night.
  const g = PALETTE.guideCyan;
  for (let x = minX + 2; x < maxX - 2; x += 6) {
    const phase = ((x - minX) / 36) % 1;
    b.light(x, 0.9, minZ + 1, x + 2.4, 0.98, minZ + 1.03, g, { intensity: 1.6, mode: 'chase', phase });
    b.light(x, 0.9, maxZ - 1.03, x + 2.4, 0.98, maxZ - 1, g, { intensity: 1.6, mode: 'chase', phase });
  }
  for (let z = minZ + 2; z < maxZ - 2; z += 6) {
    const phase = ((z - minZ) / 36) % 1;
    b.light(minX + 1, 0.9, z, minX + 1.03, 0.98, z + 2.4, g, { intensity: 1.6, mode: 'chase', phase });
    b.light(maxX - 1.03, 0.9, z, maxX - 1, 0.98, z + 2.4, g, { intensity: 1.6, mode: 'chase', phase });
  }
}

/** Everything outside the walls: hull skirt, keel, struts, thruster pods, outriggers and antenna masts. */
function dressing(b: LevelBuilder): void {
  const { minX, maxX, minZ, maxZ } = MAP;
  // Hull skirt under the deck edge and the darker machine deck below it.
  b.dressBox(minX - 1.5, -3.4, minZ - 1.5, maxX + 1.5, -2.05, maxZ + 1.5, 'hull', { faces: FACE.SIDES | FACE.PY | FACE.NY });
  b.dressBox(minX - 1.56, -2.75, minZ - 1.56, maxX + 1.56, -2.4, maxZ + 1.56, 'trim', { faces: FACE.SIDES, cast: false });
  b.dressBox(minX + 4, -9, minZ + 4, maxX - 4, -3.4, maxZ - 4, 'hullDark', { faces: FACE.SIDES | FACE.NY });
  b.dressBox(minX + 14, -16, minZ + 12, maxX - 14, -9, maxZ - 12, 'dark', { faces: FACE.SIDES | FACE.NY });
  // Keel spine with a long sensor boom under the Core Spire.
  b.dressBox(-58, -24, -5, 62, -16, 5, 'hullDark', { faces: FACE.SIDES | FACE.NY });
  b.tube(ARENA.x, -70, ARENA.z, 46, 0.4, 'y', 'dark', { chunk: CHUNK_OUTER, r1: 3.2, segments: 12, cast: true });
  b.dress({ minX: ARENA.x - 4, minY: -70, minZ: -4, maxX: ARENA.x + 4, maxY: -24, maxZ: 4 });
  b.light(ARENA.x - 0.5, -70.6, -0.5, ARENA.x + 0.5, -69.8, 0.5, PALETTE.beaconRed, { intensity: 5, mode: 'blink', phase: 0.5, chunk: CHUNK_OUTER });

  // Thruster pods hanging under the deck on pylons, six of them, with a soft warm exhaust glow.
  const pods: [number, number][] = [
    [-52, -30],
    [-52, 30],
    [2, -34],
    [2, 34],
    [52, -30],
    [52, 30],
  ];
  for (const [x, z] of pods) {
    b.dressBox(x - 2, -16, z - 2, x + 2, -9, z + 2, 'hullDark');
    b.tube(x, -30, z, 15, 5.2, 'y', 'hull', { chunk: CHUNK_OUTER, segments: 20, cast: true });
    b.tube(x, -33.5, z, 3.5, 4.6, 'y', 'dark', { chunk: CHUNK_OUTER, r1: 3.4, segments: 20, cast: false });
    b.tube(x, -18.3, z, 0.6, 5.35, 'y', 'trim', { chunk: CHUNK_OUTER, segments: 20, cast: false });
    b.dress({ minX: x - 5.4, minY: -34, minZ: z - 5.4, maxX: x + 5.4, maxY: -9, maxZ: z + 5.4 });
    b.light(x - 2.4, -33.6, z - 2.4, x + 2.4, -33.4, z + 2.4, LAMP_WARM, { intensity: 2.6, mode: 'pulse', phase: (x + z + 100) / 37, chunk: CHUNK_OUTER });
  }

  // Outriggers at the four corners carrying tall antenna masts with red beacons.
  const corners: [number, number, number][] = [
    [minX - 6, minZ - 6, 44],
    [minX - 6, maxZ + 6, 36],
    [maxX + 6, minZ - 6, 52],
    [maxX + 6, maxZ + 6, 40],
  ];
  let k = 0;
  for (const [x, z, top] of corners) {
    const ix = x < 0 ? minX - 1.5 : maxX + 1.5;
    const iz = z < 0 ? minZ - 1.5 : maxZ + 1.5;
    b.dressBox(Math.min(x - 2.5, ix), -3, Math.min(z - 2.5, iz), Math.max(x + 2.5, ix), -1.2, Math.max(z + 2.5, iz), 'hullDark');
    b.dressBox(x - 1.6, -1.2, z - 1.6, x + 1.6, 1.2, z + 1.6, 'hull');
    b.mast(x, 1.2, z, top - 1.2, 0.7, 0x4a5058, 0);
    b.mast(x, top, z, 9, 0.22, 0x9aa0a6, 0);
    b.dress({ minX: x - 3, minY: -3, minZ: z - 3, maxX: x + 3, maxY: top + 9, maxZ: z + 3 });
    for (let y = 10; y < top; y += 9) {
      b.dressBox(x - 1.5, y, z - 0.12, x + 1.5, y + 0.24, z + 0.12, 'steel', { cast: false });
      b.dressBox(x - 0.12, y + 0.4, z - 1.5, x + 0.12, y + 0.64, z + 1.5, 'steel', { cast: false });
    }
    b.light(x - 0.3, top + 9, z - 0.3, x + 0.3, top + 9.5, z + 0.3, PALETTE.beaconRed, { intensity: 6, mode: 'blink', phase: k * 0.25, chunk: CHUNK_OUTER });
    b.light(x - 0.4, top * 0.55, z - 0.4, x + 0.4, top * 0.55 + 0.3, z + 0.4, PALETTE.beaconRed, { intensity: 4, mode: 'blink', phase: k * 0.25 + 0.5, chunk: CHUNK_OUTER });
    k++;
  }

  // Structural fins along the long sides (clear of the victory orbit east of the Spire).
  for (const x of [-60, -36, -12, 12, 36]) {
    for (const s of [-1, 1]) {
      const z = s < 0 ? minZ - 1.5 : maxZ + 1.5;
      b.dressBox(x - 0.6, -9, Math.min(z, z + s * 5), x + 0.6, -0.4, Math.max(z, z + s * 5), 'hullDark');
      b.dressBox(x - 1.2, -3.4, Math.min(z + s * 5, z + s * 6.5), x + 1.2, -2.2, Math.max(z + s * 5, z + s * 6.5), 'trim', { cast: false });
    }
  }
  // Radar dish arm off the west end, south of the arrival lane.
  const dishZ = 26;
  b.dressBox(minX - 7, -2.6, dishZ - 3, minX - 1.5, -1.4, dishZ + 3, 'hullDark');
  b.mast(minX - 5.5, -1.4, dishZ, 13, 0.6, 0x4a5058, 0);
  b.tube(minX - 5.5, 11.6, dishZ, 1.2, 0.5, 'y', 'hull', { chunk: CHUNK_OUTER, r1: 3.4, segments: 20, cast: false });
  b.dress({ minX: minX - 9, minY: -3, minZ: dishZ - 3.5, maxX: minX - 1.5, maxY: 13, maxZ: dishZ + 3.5 });
  b.light(minX - 5.7, 12.9, dishZ - 0.2, minX - 5.3, 13.3, dishZ + 0.2, PALETTE.beaconRed, { intensity: 5, mode: 'blink', phase: 0.15, chunk: CHUNK_OUTER });
}

export function buildPerimeter(b: LevelBuilder): void {
  b.floor(MAP.minX, MAP.minZ, BAND_WEST.mid, MAP.maxZ, 0, 'deck');
  b.floor(BAND_WEST.mid, MAP.minZ, BAND_EAST.mid, MAP.maxZ, 0, 'plate');
  b.floor(BAND_EAST.mid, MAP.minZ, MAP.maxX, MAP.maxZ, 0, 'spire');
  parapet(b);
  wallBand(b, BAND_WEST, DOORS_WEST, 'deck', 'refinery');
  wallBand(b, BAND_EAST, DOORS_EAST, 'refinery', 'spire');
  dressing(b);
}
