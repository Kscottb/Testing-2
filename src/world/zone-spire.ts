/**
 * CORE SPIRE (x 29 .. 75): the boss arena. A stepped circular pit (radius 20 m) sunk into raised wings
 * at 1.5 m, with the broken core cradle in its centre. The Conductor anchors 11 m above the pit centre,
 * so everything inside the boss cylinder stays under 5 m; four colossal conductor towers on the wings,
 * outside that volume and outside the victory camera ring, carry the tall silhouette.
 */
import { PALETTE } from '../core/palette';
import type { LevelBuilder } from './builder';
import { ARENA, CHUNK_OUTER, FACE, TERRACE_LOW } from './defs';
import { LAMP_COOL, RAIL_COLOR } from './perimeter';
import { CRATE, READ, dropPadMark } from './zone-deck';

/** Half-width of the pit per band of |z| (a stepped circle of radius 20). */
export const PIT_BANDS: readonly (readonly [number, number, number])[] = [
  [0, 7, 20],
  [7, 11, 18],
  [11, 14, 16],
  [14, 17, 13],
  [17, 19, 9],
  [19, 20, 5],
];
export const ARC_DPS = 22;
export const TOWERS: readonly (readonly [number, number])[] = [
  [42, -37],
  [64, -37],
  [42, 37],
  [64, 37],
];
export const PYLON_RADIUS = 15;

function coreCradle(b: LevelBuilder): void {
  const { x: cx, z: cz } = ARENA;
  // The broken core: a banded drum on a plinth with a sheared inner column, nowhere above 4.7 m.
  b.cylinder(cx, cz, 3, 0, 0.8, 'hullDark', { mini: 'wall', segments: 24 });
  b.cylinder(cx, cz, 2.5, 0.8, 2.5, 'core', { segments: 24 });
  b.cylinder(cx, cz, 1.9, 2.5, 3.4, 'core', { segments: 16, tint: 0.85 });
  b.wedge(cx - 1.25, cz - 1.2, cx + 0.1, cz + 1.2, 3.4, 3.5, 4.7, 'x-', 'core', { steps: 2 });
  b.wedge(cx + 0.1, cz - 1.15, cx + 1.25, cz + 0.1, 3.4, 3.45, 4.2, 'z+', 'core', { steps: 2, tint: 0.9 });
  b.wedge(cx + 0.2, cz + 0.3, cx + 1.2, cz + 1.2, 3.4, 3.4, 3.9, 'x+', 'core', { steps: 1, tint: 0.8 });
  for (const yb of [0.95, 2.2]) b.tube(cx, yb, cz, 0.16, 2.56, 'y', 'trim', { caps: false, segments: 24 });
  b.tube(cx, 0.62, cz, 0.18, 3.06, 'y', 'hazard', { caps: false, segments: 24 });
  // Dormant veins in the boss colour: thin slits around the drum and a glow in the sheared crown.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2 + 0.13;
    const x = cx + Math.cos(a) * 2.48;
    const z = cz + Math.sin(a) * 2.48;
    b.light(x - 0.045, 1.2, z - 0.045, x + 0.045, 1.95 + (k % 3) * 0.08, z + 0.045, PALETTE.elite, { intensity: 3.2, mode: 'pulse', phase: k / 12 });
  }
  b.light(cx + 0.15, 3.4, cz - 1.1, cx + 1.2, 3.44, cz + 0.05, PALETTE.elite, { intensity: 2.2, mode: 'pulse', phase: 0.4 });
  // Four cradle claws on the diagonals: talons that rise toward the core.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const span = (lo: number, hi: number, s: number): [number, number] => [Math.min(s * lo, s * hi), Math.max(s * lo, s * hi)];
      const toCore = sx > 0 ? 'x-' : 'x+';
      const [ax0, ax1] = span(3.6, 5.6, sx);
      const [az0, az1] = span(3.6, 5.6, sz);
      const tall = sx * sz > 0 ? 2.5 : 2.1;
      b.box(cx + ax0, 0, cz + az0, cx + ax1, tall, cz + az1, 'core', { mini: 'cover' });
      b.wedge(cx + ax0, cz + az0, cx + ax1, cz + az1, tall, tall, tall + 1.3, toCore, 'core', { steps: 2, top: 'hullDark' });
      const [bx0, bx1] = span(5.6, 7.6, sx);
      const [bz0, bz1] = span(5.6, 7.6, sz);
      b.box(cx + bx0, 0, cz + bz0, cx + bx1, 0.9, cz + bz1, 'core', { mini: 'cover' });
      b.wedge(cx + bx0, cz + bz0, cx + bx1, cz + bz1, 0.9, 0.9, tall - 0.5, toCore, 'core', { steps: 2, top: 'hullDark' });
      b.visual(cx + bx0 - 0.03, 0.3, cz + bz0 - 0.03, cx + bx1 + 0.03, 0.6, cz + bz1 + 0.03, 'hazard', { cast: false, faces: FACE.SIDES });
      // A vein up the outer flank of each talon.
      const lz = cz + sz * 7.6;
      const lx = cx + sx * 6.6;
      b.light(lx - 0.04, 0.75, Math.min(lz, lz + sz * 0.03), lx + 0.04, 1.25, Math.max(lz, lz + sz * 0.03), PALETTE.elite, { intensity: 2.6, mode: 'pulse', phase: (sx + 2 * sz + 3) / 6 });
    }
  }
  // Conduit trenches (grating) run out from the core along the four axes.
  b.floorMaterial(cx - 12, cz - 1, cx - 4, cz + 1, 'grate');
  b.floorMaterial(cx + 4, cz - 1, cx + 12, cz + 1, 'grate');
  b.floorMaterial(cx - 1, cz - 12, cx + 1, cz - 4, 'grate');
  b.floorMaterial(cx - 1, cz + 4, cx + 1, cz + 12, 'grate');
  b.data.sparks.push({ x: cx - 0.6, y: 4.6, z: cz, dx: -0.3, dy: 1, dz: 0.2 });
}

function pylons(b: LevelBuilder): void {
  const { x: cx, z: cz } = ARENA;
  for (let k = 0; k < 8; k++) {
    const a = ((k + 0.5) / 8) * Math.PI * 2;
    const x = Math.round((cx + Math.cos(a) * PYLON_RADIUS) * 2) / 2;
    const z = Math.round((cz + Math.sin(a) * PYLON_RADIUS) * 2) / 2;
    const broken = k === 2 || k === 5;
    const h = broken ? 3.4 : 6.6;
    b.box(x - 1.3, 0, z - 1.3, x + 1.3, 0.5, z + 1.3, 'hullDark', { cast: false });
    b.box(x - 1.1, 0.5, z - 1.1, x + 1.1, h, z + 1.1, 'hullDark', { mini: 'cover' });
    b.visual(x - 1.13, 2.2, z - 1.13, x + 1.13, 2.5, z + 1.13, 'trim', { cast: false, faces: FACE.SIDES });
    if (!broken) b.visual(x - 1.14, h - 1.1, z - 1.14, x + 1.14, h - 0.2, z + 1.14, 'hull', { cast: false, faces: FACE.SIDES });
    if (broken) {
      b.wedge(x - 1.1, z - 1.1, x + 1.1, z + 1.1, h, h, h + 1.3, k === 2 ? 'x+' : 'z-', 'hullDark', { top: 'dark', steps: 2 });
      b.data.sparks.push({ x, y: h + 1.2, z, dx: 0, dy: 1, dz: 0 });
    } else {
      b.box(x - 0.8, h, z - 0.8, x + 0.8, h + 0.5, z + 0.8, 'hullDark', { cast: false });
      b.light(x - 0.22, h + 0.5, z - 0.22, x + 0.22, h + 0.8, z + 0.22, PALETTE.beaconRed, { intensity: 5, mode: 'blink', phase: k / 8 });
    }
    // Slim cool marker strips on the faces toward and away from the core, so cover reads in the dark.
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const top = Math.min(h - 0.5, 3.6);
    if (Math.abs(dx) > Math.abs(dz)) {
      for (const s of [-1, 1]) b.light(x + s * 1.1 - (s < 0 ? 0.03 : 0), 1.1, z - 0.05, x + s * 1.1 + (s > 0 ? 0.03 : 0), top, z + 0.05, LAMP_COOL, { intensity: 1.3 });
    } else {
      for (const s of [-1, 1]) b.light(x - 0.05, 1.1, z + s * 1.1 - (s < 0 ? 0.03 : 0), x + 0.05, top, z + s * 1.1 + (s > 0 ? 0.03 : 0), LAMP_COOL, { intensity: 1.3 });
    }
    b.sign('voltage', x - Math.sign(dx || 1) * 1.11, 1.5, z, 1.1, 1.1, dx > 0 ? 'x-' : 'x+', 0, 'yellow');
  }
}

/** Conductor tower: a solid base to 16 m and a forked crown far above the fight. */
function tower(b: LevelBuilder, x: number, z: number, index: number): void {
  const base = b.levelAt(x, z);
  const toCore = z < 0 ? 1 : -1;
  b.box(x - 3, base, z - 3, x + 3, base + 1.2, z + 3, 'hullDark', { mini: 'wall' });
  b.box(x - 2.5, base + 1.2, z - 2.5, x + 2.5, 16, z + 2.5, 'hull', { mini: 'wall', top: 'hullDark' });
  b.visual(x - 2.54, 7, z - 2.54, x + 2.54, 7.5, z + 2.54, 'trim', { cast: false, faces: FACE.SIDES });
  b.visual(x - 2.56, 12.4, z - 2.56, x + 2.56, 13.6, z + 2.56, 'hullDark', { cast: false, faces: FACE.SIDES });
  for (const sx of [-1, 1]) {
    b.light(x + sx * 2.5 - (sx < 0 ? 0.03 : 0), 3, z - 0.08, x + sx * 2.5 + (sx > 0 ? 0.03 : 0), 11.6, z + 0.08, LAMP_COOL, { intensity: 1.5 });
  }
  b.light(x - 0.08, 3, z + toCore * 2.5 - (toCore < 0 ? 0.03 : 0), x + 0.08, 11.6, z + toCore * 2.5 + (toCore > 0 ? 0.03 : 0), LAMP_COOL, { intensity: 1.5 });
  b.sign('voltage', x, base + 3.4, z + toCore * 2.52, 1.6, 1.6, toCore > 0 ? 'z+' : 'z-', 0, 'yellow');
  // Above 16 m: pure silhouette. A tapering shaft and two prongs that lean toward the vortex.
  const top = 44 + (index % 2) * 6;
  b.dressBox(x - 2.1, 16, z - 2.1, x + 2.1, 27, z + 2.1, 'hull', { chunk: 2 });
  b.dressBox(x - 2.3, 26.4, z - 2.3, x + 2.3, 27.6, z + 2.3, 'trim', { chunk: 2, cast: false });
  for (const s of [-1, 1]) {
    b.dressBox(x + s * 1.9 - 0.7, 27.6, z - 1.2, x + s * 1.9 + 0.7, top, z + 1.2, 'hullDark', { chunk: 2 });
    b.light(x + s * 1.9 - 0.25, top, z - 0.25, x + s * 1.9 + 0.25, top + 0.5, z + 0.25, PALETTE.beaconRed, { intensity: 7, mode: 'blink', phase: index * 0.25 + (s > 0 ? 0.5 : 0), chunk: 2 });
    // Inner prong faces: a cold running light that climbs toward the sky.
    for (let y = 29; y < top - 2; y += 3.2) {
      const lx = x + s * 1.2 - (s > 0 ? 0.03 : 0);
      b.light(lx, y, z - 0.5, lx + 0.03, y + 1.6, z + 0.5, LAMP_COOL, { intensity: 3, mode: 'chase', phase: ((y - 29) / 16) % 1, chunk: 2 });
    }
  }
  b.dressBox(x - 1.2, 33, z - 0.5, x + 1.2, 33.8, z + 0.5, 'steel', { chunk: 2, cast: false });
}

function capacitorBank(b: LevelBuilder, x0: number, z0: number, x1: number, z1: number): void {
  const y = b.levelAt((x0 + x1) / 2, (z0 + z1) / 2);
  b.box(x0, y, z0, x1, y + 2.3, z1, 'hullDark', { mini: 'cover', top: 'steel' });
  b.visual(x0 - 0.03, y + 1.7, z0 - 0.03, x1 + 0.03, y + 1.95, z1 + 0.03, 'trim', { cast: false, faces: FACE.SIDES });
  const alongX = x1 - x0 > z1 - z0;
  const n = Math.max(2, Math.round((alongX ? x1 - x0 : z1 - z0) / 1.1));
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    if (alongX) {
      const x = x0 + t * (x1 - x0);
      b.light(x - 0.18, y + 0.5, z0 - 0.03, x + 0.18, y + 1.4, z0, LAMP_COOL, { intensity: 0.9, mode: 'pulse', phase: t });
      b.light(x - 0.18, y + 0.5, z1, x + 0.18, y + 1.4, z1 + 0.03, LAMP_COOL, { intensity: 0.9, mode: 'pulse', phase: t });
    } else {
      const z = z0 + t * (z1 - z0);
      b.light(x0 - 0.03, y + 0.5, z - 0.18, x0, y + 1.4, z + 0.18, LAMP_COOL, { intensity: 0.9, mode: 'pulse', phase: t });
      b.light(x1, y + 0.5, z - 0.18, x1 + 0.03, y + 1.4, z + 0.18, LAMP_COOL, { intensity: 0.9, mode: 'pulse', phase: t });
    }
  }
}

/** Arcing conduit: two emitter posts with an intermittent discharge between them. */
function arcGap(b: LevelBuilder, x: number, z: number, alongX: boolean, offset: number): void {
  const y = b.levelAt(x, z);
  const hx = alongX ? 2 : 0;
  const hz = alongX ? 0 : 2;
  for (const s of [-1, 1]) {
    const px = x + s * (hx + (alongX ? 0.45 : 0));
    const pz = z + s * (hz + (alongX ? 0 : 0.45));
    b.box(px - 0.45, y, pz - 0.45, px + 0.45, y + 2.4, pz + 0.45, 'hullDark', { mini: 'cover', cast: false });
    b.box(px - 0.25, y + 2.4, pz - 0.25, px + 0.25, y + 2.9, pz + 0.25, 'steel', { cast: false });
    b.visual(px - 0.48, y + 1.5, pz - 0.48, px + 0.48, y + 1.75, pz + 0.48, 'hazard', { cast: false, faces: FACE.SIDES });
  }
  const w = 0.9;
  b.paint(x - (alongX ? 2 : w), z - (alongX ? w : 2), x + (alongX ? 2 : w), z + (alongX ? w : 2), y, 'hazard');
  b.hazard({
    aabb: {
      minX: x - (alongX ? 2 : w),
      minY: y - 0.05,
      minZ: z - (alongX ? w : 2),
      maxX: x + (alongX ? 2 : w),
      maxY: y + 3,
      maxZ: z + (alongX ? w : 2),
    },
    kind: 'arc',
    dps: ARC_DPS,
    onSeconds: 1.3,
    offSeconds: 3.9,
    offset,
    fx: { x, y: y + 1.4, z },
  });
}

export function buildSpire(b: LevelBuilder): void {
  const { x: cx, z: cz } = ARENA;
  const L = TERRACE_LOW;

  // --- wings at 1.5 m, the pit carved out of them ---
  b.floor(31, -44, 74, 44, L, 'plate');
  for (const [za, zb, hw] of PIT_BANDS) {
    b.floor(cx - hw, cz - zb, cx + hw, cz - za, 0, 'spire');
    b.floor(cx - hw, cz + za, cx + hw, cz + zb, 0, 'spire');
  }
  // West: the main gate apron. East: the pit runs out to the parapet.
  b.floor(31, -7, 33, 7, 0, 'spire');
  b.floor(73, -7, 74, 7, 0, 'spire');
  // South-west: a sunken service lane from the side gate along the wall into the pit.
  b.floor(31, 7, 37, 14, 0, 'spire');
  b.floor(31, 14, 35, 25, 0, 'spire');
  b.floor(31, 25, 38, 34, 0, 'spire');
  // Ramps: north and south into the wings, two along the east parapet, one in the north-west and one
  // from the side-gate apron.
  b.ramp(50, -25, 56, -20, 0, L, 'z-');
  b.ramp(50, 20, 56, 25, 0, L, 'z+');
  b.ramp(70, -12, 74, -7, 0, L, 'z-');
  b.ramp(70, 7, 74, 12, 0, L, 'z+');
  b.ramp(31, -12, 35, -7, 0, L, 'z-');
  b.ramp(38, 25, 43, 31, 0, L, 'x+');
  for (const [x0, z0, x1, z1] of [
    [50, -19.85, 56, -19.7],
    [50, 19.7, 56, 19.85],
    [70, -6.85, 74, -6.7],
    [70, 6.7, 74, 6.85],
    [31, -6.85, 35, -6.7],
    [37.7, 25, 37.85, 31],
  ] as const) {
    b.light(x0, 0, z0, x1, 0.04, z1, PALETTE.guideCyan, { intensity: 2.6, mode: 'pulse' });
  }

  coreCradle(b);
  pylons(b);
  TOWERS.forEach(([x, z], i) => tower(b, x, z, i));

  // --- arena floor markings ---
  b.ring(cx, 0.012, cz, 11.75, 12.25, 'yellow');
  b.ring(cx, 0.012, cz, 8.3, 8.45, 'white');
  b.ring(cx, 0.012, cz, 18.2, 18.4, 'white', -0.32, 0.32);
  b.ring(cx, 0.012, cz, 18.2, 18.4, 'white', Math.PI - 0.32, Math.PI + 0.32);
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    if (k % 3 === 0) continue;
    b.ring(cx, 0.012, cz, 12.6, 13.6, 'white', a - 0.012, a + 0.012);
  }
  b.sign('core', cx, 0.014, cz - 14.3, 5.2, 1.3, 'up', READ.south, 'yellow');
  b.sign('core', cx, 0.014, cz + 14.3, 5.2, 1.3, 'up', READ.north, 'yellow');
  b.sign('spire', 34.3, 0.014, -4.6, 5.4, 0.95, 'up', READ.east, 'white');
  // Cyan guide lights around the pit rim (on the wing edge) so the drop reads at night.
  for (let k = 0; k < 40; k++) {
    const a = (k / 40) * Math.PI * 2;
    const x = cx + Math.cos(a) * 21.2;
    const z = cz + Math.sin(a) * 21.2;
    if (x < 31.5 || x > 73.5 || b.levelAt(x, z) !== L) continue;
    b.light(x - 0.15, L, z - 0.15, x + 0.15, L + 0.06, z + 0.15, PALETTE.guideCyan, { intensity: 2.8, mode: 'chase', phase: k / 40 });
  }

  // --- wing furniture: capacitor banks, crates, cable trunks, arc gaps ---
  capacitorBank(b, 49, -44, 55, -42);
  capacitorBank(b, 59, -31, 61, -27);
  capacitorBank(b, 31, -29, 33, -22);
  capacitorBank(b, 72, -22, 74, -17);
  capacitorBank(b, 50, 42, 56, 44);
  capacitorBank(b, 45, 27, 47, 31);
  capacitorBank(b, 72, 17, 74, 22);
  const crates: [number, number, boolean][] = [
    [31.625, -43.375, true],
    [73.375, -43.375, false],
    [73.375, 43.375, true],
    [56.5, -37.5, true],
    [63.5, -22, false],
    [69.5, 31, true],
  ];
  crates.forEach(([x, z, stacked], i) => {
    const colors = [CRATE.dark, CRATE.grey, CRATE.bone];
    b.crate(x, z, colors[i % 3] as number);
    if (stacked) b.crate(x, z, colors[(i + 1) % 3] as number, b.levelAt(x, z) + 1.25);
  });
  // Cable trunks between the tower bases: low ducts you step over (steppable for everyone).
  b.box(45, L, -37.4, 61, L + 0.3, -36.6, 'hullDark', { cast: false, top: 'steel' });
  b.box(45, L, 40.2, 61, L + 0.3, 41, 'hullDark', { cast: false, top: 'steel' });
  arcGap(b, 53, -31, true, 0);
  arcGap(b, 53, 31, true, 2.6);
  // Low barriers on the pit floor on the four axes: cover against bolts and the sweep.
  for (const [x0, z0, x1, z1] of [
    [42, -1.5, 43, 1.5],
    [63, -1.5, 64, 1.5],
    [51.5, -11.5, 54.5, -10.5],
    [51.5, 10.5, 54.5, 11.5],
  ] as const) {
    b.box(x0, 0, z0, x1, 1.25, z1, 'hull', { mini: 'cover', top: 'trim' });
  }
  // Railings on the wing edge beside the ramps keep the pit rim honest where the drop is hidden.
  b.railing(48, -20.12, 50, -20.12, L, RAIL_COLOR);
  b.railing(56, -20.12, 58, -20.12, L, RAIL_COLOR);
  b.railing(48, 20.12, 50, 20.12, L, RAIL_COLOR);
  b.railing(56, 20.12, 58, 20.12, L, RAIL_COLOR);

  // --- jump pads: out of the pit onto both wings ---
  b.jumpPad(41.5, -11.5, 41.5, -25.5, 2.6);
  b.jumpPad(64.5, 11.5, 64.5, 25.5, 2.6);

  dropPadMark(b, 38, 0, 'dropA', READ.east);
  dropPadMark(b, 53, 37, 'dropB', READ.north);

  // --- spawn points ---
  for (const [x, z] of [
    [70, 0],
    [53, 17],
    [53, -17],
    [35.5, 4],
    [64.5, -11.5],
    [41.5, 11.5],
    [47, -31.5],
    [57, -40.5],
    [71, -27],
    [37, -26.5],
    [48.5, 36],
    [70, 37],
    [71, 27],
    [34.5, 30],
  ] as const) {
    b.spawn('ground', x, z);
  }
  for (const [x, z, y] of [
    [70, 0, 7],
    [53, -17.5, 7],
    [53, 17.5, 7.5],
    [35, 0, 7],
    [53, -36, 6.5],
    [53, 38, 6.5],
    [69.5, -30, 6],
    [34, 20, 7],
  ] as const) {
    b.spawn('air', x, z, y);
  }
  for (const [x, z] of [
    [68.5, 0],
    [53, 16.5],
    [46.5, -29.5],
    [53, -15.5],
  ] as const) {
    b.spawn('heavy', x, z);
  }

  // The east edge: a beacon gantry beyond the parapet (set dressing, clear of the victory orbit).
  for (const z of [-38, 38]) {
    b.dressBox(76.5, -3, z - 1.5, 80.5, -1.2, z + 1.5, 'hullDark', { chunk: CHUNK_OUTER });
    b.mast(79, -1.2, z, 30, 0.6, 0x4a5058, 0);
    b.dress({ minX: 78, minY: -3, minZ: z - 1, maxX: 80, maxY: 29.5, maxZ: z + 1 });
    b.light(78.75, 28.8, z - 0.25, 79.25, 29.3, z + 0.25, PALETTE.beaconRed, { intensity: 6, mode: 'blink', phase: z > 0 ? 0.5 : 0, chunk: CHUNK_OUTER });
  }
}
