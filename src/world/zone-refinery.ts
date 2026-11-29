/**
 * REFINERY (x -25 .. 29): dense and vertical. A molten slag channel splits it north-south (two solid
 * bridges, one jump pad across), terraces at 1.5 m and 3 m climb in the south-west and north-east
 * corners, storage tanks and distillation columns fill the other two, and pipe racks run overhead.
 */
import { COL } from '../core/constants';
import { PALETTE } from '../core/palette';
import type { LevelBuilder } from './builder';
import { CHANNEL_FLOOR, CHUNK_OUTER, FACE, MAP, SLAG_SURFACE, TERRACE_HIGH, TERRACE_LOW } from './defs';
import { LAMP_COOL, LAMP_WARM, RAIL_COLOR } from './perimeter';
import { CRATE, READ, dropPadMark, lightMast } from './zone-deck';

export const CHANNEL = { x0: 0, x1: 5 } as const;
/** Bridges over the channel (z ranges). */
export const BRIDGES: readonly (readonly [number, number])[] = [
  [-26, -20],
  [20, 26],
];
export const SLAG_DPS = 35;
export const STEAM_DPS = 14;
const PIPE_COLORS = [0x9ba1a6, 0x7d858c, 0xb9b3a2] as const;
export const RACK_BOTTOM = 4.6;
export const RACK_TOP = 5.6;

/**
 * Overhead pipe rack: two beams, cross ties, three pipes on T-posts; solid for flyers, shots and
 * grenades. `across` is the centre line, `posts` the positions of the supports along the rack.
 */
function pipeRack(b: LevelBuilder, axis: 'x' | 'z', from: number, to: number, across: number, posts: readonly number[]): void {
  const a0 = across - 1;
  const a1 = across + 1;
  const y = RACK_BOTTOM;
  const alongX = axis === 'x';
  // One solid box for flyers, shots and grenades; the rack itself is beams, ties and pipes with gaps
  // between them, so marks must not stick to the box.
  if (alongX) {
    b.collide(from, y, a0, to, RACK_TOP, a1, COL.SOLID, 'metal', 'rack', false);
    b.visual(from, y, a0, to, y + 0.28, a0 + 0.2, 'hullDark', { faces: FACE.ALL, ao: false });
    b.visual(from, y, a1 - 0.2, to, y + 0.28, a1, 'hullDark', { faces: FACE.ALL, ao: false });
    for (let x = from + 1; x < to; x += 2) b.visual(x - 0.07, y + 0.05, a0 + 0.2, x + 0.07, y + 0.2, a1 - 0.2, 'steel', { cast: false, faces: FACE.ALL, ao: false });
  } else {
    b.collide(a0, y, from, a1, RACK_TOP, to, COL.SOLID, 'metal', 'rack', false);
    b.visual(a0, y, from, a0 + 0.2, y + 0.28, to, 'hullDark', { faces: FACE.ALL, ao: false });
    b.visual(a1 - 0.2, y, from, a1, y + 0.28, to, 'hullDark', { faces: FACE.ALL, ao: false });
    for (let z = from + 1; z < to; z += 2) b.visual(a0 + 0.2, y + 0.05, z - 0.07, a1 - 0.2, y + 0.2, z + 0.07, 'steel', { cast: false, faces: FACE.ALL, ao: false });
  }
  [-0.58, 0, 0.58].forEach((o, i) => {
    const r = i === 1 ? 0.3 : 0.24;
    if (alongX) b.pipe(from, y + 0.28 + r, across + o, to - from, r, 'x', PIPE_COLORS[i] as number);
    else b.pipe(across + o, y + 0.28 + r, from, to - from, r, 'z', PIPE_COLORS[i] as number);
  });
  for (const p of posts) {
    const px = alongX ? p : across;
    const pz = alongX ? across : p;
    const base = b.levelAt(px, pz);
    b.box(px - 0.25, base, pz - 0.25, px + 0.25, y, pz + 0.25, 'hullDark', { cast: true });
    b.visual(px - 0.32, base, pz - 0.32, px + 0.32, base + 0.6, pz + 0.32, 'hazard', { cast: false, faces: FACE.SIDES });
    // Cross-arm under the beams and a work lamp on both sides of the post.
    if (alongX) {
      b.visual(px - 0.18, y - 0.3, a0, px + 0.18, y, a1, 'hullDark', { cast: false, faces: FACE.ALL, ao: false });
      b.light(px - 0.16, y - 0.36, a0 + 0.2, px + 0.16, y - 0.3, a0 + 0.7, LAMP_WARM, { intensity: 3.2 });
      b.light(px - 0.16, y - 0.36, a1 - 0.7, px + 0.16, y - 0.3, a1 - 0.2, LAMP_WARM, { intensity: 3.2 });
    } else {
      b.visual(a0, y - 0.3, pz - 0.18, a1, y, pz + 0.18, 'hullDark', { cast: false, faces: FACE.ALL, ao: false });
      b.light(a0 + 0.2, y - 0.36, pz - 0.16, a0 + 0.7, y - 0.3, pz + 0.16, LAMP_WARM, { intensity: 3.2 });
      b.light(a1 - 0.7, y - 0.36, pz - 0.16, a1 - 0.2, y - 0.3, pz + 0.16, LAMP_WARM, { intensity: 3.2 });
    }
  }
}

/** Storage tank: round shell with bands, a shallow dome, a ladder and its number. */
function tank(b: LevelBuilder, x: number, z: number, r: number, h: number, num: 'num1' | 'num2' | 'num3', signFacing: 'x+' | 'x-' | 'z+' | 'z-'): void {
  const base = b.levelAt(x, z);
  // Square bund: closes the wedge-shaped pockets a round shell would leave against walls.
  b.box(x - r, base, z - r, x + r, base + 1.1, z + r, 'hullDark', { mini: 'wall', top: 'grate' });
  b.visual(x - r - 0.03, base + 0.8, z - r - 0.03, x + r + 0.03, base + 1.1, z + r + 0.03, 'hazard', { cast: false, faces: FACE.SIDES });
  b.cylinder(x, z, r - 0.3, base + 1.1, base + h, 'tank', { top: false });
  // Dome: visual cone plus a box so flyers and shells meet something there.
  b.tube(x, base + h, z, 1.3, r - 0.3, 'y', 'tank', { r1: r * 0.35, segments: 28, cast: true, caps: true });
  b.collide(x - r * 0.62, base + h, z - r * 0.62, x + r * 0.62, base + h + 0.9, z + r * 0.62, COL.SOLID, 'plating', 'round', false);
  for (const yb of [0.38, 0.68]) b.tube(x, base + h * yb, z, 0.3, r - 0.24, 'y', 'trim', { caps: false, segments: 28 });
  b.tube(x, base + h - 0.25, z, 0.25, r - 0.22, 'y', 'hullDark', { caps: false, segments: 28 });
  const n = { 'x+': [1, 0], 'x-': [-1, 0], 'z+': [0, 1], 'z-': [0, -1] }[signFacing] as [number, number];
  const sx = x + n[0] * (r - 0.28);
  const sz = z + n[1] * (r - 0.28);
  b.sign(num, sx, base + h * 0.52, sz, 2.6, 2.6, signFacing, 0, 'dark');
  // Beacon on the dome.
  b.light(x - 0.2, base + h + 1.3, z - 0.2, x + 0.2, base + h + 1.6, z + 0.2, PALETTE.beaconRed, { intensity: 5, mode: 'blink', phase: ((x + z + 80) % 7) / 7 });
}

/** Low machine skid: chest-high cover with a pipe stub and a status light. */
function skid(b: LevelBuilder, x0: number, z0: number, x1: number, z1: number, h = 1.4): void {
  const y = b.levelAt((x0 + x1) / 2, (z0 + z1) / 2);
  b.box(x0, y, z0, x1, y + h, z1, 'steel', { mini: 'cover', top: 'hullDark' });
  b.visual(x0 - 0.04, y, z0 - 0.04, x1 + 0.04, y + 0.22, z1 + 0.04, 'trim', { cast: false, faces: FACE.SIDES });
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  b.box(cx - 0.35, y + h, cz - 0.35, cx + 0.35, y + h + 0.5, cz + 0.35, 'hullDark', { cast: false });
  b.light(cx - 0.12, y + h + 0.5, cz - 0.12, cx + 0.12, y + h + 0.56, cz + 0.12, LAMP_COOL, { intensity: 2.5, mode: 'pulse', phase: ((cx + cz + 60) % 5) / 5 });
}

function steamVent(b: LevelBuilder, x: number, z: number, offset: number): void {
  const y = b.levelAt(x, z);
  b.floorMaterial(x - 1, z - 1, x + 1, z + 1, 'grate');
  b.paint(x - 1.25, z - 1.25, x + 1.25, z - 1, y, 'hazard');
  b.paint(x - 1.25, z + 1, x + 1.25, z + 1.25, y, 'hazard');
  b.paint(x - 1.25, z - 1, x - 1, z + 1, y, 'hazard');
  b.paint(x + 1, z - 1, x + 1.25, z + 1, y, 'hazard');
  b.sign('steam', x, y + 0.014, z + 1.9, 2.2, 0.6, 'up', READ.north, 'yellow');
  b.hazard({
    aabb: { minX: x - 1, minY: y - 0.05, minZ: z - 1, maxX: x + 1, maxY: y + 2.8, maxZ: z + 1 },
    kind: 'steam',
    dps: STEAM_DPS,
    onSeconds: 2.2,
    offSeconds: 4.3,
    offset,
    fx: { x, y: y + 0.1, z },
  });
}

export function buildRefinery(b: LevelBuilder): void {
  const L = TERRACE_LOW;
  const H = TERRACE_HIGH;
  const { x0: cx0, x1: cx1 } = CHANNEL;

  // --- slag channel and bridges ---
  b.floor(cx0, MAP.minZ, cx1, MAP.maxZ, CHANNEL_FLOOR, 'dark');
  for (const [z0, z1] of BRIDGES) {
    b.floor(cx0, z0, cx1, z1, 0, 'grate');
    b.railing(cx0, z0 + 0.1, cx1, z0 + 0.1, 0, RAIL_COLOR);
    b.railing(cx0, z1 - 0.1, cx1, z1 - 0.1, 0, RAIL_COLOR);
    b.mini(cx0, z0, cx1, z1, 'floor', 0);
    for (let k = 0; k < 4; k++) {
      const x = cx0 + 0.4 + k * 1.2;
      b.light(x, 0, z0 + 0.3, x + 0.6, 0.04, z0 + 0.42, PALETTE.guideCyan, { intensity: 2.6, mode: 'chase', phase: k / 4 });
      b.light(x, 0, z1 - 0.42, x + 0.6, 0.04, z1 - 0.3, PALETTE.guideCyan, { intensity: 2.6, mode: 'chase', phase: k / 4 });
    }
  }
  const segments: [number, number][] = [
    [MAP.minZ + 1, BRIDGES[0]![0]],
    [BRIDGES[0]![1], BRIDGES[1]![0]],
    [BRIDGES[1]![1], MAP.maxZ - 1],
  ];
  for (const [z0, z1] of segments) {
    b.data.slag.push({ minX: cx0, minY: SLAG_SURFACE, minZ: z0, maxX: cx1, maxY: SLAG_SURFACE, maxZ: z1 });
    b.hazard({
      aabb: { minX: cx0, minY: CHANNEL_FLOOR - 0.2, minZ: z0, maxX: cx1, maxY: -0.1, maxZ: z1 },
      kind: 'slag',
      dps: SLAG_DPS,
      onSeconds: 1,
      offSeconds: 0,
      offset: 0,
      fx: { x: (cx0 + cx1) / 2, y: SLAG_SURFACE, z: (z0 + z1) / 2 },
    });
  }
  // The melt lights the lips of its channel: a hazard-amber line you can read from across the zone.
  for (const [z0, z1] of segments) {
    for (let z = z0; z < z1 - 0.01; z += 3) {
      const ze = Math.min(z1, z + 3);
      const phase = ((z + 60) % 12) / 12;
      b.light(cx0, -0.34, z, cx0 + 0.03, -0.06, ze, PALETTE.hazard, { intensity: 1.5, mode: 'pulse', phase });
      b.light(cx1 - 0.03, -0.34, z, cx1, -0.06, ze, PALETTE.hazard, { intensity: 1.5, mode: 'pulse', phase });
    }
  }
  // Spouts: the channel pours off both ends of the rig (set dressing outside the walls).
  for (const s of [-1, 1]) {
    const edge = s < 0 ? MAP.minZ : MAP.maxZ;
    b.dressBox(cx0 - 0.5, -2.6, Math.min(edge, edge + s * 3.2), cx1 + 0.5, -0.9, Math.max(edge, edge + s * 3.2), 'dark', { faces: FACE.ALL });
    b.data.slag.push({ minX: cx0 + 0.3, minY: -38, minZ: edge + s * 3.25, maxX: cx1 - 0.3, maxY: -0.95, maxZ: edge + s * 3.25 });
    b.dress({ minX: cx0, minY: -38, minZ: edge + s * 3.2 - 0.2, maxX: cx1, maxY: -0.9, maxZ: edge + s * 3.2 + 0.2 });
  }
  // Warning signs on both banks.
  for (const z of [-34, -8, 9, 34]) {
    b.sign('slag', cx0 - 1.3, 0.014, z, 4.4, 1, 'up', READ.east, 'yellow');
    b.sign('slag', cx1 + 1.3, 0.014, z, 4.4, 1, 'up', READ.west, 'yellow');
  }

  // --- terraces: south-west and north-east corners, 1.5 m with a 3 m level behind ---
  b.floor(-23, 14, -9, 44, L, 'grate');
  b.floor(-23, 31, -15, 44, H, 'grate');
  b.ramp(-18, 9, -13, 14, 0, L, 'z+');
  b.ramp(-9, 36, -4, 41, 0, L, 'x-');
  b.ramp(-23, 26, -18, 31, L, H, 'z+');
  b.floor(14, -44, 27, -14, L, 'grate');
  b.floor(20, -44, 27, -31, H, 'grate');
  b.ramp(18, -14, 23, -9, 0, L, 'z-');
  b.ramp(9, -41, 14, -36, 0, L, 'x+');
  b.ramp(22, -31, 27, -26, L, H, 'z-');
  // Railings on the 3 m edges that face the plazas (the long drops), gaps where you would jump down.
  b.railing(-15.12, 31, -15.12, 44, H, RAIL_COLOR);
  b.railing(-18, 31.12, -15, 31.12, H, RAIL_COLOR);
  b.railing(20.12, -44, 20.12, -31, H, RAIL_COLOR);
  b.railing(20, -31.12, 22, -31.12, H, RAIL_COLOR);
  // Guidance strips at the foot of every ramp.
  const foot = (x0: number, z0: number, x1: number, z1: number): void => {
    const y = Math.max(b.levelAt(x0, z0), b.levelAt(x1 - 0.01, z1 - 0.01));
    b.light(x0, y, z0, x1, y + 0.04, z1, PALETTE.guideCyan, { intensity: 2.6, mode: 'pulse' });
  };
  foot(-18, 8.7, -13, 8.85);
  foot(-3.85, 36, -3.7, 41);
  foot(-23, 25.7, -18, 25.85);
  foot(18, -8.85, 23, -8.7);
  foot(8.7, -41, 8.85, -36);
  foot(22, -25.85, 27, -25.7);

  // --- tank farm (north-west) and a third tank against the east wall ---
  tank(b, -13.5, -39.5, 4.5, 9, 'num1', 'z+');
  tank(b, -13.5, -19.5, 4.5, 10.5, 'num2', 'x+');
  tank(b, 22.5, 17, 4.5, 9.5, 'num3', 'x-');

  // --- distillation unit (south-east): three columns on a tall plinth against the parapet ---
  b.box(9, 0, 40, 27, 2.2, 44, 'hullDark', { mini: 'wall', top: 'grate' });
  b.visual(8.96, 1.9, 39.96, 27, 2.2, 44, 'hazard', { cast: false, faces: FACE.PZ | FACE.NZ | FACE.NX });
  const columns: [number, number, number][] = [
    [12.5, 1.25, 21],
    [18, 1.5, 27],
    [23.5, 1.25, 18.5],
  ];
  for (const [x, r, top] of columns) {
    b.cylinder(x, 42, r, 2.2, top, 'tank', { top: true });
    for (let y = 6; y < top - 1; y += 4.5) {
      // Service platforms: ring decks around the column (solid for flyers and shots).
      b.box(x - r - 0.7, y, 42 - r - 0.7, x + r + 0.7, y + 0.18, 42 + r + 0.7, 'grate', { flags: COL.ENEMY | COL.PROJECTILE, cast: false, faces: FACE.ALL, ao: false });
    }
    b.tube(x, top, 42, 1.6, r * 0.5, 'y', 'steel', { r1: r * 0.3, cast: true });
    b.collide(x - r * 0.5, top, 42 - r * 0.5, x + r * 0.5, top + 1.6, 42 + r * 0.5, COL.ENEMY | COL.PROJECTILE, 'metal', 'round', false);
    b.light(x - 0.16, top + 1.6, 42 - 0.16, x + 0.16, top + 1.9, 42 + 0.16, PALETTE.beaconRed, { intensity: 6, mode: 'blink', phase: (x % 5) / 5 });
    // A cool flood light on the plinth face under each column.
    b.light(x - 0.5, 1.5, 39.97, x + 0.5, 1.62, 40, LAMP_COOL, { intensity: 2.4 });
  }
  // Flare stack beyond the south parapet: tall set dressing outside the walls.
  b.mast(17.5, -1, MAP.maxZ + 5, 47, 0.9, 0x4a5058, 0);
  b.dressBox(15.5, -3, MAP.maxZ + 1.5, 19.5, -1, MAP.maxZ + 7, 'hullDark');
  b.dress({ minX: 16.5, minY: -3, minZ: MAP.maxZ + 4, maxX: 18.5, maxY: 47, maxZ: MAP.maxZ + 6 });
  b.light(17.5 - 0.5, 46, MAP.maxZ + 4.5, 17.5 + 0.5, 46.8, MAP.maxZ + 5.5, LAMP_WARM, { intensity: 6, mode: 'pulse', phase: 0.2, chunk: CHUNK_OUTER });

  // --- overhead pipe racks ---
  pipeRack(b, 'x', -23, 27, 7.5, [-22.75, -11.5, 12.5, 26.75]);
  pipeRack(b, 'z', -44, 6.5, 8.5, [-43.75, -33.5, -16.5, -8.5]);
  pipeRack(b, 'z', 8.5, 44, -5.5, [12.5, 28.5, 34.5, 43.5]);

  // --- plaza cover ---
  skid(b, -12, -9, -9, -7.5);
  skid(b, -16.5, 2, -15, 5);
  skid(b, -1.5, -33, 0, -30);
  skid(b, 19, -5, 20.5, -2);
  skid(b, 9.5, 12, 12.5, 13.5);
  skid(b, 11, 26, 12.5, 29);
  skid(b, -23, 20, -20, 21.5);
  skid(b, 14, -24.5, 17, -23);
  // Crates: [x, z, second crate dx, stacked]
  const crates: [number, number, number, boolean][] = [
    [-0.625, 10.5, 0, false],
    [5.625, -7, 0, false],
    [14, 34, 1.25, true],
    [-0.625, 33, 0, true],
    [5.625, -31, 0, false],
    [-9.625, 43.375, 0, false],
    [26.375, -43.375, 0, false],
  ];
  crates.forEach(([x, z, dx, stacked], i) => {
    const colors = [CRATE.grey, CRATE.dark, CRATE.bone, CRATE.olive];
    b.crate(x, z, colors[i % 4] as number);
    if (dx !== 0) b.crate(x + dx, z, colors[(i + 1) % 4] as number);
    if (stacked) b.crate(x, z, colors[(i + 2) % 4] as number, b.levelAt(x, z) + 1.25);
  });

  // --- hazards: steam vents ---
  steamVent(b, -1, -13, 0);
  steamVent(b, 11, 19, 2.1);
  steamVent(b, -10, 21, 4.2);
  steamVent(b, 13, -20, 3.1);

  // --- jump pads: across the channel, and from the east plaza up to the 3 m terrace ---
  b.jumpPad(-3.5, -2.5, 10, -2.5, 2.3);
  b.jumpPad(25, -11.5, 25, -37.5, 3.4);

  // --- supply pads, signs, lights ---
  dropPadMark(b, -12, -1, 'dropA', READ.east);
  dropPadMark(b, 16, 30, 'dropB', READ.east);
  b.sign('arrow', 22, 0.014, 0, 3, 1.6, 'up', READ.east, 'white');
  b.sign('arrow', 22, 0.014, 30, 3, 1.6, 'up', READ.east, 'white');
  b.sign('refinery', -11, 0.014, 0 + 4.2, 6.4, 1.1, 'up', READ.east, 'white');
  lightMast(b, -22.65, -11.5, 10, 1, 0);
  lightMast(b, 26.65, -7, 10, -1, 0);
  lightMast(b, -0.5, -43.5, 9, -1, 0);
  lightMast(b, -0.5, 43.5, 9, -1, 0);

  // --- spawn points ---
  for (const [x, z] of [
    [-20.5, -30],
    [-6, -39.5],
    [-5.5, -17.5],
    [-20, -11],
    [-19.5, 6.5],
    [-2.5, 30],
    [-13, 24],
    [-19, 40],
    [10.5, -30],
    [24, -21],
    [23.5, -40.5],
    [7.5, 23],
    [22, 35],
    [24, 8.5],
    [11.5, -14.5],
    [16, -3],
  ] as const) {
    b.spawn('ground', x, z);
  }
  for (const [x, z, y] of [
    [-12, -29.5, 7],
    [-12, 0, 7.5],
    [-16, 24, 6],
    [14, 1, 7.5],
    [16, 31, 7],
    [19, -22, 6.5],
    // Over the bridges, not over the open channel: the arrival ring needs a floor under the hover point.
    [2.5, -23, 7.5],
    [2.5, 23, 7.5],
  ] as const) {
    b.spawn('air', x, z, y);
  }
  for (const [x, z] of [
    [-15, -29.5],
    [20, 30],
    [-14, -3.5],
    [14.5, 0],
  ] as const) {
    b.spawn('heavy', x, z);
  }
}
