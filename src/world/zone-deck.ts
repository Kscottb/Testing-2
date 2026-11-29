/**
 * LANDING DECK (x -75 .. -25): the open western zone. Parked dropship and player start at the west end,
 * the painted pad 07, the control tower with its 3 m terrace in the south-west, and a container yard
 * with lanes toward the two gates in the east.
 */
import { COL } from '../core/constants';
import { PALETTE } from '../core/palette';
import type { LevelBuilder } from './builder';
import { FACE, TERRACE_HIGH } from './defs';
import { LAMP_COOL, LAMP_WARM, RAIL_COLOR } from './perimeter';

/** Player start: west end of the deck, beside the dropship, looking east at pad 07 and the main gate. */
export const PLAYER_START = { x: -66, y: 0, z: 0, yaw: -Math.PI / 2 } as const;
export const PAD_CENTER = { x: -50, z: 0 } as const;

/** Underside of the dropship's wings: taller than every ground unit that may walk beneath them. */
export const WING_BOTTOM = 3.3;

/** Container liveries: weathered industrial paint, never an accent colour. */
export const CARGO = {
  teal: 0x2f5a63,
  slate: 0x4b545d,
  bone: 0xb4afa2,
  oxide: 0x7b3f2c,
  olive: 0x5d6353,
  navy: 0x2c3b52,
} as const;
export const CRATE = { grey: 0x6d737a, bone: 0x8e897b, dark: 0x3c4249, olive: 0x596050 } as const;

/** Floor signs read correctly for a viewer LOOKING in this direction. */
export const READ = { north: 0, west: 1, south: 2, east: 3 } as const;

/** A work-light mast: slim pole, a short arm and a warm lamp head (collidable all the way up). */
export function lightMast(b: LevelBuilder, x: number, z: number, height: number, armX: number, armZ: number): void {
  const base = b.levelAt(x, z);
  b.box(x - 0.35, base, z - 0.35, x + 0.35, base + 0.5, z + 0.35, 'hullDark', { cast: false });
  b.mast(x, base + 0.5, z, height - 0.5, 0.24, 0x4a5058);
  const top = base + height;
  const ax = x + armX * 1.4;
  const az = z + armZ * 1.4;
  // Arm and lamp head: thin, but still stops flyers and shots.
  b.box(Math.min(x, ax) - 0.08, top - 0.16, Math.min(z, az) - 0.08, Math.max(x, ax) + 0.08, top, Math.max(z, az) + 0.08, 'hullDark', {
    flags: COL.ENEMY | COL.PROJECTILE,
    cast: false,
    decals: false,
  });
  b.box(ax - 0.45, top - 0.42, az - 0.3, ax + 0.45, top - 0.16, az + 0.3, 'hullDark', { flags: COL.ENEMY | COL.PROJECTILE, cast: false, decals: false });
  b.light(ax - 0.38, top - 0.47, az - 0.24, ax + 0.38, top - 0.42, az + 0.24, LAMP_WARM, { intensity: 5 });
  b.light(x - 0.13, top + 0.02, z - 0.13, x + 0.13, top + 0.2, z + 0.13, PALETTE.beaconRed, { intensity: 4, mode: 'blink', phase: ((x * 7 + z * 3) % 10) / 10 });
}

/** Painted supply-drop pad: a framed square with corner lights and its letter. */
export function dropPadMark(b: LevelBuilder, x: number, z: number, sign: 'dropA' | 'dropB' | 'dropC', read: number): void {
  const y = b.levelAt(x, z);
  b.dropPad(x, z);
  const s = 2.2;
  b.paint(x - s, z - s, x + s, z - s + 0.18, y, 'hull');
  b.paint(x - s, z + s - 0.18, x + s, z + s, y, 'hull');
  b.paint(x - s, z - s, x - s + 0.18, z + s, y, 'hull');
  b.paint(x + s - 0.18, z - s, x + s, z + s, y, 'hull');
  b.sign(sign, x, y + 0.014, z, 2.6, 2.6, 'up', read, 'cyan');
  for (const [sx, sz] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const) {
    const cx = x + sx * (s + 0.25);
    const cz = z + sz * (s + 0.25);
    b.light(cx - 0.14, y, cz - 0.14, cx + 0.14, y + 0.06, cz + 0.14, PALETTE.guideCyan, { intensity: 3.2, mode: 'pulse', phase: (sx + sz + 2) / 8 });
  }
}

function dropship(b: LevelBuilder): void {
  const zc = -16;
  // --- fuselage: closed in collision down to the deck so nothing hides under the belly. The belly box
  // stands proud of the recessed gear (no decals there); the hull and roof boxes are the visible skin. ---
  b.collide(-70, 0, zc - 2.5, -58, 0.75, zc + 2.5, COL.SOLID, 'plating', 'dropship', false);
  b.collide(-70, 0.75, zc - 2.5, -58, 1.75, zc + 2.5, COL.SOLID, 'plating', 'dropship');
  b.collide(-70, 1.75, zc - 2.42, -58, 3.3, zc + 2.42, COL.SOLID, 'plating', 'dropship');
  b.collide(-69.2, 3.3, zc - 1.7, -59, 3.8, zc + 1.7, COL.SOLID, 'plating', 'dropship');
  b.mini(-70, zc - 2.5, -58, zc + 2.5, 'cover', 3.8);
  for (const s of [-1, 1]) b.visual(-68.6, 0, zc + s * 1.5 - 0.4, -59.4, 0.75, zc + s * 1.5 + 0.4, 'dark', { cast: false });
  b.visual(-67.8, 0.3, zc - 1.1, -60.2, 0.75, zc + 1.1, 'dark', { cast: false, faces: FACE.ALL });
  b.visual(-70, 0.75, zc - 2.5, -58, 1.75, zc + 2.5, 'hullDark', { faces: FACE.ALL, ao: false });
  b.visual(-70, 1.75, zc - 2.42, -58, 3.3, zc + 2.42, 'hull', { faces: FACE.SIDES | FACE.PY, ao: false });
  b.visual(-69.2, 3.3, zc - 1.7, -59, 3.8, zc + 1.7, 'hullDark', { faces: FACE.SIDES | FACE.PY, ao: false });
  b.visual(-70.03, 1.75, zc - 2.45, -58, 2.0, zc + 2.45, 'trim', { cast: false, faces: FACE.SIDES });
  // Rear cargo door: a dark frame with a strip of cabin light under it.
  b.visual(-70.06, 0.95, zc - 1.5, -70, 3.0, zc + 1.5, 'dark', { cast: false, faces: FACE.NX | FACE.PZ | FACE.NZ | FACE.PY });
  b.light(-70.09, 0.82, zc - 1.3, -70.06, 0.9, zc + 1.3, LAMP_WARM, { intensity: 2.4 });
  // Nose: canopy glass sloping down to the east over a dark chin.
  b.collide(-58, 0, zc - 1.7, -56, 3.3, zc + 1.7, COL.SOLID, 'plating', 'dropship', false);
  b.collide(-56, 0, zc - 1.7, -54, 2.3, zc + 1.7, COL.SOLID, 'plating', 'dropship', false);
  b.visual(-58, 0.75, zc - 1.7, -54, 1.55, zc + 1.7, 'hullDark', { faces: FACE.ALL, ao: false });
  b.wedge(-58, zc - 1.7, -54, zc + 1.7, 1.55, 1.6, 3.5, 'x-', 'hull', { top: 'glass', collide: false });
  b.visual(-57.6, 0, zc - 0.5, -55, 0.75, zc + 0.5, 'dark', { cast: false });
  b.mini(-58, zc - 1.7, -54, zc + 1.7, 'cover', 3);
  b.light(-54.02, 0.95, zc - 1.1, -53.98, 1.1, zc - 0.5, LAMP_WARM, { intensity: 4 });
  b.light(-54.02, 0.95, zc + 0.5, -53.98, 1.1, zc + 1.1, LAMP_WARM, { intensity: 4 });
  // --- high wings carried by engine nacelles that stand on their own gear. The lane between fuselage
  // and nacelle stays walkable, and the wing clears it by 3.3 m: nothing over a walkable floor hangs
  // lower than the tallest ground unit (the nav grid only knows a 1.6 m agent). ---
  for (const s of [-1, 1]) {
    const zr = zc + s * 1.7;
    const zt = zc + s * 7;
    const ze = zc + s * 9.1;
    b.box(-67, WING_BOTTOM, Math.min(zr, ze), -61, WING_BOTTOM + 0.45, Math.max(zr, ze), 'hull', { mini: 'cover', faces: FACE.ALL, ao: false, top: 'hullDark' });
    b.visual(-67.02, WING_BOTTOM - 0.01, Math.min(ze, ze - s * 0.5), -60.98, WING_BOTTOM + 0.47, Math.max(ze, ze - s * 0.5), 'trim', { cast: false, faces: FACE.ALL });
    const zp0 = Math.min(zt, zt + s * 2.6);
    const zp1 = Math.max(zt, zt + s * 2.6);
    // Collision: the body is the visible skin; the gear bay under it and the nozzle cone behind it are
    // closed by boxes that are not (no decals on those).
    b.collide(-68.4, 0.9, zp0, -60, 3.2, zp1, COL.SOLID, 'plating', 'dropship');
    b.collide(-68.4, 0, zp0, -60, 0.9, zp1, COL.SOLID, 'plating', 'dropship', false);
    b.collide(-69.2, 0, zp0, -68.4, 3.2, zp1, COL.SOLID, 'plating', 'dropship', false);
    b.mini(-69.2, zp0, -60, zp1, 'cover', 3.2);
    // Nacelle body on two legs, an orange intake lip, a dark throat and a nozzle at the back.
    b.visual(-68.4, 0.9, zp0, -60.3, 3.2, zp1, 'hullDark', { faces: FACE.ALL, ao: false });
    b.visual(-68.0, 3.2, zp0 + 0.5, -62, 3.45, zp1 - 0.5, 'hull', { cast: false, faces: FACE.SIDES | FACE.PY });
    for (const x of [-67.2, -62.4]) b.visual(x, 0, zp0 + 0.5, x + 1.2, 0.9, zp1 - 0.5, 'dark', { cast: false });
    b.visual(-60.3, 0.9, zp0, -60, 3.2, zp1, 'trim', { cast: false, faces: FACE.ALL });
    b.visual(-60.02, 1.2, zp0 + 0.3, -59.98, 2.9, zp1 - 0.3, 'dark', { cast: false, faces: FACE.PX });
    b.light(-59.97, 1.98, zp0 + 0.8, -59.95, 2.12, zp1 - 0.8, LAMP_WARM, { intensity: 0.8, mode: 'pulse', phase: s * 0.25 + 0.25 });
    b.tube(-69.2, 2.05, (zp0 + zp1) / 2, 0.8, 0.75, 'x', 'dark', { r1: 1.05, segments: 14, cast: false });
    b.light(-69.26, 1.75, (zp0 + zp1) / 2 - 0.3, -69.2, 2.35, (zp0 + zp1) / 2 + 0.3, LAMP_WARM, { intensity: 1.2, mode: 'pulse', phase: s * 0.25 });
    // A cyan running light on the wing over each nacelle: this ship is ours.
    b.light(-64.6, WING_BOTTOM + 0.45, (zp0 + zp1) / 2 - 0.1, -63.8, WING_BOTTOM + 0.5, (zp0 + zp1) / 2 + 0.1, PALETTE.player, { intensity: 3, mode: 'pulse', phase: 0.5 });
  }
  // --- tail: a swept fin with a stabiliser across its top ---
  b.wedge(-70, zc - 0.3, -65.8, zc + 0.3, 3.8, 3.8, 6.5, 'x-', 'hull', { steps: 3 });
  b.box(-70.6, 6.2, zc - 3.4, -68.4, 6.5, zc + 3.4, 'hullDark', { faces: FACE.ALL, ao: false });
  b.light(-70.64, 6.25, zc - 0.25, -70.6, 6.45, zc + 0.25, PALETTE.player, { intensity: 3 });
  // Open side hatch toward the player start: warm cabin light in a dark frame.
  b.visual(-65.9, 0.75, zc + 2.5, -63.1, 3.1, zc + 2.56, 'dark', { cast: false, faces: FACE.ALL });
  b.light(-65.6, 0.95, zc + 2.56, -63.4, 2.9, zc + 2.59, LAMP_WARM, { intensity: 0.75 });
  b.sign('meridian', -60.7, 2.65, zc + 2.44, 3.4, 0.62, 'z+', 0, 'dark');
  b.sign('cross', -67.8, 2.65, zc + 2.44, 0.95, 0.95, 'z+', 0, 'orange');
  b.sign('meridian', -62.3, 2.65, zc - 2.44, 3.4, 0.62, 'z-', 0, 'dark');
  b.sign('noStep', -64, WING_BOTTOM + 0.47, zc + 4.6, 1.5, 0.6, 'up', READ.north, 'red');
}

function controlTower(b: LevelBuilder): void {
  const T = TERRACE_HIGH;
  b.floor(-66, 30, -52, 44, T, 'grate');
  b.floor(-52, 37, -48, 44, T, 'grate');
  b.ramp(-52, 28, -48, 37, 0, T, 'z+');
  // Tower shaft, cab collar, glazed cab and roof.
  b.box(-66, T, 38, -57, 12, 44, 'hull', { mini: 'wall' });
  b.visual(-66.04, T + 4.2, 37.96, -57 + 0.04, T + 4.6, 44, 'trim', { cast: false, faces: FACE.SIDES });
  b.box(-67, 12, 37, -56, 12.5, 44, 'hullDark');
  b.box(-67, 12.5, 37, -56, 14.7, 44, 'glass', { surface: 'glass', decals: false });
  b.box(-67.5, 14.7, 36.5, -55.5, 15.2, 44, 'hull', { top: 'hullDark' });
  // Lit window band of the cab (flush on the glass) and a door at terrace level.
  b.light(-67.02, 13.0, 37.6, -67, 14.2, 43.4, LAMP_WARM, { intensity: 1.1 });
  b.light(-66.4, 13.0, 36.98, -56.6, 14.2, 37, LAMP_WARM, { intensity: 1.1 });
  b.light(-56, 13.0, 37.6, -55.98, 14.2, 43.4, LAMP_WARM, { intensity: 1.1 });
  b.visual(-62.4, T, 37.9, -60.6, T + 2.3, 38, 'hullDark', { cast: false });
  b.light(-62.1, T + 2.35, 37.93, -60.9, T + 2.47, 38, PALETTE.guideCyan, { intensity: 3 });
  b.sign('meridian', -61.5, 9.6, 37.98, 5.4, 1, 'z-', 0, 'dark');
  // Roof antenna (collidable up to its tip) with a red beacon, and a dish block.
  b.mast(-63.5, 15.2, 41, 8.6, 0.26, 0x8f959b);
  b.light(-63.7, 23.8, 40.8, -63.3, 24.2, 41.2, PALETTE.beaconRed, { intensity: 6, mode: 'blink', phase: 0.3 });
  b.box(-60.4, 15.2, 39.6, -58.2, 16.4, 42, 'hullDark', { cast: false });
  // Railings along the open terrace edges (shots pass, bodies do not; jump over to drop down).
  b.railing(-66, 30.12, -52, 30.12, T, RAIL_COLOR);
  b.railing(-65.88, 30, -65.88, 38, T, RAIL_COLOR);
  b.railing(-48.12, 37, -48.12, 44, T, RAIL_COLOR);
  // Ramp guidance: cyan strips up the open side.
  for (let i = 0; i < 6; i++) {
    const z = 28.4 + i * 1.5;
    const y = ((z - 28 + 0.4) / 9) * T;
    b.light(-48.2, y + 0.02, z, -48.05, y + 0.07, z + 0.8, PALETTE.guideCyan, { intensity: 2.6, mode: 'chase', phase: i / 6 });
  }
  b.sign('arrowUp', -50, 0.014, 26.4, 2.2, 2.2, 'up', READ.south, 'cyan');
  // Equipment against the shaft: cover for whoever holds the overlook.
  b.box(-56.9, T, 36.5, -53.9, T + 1.25, 38, 'steel', { mini: 'cover', top: 'hullDark' });
}

function yard(b: LevelBuilder): void {
  // North yard: lanes toward the side gate (z -33 .. -27). Every gap is either closed or a lane.
  b.container(-36, -14.5, 0, CARGO.teal);
  b.container(-36, -14.5, 0, CARGO.bone, 2.6);
  b.container(-30, -20, 0, CARGO.oxide);
  b.container(-38, -24.5, 0, CARGO.slate);
  b.container(-45.25, -34, 1, CARGO.olive);
  b.container(-35, -42.75, 0, CARGO.navy);
  b.container(-35, -42.75, 0, CARGO.bone, 2.6);
  // South yard.
  b.container(-36, 14.5, 0, CARGO.slate);
  b.container(-28.25, 21, 1, CARGO.teal);
  b.container(-28.25, 21, 1, CARGO.oxide, 2.6);
  b.container(-39, 28.25, 0, CARGO.olive);
  b.container(-33.25, 37, 1, CARGO.navy);
  b.container(-41, 42.75, 0, CARGO.bone);
  // Crates: hop-on cover around the pad rim and in the lanes. [x, z, second crate dx, dz, stacked]
  const crates: [number, number, number, number, boolean][] = [
    [-44.625, -13, 1.25, 0, true],
    [-44.625, 13, 1.25, 0, false],
    [-56.625, 14, 1.25, 0, true],
    [-50.5, -30, 0, 1.25, false],
    [-33.5, -4.2, 1.25, 0, false],
    [-33.5, 4.2, 1.25, 0, true],
    [-41, 20.5, 0, 1.25, false],
    [-40.5, 34.5, 1.25, 0, true],
    [-27.625, 30, 0, 0, true],
    [-73.375, 12, 0, 1.25, false],
  ];
  crates.forEach(([x, z, dx, dz, stacked], i) => {
    const colors = [CRATE.grey, CRATE.bone, CRATE.dark, CRATE.olive];
    b.crate(x, z, colors[i % 4] as number);
    if (dx !== 0 || dz !== 0) b.crate(x + dx, z + dz, colors[(i + 1) % 4] as number);
    if (stacked) b.crate(x, z, colors[(i + 2) % 4] as number, 1.25);
  });
  // Fuel bowsers: low tank trailers (solid cover you can see over when standing on a crate).
  for (const [x, z, turns] of [
    [-72.9, 22, 1],
    [-58, -34.5, 0],
    [-72.9, -36, 1],
  ] as const) {
    const hx = turns === 0 ? 2.6 : 1.1;
    const hz = turns === 0 ? 1.1 : 2.6;
    b.box(x - hx, 0, z - hz, x + hx, 0.7, z + hz, 'hullDark', { mini: 'cover', cast: false });
    b.collide(x - hx, 0.7, z - hz, x + hx, 2.3, z + hz, COL.SOLID, 'plating', 'bowser', false);
    if (turns === 0) b.tube(x - hx + 0.1, 1.5, z, hx * 2 - 0.2, 0.86, 'x', 'tank', { cast: true, segments: 14 });
    else b.tube(x, 1.5, z - hz + 0.1, hz * 2 - 0.2, 0.86, 'z', 'tank', { cast: true, segments: 14 });
    b.visual(x - hx * 0.25, 0.7, z - hz * 0.25, x + hx * 0.25, 2.42, z + hz * 0.25, 'trim', { cast: false });
  }
}

export function buildDeck(b: LevelBuilder): void {
  dropship(b);
  controlTower(b);
  yard(b);

  // Pad 07: the big painted landing circle, its number and approach chevrons.
  const { x: px, z: pz } = PAD_CENTER;
  b.ring(px, 0.012, pz, 10.3, 11, 'white');
  b.ring(px, 0.012, pz, 8.9, 9.1, 'white');
  b.ring(px, 0.012, pz, 3.6, 4.1, 'yellow');
  b.sign('pad07', px - 6.4, 0.016, pz, 5.4, 3.1, 'up', READ.east, 'white');
  b.sign('pad07', px + 6.4, 0.016, pz, 5.4, 3.1, 'up', READ.west, 'white');
  b.sign('chevrons', px - 13.6, 0.014, pz, 3.2, 3.2, 'up', READ.east, 'yellow');
  b.sign('chevrons', px + 13.4, 0.014, pz, 3.2, 3.2, 'up', READ.east, 'yellow');
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const lx = px + Math.cos(a) * 11.6;
    const lz = pz + Math.sin(a) * 11.6;
    b.light(lx - 0.16, 0, lz - 0.16, lx + 0.16, 0.05, lz + 0.16, PALETTE.guideCyan, { intensity: 3, mode: 'chase', phase: k / 16 });
  }
  dropPadMark(b, px, pz, 'dropA', READ.east);
  dropPadMark(b, -38.5, -32.5, 'dropB', READ.east);

  // Centre line from the start to the main gate, and lane markings to the side gate.
  for (let x = -63; x < -29; x += 4) {
    if (Math.abs(x + 2 - px) < 12.5) continue;
    b.paint(x, -0.1, x + 2.2, 0.1, 0, 'hull');
  }
  b.sign('arrow', -31.5, 0.014, 0, 3, 1.6, 'up', READ.east, 'white');
  b.sign('arrow', -31.5, 0.014, -30, 3, 1.6, 'up', READ.east, 'white');
  b.sign('keepClear', -31.2, 0.014, -6.6, 3.6, 0.9, 'up', READ.east, 'yellow');

  // Work lights.
  lightMast(b, -62.5, 17.5, 11, 0, -1);
  lightMast(b, -39.5, 9.5, 11, -1, 0);
  lightMast(b, -39.5, -9.5, 11, -1, 0);
  lightMast(b, -48.5, -43.65, 10, 0, 1);
  lightMast(b, -73.65, -4.5, 9, 1, 0);
  lightMast(b, -73.65, 35.5, 9, 1, 0);

  // Jump pad: from the pad's south side up onto the tower terrace.
  b.jumpPad(-59.5, 22.5, -59.5, 33.5, 2.4);

  // Deck plating accents: a grated service trench along the north edge.
  b.floorMaterial(-74, -44, -27, -42, 'grate');
  b.floorMaterial(-74, 42, -66, 44, 'grate');

  // Small wall lights on the tower terrace face.
  for (let x = -64; x <= -54; x += 5) b.light(x - 0.3, 2.2, 29.97, x + 0.3, 2.32, 30, LAMP_COOL, { intensity: 2 });

  // --- spawn points ---
  for (const [x, z] of [
    [-68, -40],
    [-52, -39.5],
    [-41, -40],
    [-31, -31],
    [-72, 27],
    [-70, 39.5],
    [-45, 32],
    [-36.5, 21],
    [-31, 9.5],
    [-31, -9.5],
    [-42, -19.5],
    [-56, 20],
    [-72, -28.5],
    [-29.5, 41.5],
  ] as const) {
    b.spawn('ground', x, z);
  }
  for (const [x, z, y] of [
    [-50, -26, 6.5],
    [-50, 22, 7],
    [-35, 0, 7],
    [-64, -33, 7.5],
    [-34, -30, 6.5],
    [-36, 33, 7],
    [-70, 18, 6.5],
  ] as const) {
    b.spawn('air', x, z, y);
  }
  for (const [x, z] of [
    [-50, -37.5],
    [-44.5, 37.5],
    [-33, 0],
    [-70, 31],
  ] as const) {
    b.spawn('heavy', x, z);
  }
}
