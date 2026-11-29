/**
 * Turns the level description into draw calls: static geometry merged per material and chunk (the three
 * zones + the set dressing), instanced props, the emissive light batch, stencil paint and the slag
 * surface. UVs are world-scaled so every surface keeps one texel density; a vertex tint bakes a cheap
 * ambient-occlusion ramp into tall walls.
 */
import * as THREE from 'three';
import { RENDER_ORDER } from '../core/constants';
import { ATLAS, SOLID_REGION, atlasUv } from './atlas';
import { CHUNK_COUNT, FACE } from './defs';
import type { BoxVisual, CylinderVisual, InstanceDesc, InstanceKind, LevelData, LightMode, MatKey, WedgeVisual } from './defs';
import { PAINT, TILE } from './materials';
import type { WorldMaterials } from './materials';

class GeoBuffer {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly uv: number[] = [];
  readonly color: number[] = [];
  readonly index: number[] = [];
  private count = 0;

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, shade: number, g = shade, b = shade): number {
    this.position.push(x, y, z);
    this.normal.push(nx, ny, nz);
    this.uv.push(u, v);
    this.color.push(shade, g, b);
    return this.count++;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, a, c, d);
  }

  tri(a: number, b: number, c: number): void {
    this.index.push(a, b, c);
  }

  get empty(): boolean {
    return this.count === 0;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.index, 1) : new THREE.Uint16BufferAttribute(this.index, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Deterministic 0..1 hash of a position (per-object tone variation). */
function hash3(x: number, y: number, z: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

const AO_HEIGHT = 1.3;
const AO_DARK = 0.6;

/** Emit the selected faces of a box. `side` buffers take the four walls, `top` the top and bottom. */
function emitBox(side: GeoBuffer, top: GeoBuffer, v: BoxVisual, sideTile: number, topTile: number): void {
  const { x0, y0, z0, x1, y1, z1, faces } = v;
  const tone = v.tint * (0.94 + 0.1 * hash3(x0 + x1, y0 + y1, z0 + z1));
  const wall = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number): void => {
    // A wall from (ax, az) to (bx, bz), outward normal (nx, 0, nz); U runs along the wall.
    const ua = (nx !== 0 ? az : ax) / sideTile;
    const ub = (nx !== 0 ? bz : bx) / sideTile;
    const band = (ya: number, yb: number, sa: number, sb: number): void => {
      const a = side.vertex(ax, ya, az, nx, 0, nz, ua, ya / sideTile, sa);
      const b = side.vertex(bx, ya, bz, nx, 0, nz, ub, ya / sideTile, sa);
      const c = side.vertex(bx, yb, bz, nx, 0, nz, ub, yb / sideTile, sb);
      const d = side.vertex(ax, yb, az, nx, 0, nz, ua, yb / sideTile, sb);
      side.quad(a, b, c, d);
    };
    if (v.ao && y1 - y0 > AO_HEIGHT * 1.6) {
      band(y0, y0 + AO_HEIGHT, tone * AO_DARK, tone);
      band(y0 + AO_HEIGHT, y1, tone, tone);
    } else if (v.ao) {
      band(y0, y1, tone * (AO_DARK + 0.12), tone);
    } else {
      band(y0, y1, tone, tone);
    }
  };
  // Winding: counter-clockwise seen from outside.
  if (faces & FACE.PX) wall(x1, z1, x1, z0, 1, 0);
  if (faces & FACE.NX) wall(x0, z0, x0, z1, -1, 0);
  if (faces & FACE.PZ) wall(x0, z1, x1, z1, 0, 1);
  if (faces & FACE.NZ) wall(x1, z0, x0, z0, 0, -1);
  if (faces & FACE.PY) {
    const a = top.vertex(x0, y1, z1, 0, 1, 0, x0 / topTile, -z1 / topTile, tone);
    const b = top.vertex(x1, y1, z1, 0, 1, 0, x1 / topTile, -z1 / topTile, tone);
    const c = top.vertex(x1, y1, z0, 0, 1, 0, x1 / topTile, -z0 / topTile, tone);
    const d = top.vertex(x0, y1, z0, 0, 1, 0, x0 / topTile, -z0 / topTile, tone);
    top.quad(a, b, c, d);
  }
  if (faces & FACE.NY) {
    const s = tone * 0.7;
    const a = top.vertex(x0, y0, z0, 0, -1, 0, x0 / topTile, z0 / topTile, s);
    const b = top.vertex(x1, y0, z0, 0, -1, 0, x1 / topTile, z0 / topTile, s);
    const c = top.vertex(x1, y0, z1, 0, -1, 0, x1 / topTile, z1 / topTile, s);
    const d = top.vertex(x0, y0, z1, 0, -1, 0, x0 / topTile, z1 / topTile, s);
    top.quad(a, b, c, d);
  }
}

/** A box whose top slopes from yLow up to yHigh along `dir`. */
function emitWedge(side: GeoBuffer, top: GeoBuffer, w: WedgeVisual, sideTile: number, topTile: number): void {
  const alongX = w.dir === 'x+' || w.dir === 'x-';
  const positive = w.dir === 'x+' || w.dir === 'z+';
  // Run coordinate `a` goes from the low end to the high end; `c` is the cross axis.
  const aLow = alongX ? (positive ? w.x0 : w.x1) : positive ? w.z0 : w.z1;
  const aHigh = alongX ? (positive ? w.x1 : w.x0) : positive ? w.z1 : w.z0;
  const c0 = alongX ? w.z0 : w.x0;
  const c1 = alongX ? w.z1 : w.x1;
  const P = (a: number, y: number, c: number): [number, number, number] => (alongX ? [a, y, c] : [c, y, a]);
  const tone = w.tint * (0.95 + 0.08 * hash3(w.x0, w.yHigh, w.z0));
  const run = Math.abs(aHigh - aLow);
  const rise = w.yHigh - w.yLow;
  const len = Math.hypot(run, rise);

  const face = (buf: GeoBuffer, pts: [number, number, number][], uv: [number, number][], shades: number[]): void => {
    const [p0, p1, p2] = [pts[0]!, pts[1]!, pts[2]!];
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const ids = pts.map((p, i) => buf.vertex(p[0], p[1], p[2], nx, ny, nz, uv[i]![0], uv[i]![1], shades[i]!));
    if (ids.length === 4) buf.quad(ids[0]!, ids[1]!, ids[2]!, ids[3]!);
    else buf.tri(ids[0]!, ids[1]!, ids[2]!);
  };
  // Which cross side is "left" depends on handedness: order the points so every face is CCW from outside.
  const flip = alongX === positive;
  const order = <T>(list: T[]): T[] => (flip ? list : [...list].reverse());

  // Sloped top.
  face(
    top,
    order([P(aLow, w.yLow, c1), P(aHigh, w.yHigh, c1), P(aHigh, w.yHigh, c0), P(aLow, w.yLow, c0)]),
    order<[number, number]>([
      [c1 / topTile, 0],
      [c1 / topTile, len / topTile],
      [c0 / topTile, len / topTile],
      [c0 / topTile, 0],
    ]),
    [tone, tone, tone, tone],
  );
  // High end.
  const dark = tone * (AO_DARK + 0.1);
  if (w.yHigh > w.y0) {
    face(
      side,
      order([P(aHigh, w.y0, c1), P(aHigh, w.y0, c0), P(aHigh, w.yHigh, c0), P(aHigh, w.yHigh, c1)]),
      order<[number, number]>([
        [c1 / sideTile, w.y0 / sideTile],
        [c0 / sideTile, w.y0 / sideTile],
        [c0 / sideTile, w.yHigh / sideTile],
        [c1 / sideTile, w.yHigh / sideTile],
      ]),
      order([dark, dark, tone, tone]),
    );
  }
  // Low end (only when the slope does not start at the base).
  if (w.yLow > w.y0 + 1e-4) {
    face(
      side,
      order([P(aLow, w.y0, c0), P(aLow, w.y0, c1), P(aLow, w.yLow, c1), P(aLow, w.yLow, c0)]),
      order<[number, number]>([
        [c0 / sideTile, w.y0 / sideTile],
        [c1 / sideTile, w.y0 / sideTile],
        [c1 / sideTile, w.yLow / sideTile],
        [c0 / sideTile, w.yLow / sideTile],
      ]),
      order([dark, dark, tone, tone]),
    );
  }
  // The two flanks.
  for (const c of [c0, c1]) {
    const outward = c === c1;
    const pts: [number, number, number][] = [P(aLow, w.y0, c), P(aHigh, w.y0, c), P(aHigh, w.yHigh, c)];
    const uv: [number, number][] = [
      [aLow / sideTile, w.y0 / sideTile],
      [aHigh / sideTile, w.y0 / sideTile],
      [aHigh / sideTile, w.yHigh / sideTile],
    ];
    const shades = [dark, dark, tone];
    if (w.yLow > w.y0 + 1e-4) {
      pts.push(P(aLow, w.yLow, c));
      uv.push([aLow / sideTile, w.yLow / sideTile]);
      shades.push(tone);
    }
    const ccw = outward === flip;
    face(side, ccw ? pts : [...pts].reverse(), ccw ? uv : [...uv].reverse(), ccw ? shades : [...shades].reverse());
  }
}

function emitCylinder(buf: GeoBuffer, c: CylinderVisual, tile: number): void {
  // Right-handed basis (u, v, w) with w along the axis.
  let ux = 1;
  let uy = 0;
  let uz = 0;
  let vx = 0;
  let vy = 0;
  let vz = -1;
  let wx = 0;
  let wy = 1;
  let wz = 0;
  let bx = c.x;
  let by = c.y0;
  let bz = c.z;
  let length = c.y1 - c.y0;
  if (c.axis === 'x') {
    [ux, uy, uz, vx, vy, vz, wx, wy, wz] = [0, 1, 0, 0, 0, 1, 1, 0, 0];
    length = c.y1;
  } else if (c.axis === 'z') {
    [ux, uy, uz, vx, vy, vz, wx, wy, wz] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    length = c.y1;
  }
  const n = c.segments;
  const tone = c.tint * (0.95 + 0.08 * hash3(c.x, c.y0, c.z));
  const slope = (c.r0 - c.r1) / (length || 1);
  const circumference = Math.PI * (c.r0 + c.r1);
  const repeats = Math.max(1, Math.round(circumference / tile));
  const ring = (t: number, radius: number, shade: number): number[] => {
    const ids: number[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      const rx = ux * cs + vx * sn;
      const ry = uy * cs + vy * sn;
      const rz = uz * cs + vz * sn;
      let nx = rx + wx * slope;
      let ny = ry + wy * slope;
      let nz = rz + wz * slope;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      // Upright shells get the same contact shading as walls: darker toward their foot.
      ids.push(buf.vertex(bx + wx * t + rx * radius, by + wy * t + ry * radius, bz + wz * t + rz * radius, nx, ny, nz, (i / n) * repeats, (c.axis === 'y' ? by + t : t) / tile, shade));
    }
    return ids;
  };
  const tall = c.axis === 'y' && length > AO_HEIGHT * 2 && c.y0 > -3;
  const stops: [number, number, number][] = tall
    ? [
        [0, c.r0, tone * AO_DARK],
        [AO_HEIGHT, c.r0 + (c.r1 - c.r0) * (AO_HEIGHT / length), tone],
        [length, c.r1, tone],
      ]
    : [
        [0, c.r0, tone],
        [length, c.r1, tone],
      ];
  let previous = ring(stops[0]![0], stops[0]![1], stops[0]![2]);
  for (let s = 1; s < stops.length; s++) {
    const next = ring(stops[s]![0], stops[s]![1], stops[s]![2]);
    for (let i = 0; i < n; i++) buf.quad(previous[i]!, previous[i + 1]!, next[i + 1]!, next[i]!);
    previous = next;
  }
  const cap = (t: number, radius: number, sign: number): void => {
    if (radius < 1e-3) return;
    const centre = buf.vertex(bx + wx * t, by + wy * t, bz + wz * t, wx * sign, wy * sign, wz * sign, 0.5, 0.5, tone);
    const ids: number[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      const rx = ux * cs + vx * sn;
      const ry = uy * cs + vy * sn;
      const rz = uz * cs + vz * sn;
      ids.push(buf.vertex(bx + wx * t + rx * radius, by + wy * t + ry * radius, bz + wz * t + rz * radius, wx * sign, wy * sign, wz * sign, 0.5 + (cs * radius) / tile, 0.5 + (sn * radius) / tile, tone));
    }
    for (let i = 0; i < n; i++) {
      if (sign > 0) buf.tri(centre, ids[i]!, ids[i + 1]!);
      else buf.tri(centre, ids[i + 1]!, ids[i]!);
    }
  };
  if (c.capTop) cap(length, c.r1, 1);
  if (c.capBottom) cap(0, c.r0, -1);
}

const LIGHT_MODES: Readonly<Record<LightMode, number>> = { steady: 0, chase: 1, blink: 2, pulse: 3 };

/** Non-indexed-attribute buffer of the emissive batch: position + linear HDR colour + animation. */
class GlowBuffer {
  readonly position: number[] = [];
  readonly color: number[] = [];
  readonly anim: number[] = [];
  readonly index: number[] = [];
  private count = 0;
  private readonly scratch = new THREE.Color();

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, hex: number, intensity: number, mode: LightMode, phase: number): void {
    const c = this.scratch.set(hex);
    const r = c.r * intensity;
    const g = c.g * intensity;
    const b = c.b * intensity;
    const m = LIGHT_MODES[mode];
    const base = this.count;
    for (let i = 0; i < 8; i++) {
      this.position.push(i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0);
      this.color.push(r, g, b);
      this.anim.push(m, phase);
    }
    this.count += 8;
    // Faces of the corner cube, counter-clockwise from outside.
    const quads = [
      [5, 1, 3, 7],
      [0, 4, 6, 2],
      [2, 6, 7, 3],
      [0, 1, 5, 4],
      [4, 5, 7, 6],
      [1, 0, 2, 3],
    ];
    for (const q of quads) this.index.push(base + q[0]!, base + q[1]!, base + q[2]!, base + q[0]!, base + q[2]!, base + q[3]!);
  }

  get empty(): boolean {
    return this.count === 0;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(this.color, 3));
    g.setAttribute('aAnim', new THREE.Float32BufferAttribute(this.anim, 2));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.index, 1) : new THREE.Uint16BufferAttribute(this.index, 1));
    g.computeBoundingSphere();
    return g;
  }
}

export { GlowBuffer };

function instanced(
  kind: InstanceKind,
  list: readonly InstanceDesc[],
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  cast: boolean,
): THREE.InstancedMesh | null {
  if (list.length === 0) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, list.length);
  mesh.name = `world-${kind}`;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const color = new THREE.Color();
  const axisY = new THREE.Vector3(0, 1, 0);
  const lieX = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
  const lieZ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  list.forEach((d, i) => {
    p.set(d.x, d.y, d.z);
    if (kind === 'pipe') {
      // The unit pipe runs along +Y; turns 1 lays it along +X, 2 along +Z.
      if (d.turns === 1) q.copy(lieX);
      else if (d.turns === 2) q.copy(lieZ);
      else q.identity();
      s.set(d.sx, d.sy, d.sz);
    } else if (kind === 'container') {
      q.setFromAxisAngle(axisY, (d.turns * Math.PI) / 2);
      s.set(1, 1, 1);
    } else {
      q.setFromAxisAngle(axisY, (d.turns * Math.PI) / 2);
      s.set(d.sx, d.sy, d.sz);
    }
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, color.set(d.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  // The instances are spread over the whole rig: the origin says nothing about them.
  mesh.frustumCulled = false;
  return mesh;
}

/** A box with its base on y = 0, white vertex colours (the instance colour is the paint). */
function unitBox(width: number, height: number, depth: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(width, height, depth);
  g.translate(0, height / 2, 0);
  const count = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  return g;
}

/** Container geometry (6 x 2.6 x 2.5): the skin texture runs once along the long sides, cropped on the ends. */
function containerGeometry(): THREE.BufferGeometry {
  const g = unitBox(6, 2.6, 2.5);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z (4 vertices each).
  const crop = 2.5 / 6;
  for (let i = 0; i < 8; i++) uv.setX(i, uv.getX(i) * crop + 0.29);
  for (let i = 8; i < 16; i++) uv.setY(i, uv.getY(i) * crop + 0.3);
  uv.needsUpdate = true;
  // Darken the lower edge a touch: contact shading where it meets the deck.
  const pos = g.getAttribute('position');
  const col = g.getAttribute('color') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const shade = pos.getY(i) < 0.01 ? 0.72 : 1;
    col.setXYZ(i, shade, shade, shade);
  }
  return g;
}

export interface WorldMeshes {
  root: THREE.Group;
  /** Everything created here, for dispose. */
  geometries: THREE.BufferGeometry[];
}

export function buildWorldMeshes(level: LevelData, materials: WorldMaterials): WorldMeshes {
  const root = new THREE.Group();
  root.name = 'world';
  const geometries: THREE.BufferGeometry[] = [];
  const buckets = new Map<string, { buffer: GeoBuffer; chunk: number; mat: MatKey; cast: boolean; overlay: boolean }>();
  const bucket = (chunk: number, mat: MatKey, cast: boolean, overlay: boolean): GeoBuffer => {
    const key = `${chunk}|${mat}|${cast ? 1 : 0}|${overlay ? 1 : 0}`;
    let entry = buckets.get(key);
    if (!entry) {
      entry = { buffer: new GeoBuffer(), chunk, mat, cast, overlay };
      buckets.set(key, entry);
    }
    return entry.buffer;
  };

  for (const v of level.boxes) {
    emitBox(bucket(v.chunk, v.side, v.cast, v.overlay), bucket(v.chunk, v.top, v.cast, v.overlay), v, TILE[v.side], TILE[v.top]);
  }
  for (const w of level.wedges) {
    emitWedge(bucket(w.chunk, w.side, w.cast, false), bucket(w.chunk, w.top, w.cast, false), w, TILE[w.side], TILE[w.top]);
  }
  for (const c of level.cylinders) emitCylinder(bucket(c.chunk, c.mat, c.cast, false), c, TILE[c.mat]);

  for (const entry of buckets.values()) {
    if (entry.buffer.empty) continue;
    const geometry = entry.buffer.build();
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, materials.surface(entry.mat, entry.overlay));
    mesh.name = `world-${entry.mat}-${entry.chunk}${entry.cast ? '' : '-flat'}${entry.overlay ? '-paint' : ''}`;
    mesh.castShadow = entry.cast;
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  // --- stencil paint: signs and rings, one mesh per chunk ---
  const paint: GeoBuffer[] = [];
  for (let i = 0; i < CHUNK_COUNT; i++) paint.push(new GeoBuffer());
  const tint = new THREE.Color();
  for (const s of level.signs) {
    const buf = paint[s.chunk] as GeoBuffer;
    const [u0, v0, u1, v1] = atlasUv(ATLAS[s.id]);
    tint.set(PAINT[s.paint]);
    // Right and up vectors of the sign in the world.
    let rx = 0;
    let ry = 0;
    let rz = 0;
    let ux = 0;
    let uy = 0;
    let uz = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    if (s.facing === 'up') {
      const a = (s.turns * Math.PI) / 2;
      rx = Math.cos(a);
      rz = -Math.sin(a);
      // up = right turned 90 degrees counter-clockwise seen from above.
      ux = -Math.sin(a);
      uz = -Math.cos(a);
      ny = 1;
    } else {
      nx = s.facing === 'x+' ? 1 : s.facing === 'x-' ? -1 : 0;
      nz = s.facing === 'z+' ? 1 : s.facing === 'z-' ? -1 : 0;
      // right = (-n) x Y: what a viewer facing the wall calls right.
      rx = nz;
      rz = -nx;
      uy = 1;
      void ry;
    }
    const hw = s.w / 2;
    const hh = s.h / 2;
    const corner = (sr: number, su: number, u: number, v: number): number =>
      buf.vertex(s.x + rx * hw * sr + ux * hh * su, s.y + uy * hh * su, s.z + rz * hw * sr + uz * hh * su, nx, ny, nz, u, v, tint.r, tint.g, tint.b);
    buf.quad(corner(-1, -1, u0, v0), corner(1, -1, u1, v0), corner(1, 1, u1, v1), corner(-1, 1, u0, v1));
  }
  const [su0, sv0, su1, sv1] = atlasUv(SOLID_REGION, 8);
  const solidU = (su0 + su1) / 2;
  const solidV = (sv0 + sv1) / 2;
  for (const r of level.rings) {
    const buf = paint[r.chunk] as GeoBuffer;
    tint.set(PAINT[r.paint]);
    const span = r.to - r.from;
    const steps = Math.max(1, Math.ceil((Math.abs(span) * r.outer) / 0.6));
    let prevInner = -1;
    let prevOuter = -1;
    for (let i = 0; i <= steps; i++) {
      const a = r.from + (span * i) / steps;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      const inner = buf.vertex(r.x + cs * r.inner, r.y, r.z + sn * r.inner, 0, 1, 0, solidU, solidV, tint.r, tint.g, tint.b);
      const outer = buf.vertex(r.x + cs * r.outer, r.y, r.z + sn * r.outer, 0, 1, 0, solidU, solidV, tint.r, tint.g, tint.b);
      if (i > 0) buf.quad(prevInner, inner, outer, prevOuter);
      prevInner = inner;
      prevOuter = outer;
    }
  }
  paint.forEach((buf, chunk) => {
    if (buf.empty) return;
    const geometry = buf.build();
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, materials.paint);
    mesh.name = `world-paint-${chunk}`;
    mesh.receiveShadow = true;
    root.add(mesh);
  });

  // --- emissive lights: one batch per chunk ---
  const glow: GlowBuffer[] = [];
  for (let i = 0; i < CHUNK_COUNT; i++) glow.push(new GlowBuffer());
  for (const l of level.lights) (glow[l.chunk] as GlowBuffer).box(l.x0, l.y0, l.z0, l.x1, l.y1, l.z1, l.color, l.intensity, l.mode, l.phase);
  glow.forEach((buf, chunk) => {
    if (buf.empty) return;
    const geometry = buf.build();
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, materials.glow);
    mesh.name = `world-lights-${chunk}`;
    root.add(mesh);
  });

  // --- molten slag: channel surface and the two falls off the rig ---
  {
    const position: number[] = [];
    const flow: number[] = [];
    const index: number[] = [];
    let count = 0;
    for (const s of level.slag) {
      const vertical = s.minZ === s.maxZ;
      const half = (s.maxX - s.minX) / 2;
      const mid = (s.minX + s.maxX) / 2;
      const corners: [number, number, number, number, number][] = vertical
        ? [
            [s.minX, s.maxY, s.minZ, s.minX - mid, 0],
            [s.maxX, s.maxY, s.minZ, s.maxX - mid, 0],
            [s.maxX, s.minY, s.minZ, s.maxX - mid, s.maxY - s.minY],
            [s.minX, s.minY, s.minZ, s.minX - mid, s.maxY - s.minY],
          ]
        : [
            [s.minX, s.minY, s.maxZ, s.minX - mid, s.maxZ],
            [s.maxX, s.minY, s.maxZ, s.maxX - mid, s.maxZ],
            [s.maxX, s.minY, s.minZ, s.maxX - mid, s.minZ],
            [s.minX, s.minY, s.minZ, s.minX - mid, s.minZ],
          ];
      for (const [x, y, z, across, along] of corners) {
        position.push(x, y, z);
        // aFlow: (across in metres, along the flow in metres, normalised across; |z| = 2 marks a fall).
        flow.push(across, along, vertical ? 2 : across / half);
      }
      index.push(count, count + 1, count + 2, count, count + 2, count + 3);
      count += 4;
    }
    if (count > 0) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
      geometry.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 3));
      geometry.setIndex(index);
      geometry.computeBoundingSphere();
      geometries.push(geometry);
      const mesh = new THREE.Mesh(geometry, materials.slag);
      mesh.name = 'world-slag';
      root.add(mesh);
    }
  }

  // --- instanced props ---
  const pipeGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1, false);
  pipeGeometry.translate(0, 0.5, 0);
  pipeGeometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pipeGeometry.getAttribute('position').count * 3).fill(1), 3));
  const shapes: Record<InstanceKind, [THREE.BufferGeometry, THREE.Material, boolean]> = {
    container: [containerGeometry(), materials.container, true],
    crate: [unitBox(1, 1, 1), materials.crate, true],
    post: [unitBox(1, 1, 1), materials.member, false],
    mast: [unitBox(1, 1, 1), materials.member, true],
    pipe: [pipeGeometry, materials.member, false],
  };
  for (const kind of Object.keys(shapes) as InstanceKind[]) {
    const [geometry, material, cast] = shapes[kind];
    geometries.push(geometry);
    const mesh = instanced(kind, level.instances[kind], geometry, material, cast);
    if (mesh) root.add(mesh);
  }

  return { root, geometries };
}

/** Render order shared by the transparent world meshes (gate fields). */
export const WORLD_TRANSPARENT_ORDER = RENDER_ORDER.WORLD_TRANSPARENT;
