/**
 * LevelBuilder — the small authoring vocabulary the three zones are written in. It records collision
 * boxes, visual primitives and gameplay markers side by side, so what is drawn is what collides.
 * Floors are painted on a 1 m grid (the nav grid) and turned into boxes, wall faces and edge strips here.
 */
import { COL } from '../core/constants';
import type { Aabb, BoxDesc, MinimapRect, SpawnKind, SurfaceType, ZoneId } from '../core/types';
import {
  CHANNEL_FLOOR,
  CHUNK_OUTER,
  FACE,
  FLOOR_BOTTOM,
  MAP,
  MAP_COLS,
  MAP_ROWS,
  RAMP_STEP,
  chunkOfX,
  surfaceOf,
  zoneOfX,
} from './defs';
import type {
  Axis,
  BoxVisual,
  GateDesc,
  HazardDesc,
  InstanceDesc,
  InstanceKind,
  JumpPadDesc,
  LevelData,
  LightMode,
  LightVisual,
  MatKey,
  PaintColor,
  SignId,
  WedgeVisual,
} from './defs';

export interface BoxOptions {
  /** Material of the top face (default: the side material). */
  top?: MatKey;
  flags?: number;
  surface?: SurfaceType;
  tag?: string;
  decals?: boolean;
  /** Minimap footprint kind (default: none). */
  mini?: MinimapRect['kind'];
  cast?: boolean;
  faces?: number;
  tint?: number;
  ao?: boolean;
  /** Force the mesh chunk (set dressing outside the walls). */
  chunk?: number;
}

const FLOOR_MATS: readonly MatKey[] = ['deck', 'plate', 'spire', 'grate', 'hull', 'hazard', 'dark', 'steel', 'core'];

/**
 * Half extents (fractions of the radius) of axis-aligned boxes whose union stands in for a disc. Their
 * corners lie just outside the circle, placed so that the round wall and the collision differ by the same
 * amount inward and outward: 6.5 % of the radius with three boxes, 4 % with five.
 */
const DISC_3: readonly (readonly [number, number])[] = [
  [0.9359, 0.5082],
  [0.7531, 0.7531],
  [0.5082, 0.9359],
];
const DISC_5: readonly (readonly [number, number])[] = [
  [0.9608, 0.398],
  [0.8571, 0.5891],
  [0.7354, 0.7354],
  [0.5891, 0.8571],
  [0.398, 0.9608],
];
/** From this radius on a cylinder is worth five boxes (tanks, the core cradle). */
const DISC_5_RADIUS = 1.8;

/** Rectangles of equal keys on a grid, greedily merged (key 0 = empty). Calls `emit(c0, r0, c1, r1, key)`. */
export function greedyRects(
  keys: Int32Array,
  cols: number,
  rows: number,
  emit: (c0: number, r0: number, c1: number, r1: number, key: number) => void,
): void {
  const done = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const key = keys[i] as number;
      if (key === 0 || done[i] === 1) continue;
      let c1 = c + 1;
      while (c1 < cols && keys[r * cols + c1] === key && done[r * cols + c1] === 0) c1++;
      let r1 = r + 1;
      grow: while (r1 < rows) {
        for (let k = c; k < c1; k++) {
          if (keys[r1 * cols + k] !== key || done[r1 * cols + k] === 1) break grow;
        }
        r1++;
      }
      for (let rr = r; rr < r1; rr++) for (let cc = c; cc < c1; cc++) done[rr * cols + cc] = 1;
      emit(c, r, c1, r1, key);
    }
  }
}

export class LevelBuilder {
  readonly data: LevelData = {
    solids: [],
    boxes: [],
    wedges: [],
    cylinders: [],
    rings: [],
    signs: [],
    lights: [],
    instances: { container: [], crate: [], post: [], mast: [], pipe: [] },
    spawns: [],
    dropPads: [],
    gates: [],
    jumpPads: [],
    hazards: [],
    sparks: [],
    minimap: [],
    dressing: [],
    navBlocked: [],
    levels: new Float32Array(MAP_COLS * MAP_ROWS),
    slag: [],
  };

  /** Floor material index per cell (into FLOOR_MATS). */
  private readonly floorMat = new Uint8Array(MAP_COLS * MAP_ROWS);
  /** Cells covered by a ramp (no edge strips next to them). */
  private readonly rampMask = new Uint8Array(MAP_COLS * MAP_ROWS);
  private floorsDone = false;

  // --- floors ------------------------------------------------------------------------------------

  /** Paint the floor level (and optionally its material) of a cell rectangle. Integer coordinates. */
  floor(x0: number, z0: number, x1: number, z1: number, level: number, mat?: MatKey): void {
    const c0 = Math.max(0, Math.round(x0 - MAP.minX));
    const c1 = Math.min(MAP_COLS, Math.round(x1 - MAP.minX));
    const r0 = Math.max(0, Math.round(z0 - MAP.minZ));
    const r1 = Math.min(MAP_ROWS, Math.round(z1 - MAP.minZ));
    const m = mat === undefined ? -1 : FLOOR_MATS.indexOf(mat);
    for (let r = r0; r < r1; r++) {
      for (let c = c0; c < c1; c++) {
        const i = r * MAP_COLS + c;
        this.data.levels[i] = level;
        if (m >= 0) this.floorMat[i] = m;
      }
    }
  }

  /** Change only the floor material of a rectangle (grate patches, painted zones). */
  floorMaterial(x0: number, z0: number, x1: number, z1: number, mat: MatKey): void {
    const m = FLOOR_MATS.indexOf(mat);
    const c0 = Math.max(0, Math.round(x0 - MAP.minX));
    const c1 = Math.min(MAP_COLS, Math.round(x1 - MAP.minX));
    const r0 = Math.max(0, Math.round(z0 - MAP.minZ));
    const r1 = Math.min(MAP_ROWS, Math.round(z1 - MAP.minZ));
    for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) this.floorMat[r * MAP_COLS + c] = m;
  }

  /** Authored floor level at a point (NaN outside the map). */
  levelAt(x: number, z: number): number {
    const c = Math.floor(x - MAP.minX);
    const r = Math.floor(z - MAP.minZ);
    if (c < 0 || r < 0 || c >= MAP_COLS || r >= MAP_ROWS) return NaN;
    return this.data.levels[r * MAP_COLS + c] as number;
  }

  /**
   * A walkable ramp rising along `dir` from yLow to yHigh over an integer footprint: stair-stepped
   * collision (0.25 m risers, no decals) under a smooth wedge.
   */
  ramp(x0: number, z0: number, x1: number, z1: number, yLow: number, yHigh: number, dir: Axis, top: MatKey = 'grate'): void {
    this.floor(x0, z0, x1, z1, yLow);
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) this.rampMask[(z - MAP.minZ) * MAP_COLS + (x - MAP.minX)] = 1;
    }
    const rise = yHigh - yLow;
    const steps = Math.max(1, Math.round(rise / RAMP_STEP));
    const alongX = dir === 'x+' || dir === 'x-';
    const run = alongX ? x1 - x0 : z1 - z0;
    const depth = run / steps;
    for (let i = 0; i < steps; i++) {
      const stepTop = yLow + ((i + 0.5) * rise) / steps;
      const a = i * depth;
      const b = (i + 1) * depth;
      const box: BoxDesc = {
        minX: x0,
        maxX: x1,
        minZ: z0,
        maxZ: z1,
        minY: yLow,
        maxY: stepTop,
        flags: COL.SOLID,
        surface: surfaceOf(top),
        tag: 'ramp',
        decals: false,
      };
      if (dir === 'x+') {
        box.minX = x0 + a;
        box.maxX = x0 + b;
      } else if (dir === 'x-') {
        box.minX = x1 - b;
        box.maxX = x1 - a;
      } else if (dir === 'z+') {
        box.minZ = z0 + a;
        box.maxZ = z0 + b;
      } else {
        box.minZ = z1 - b;
        box.maxZ = z1 - a;
      }
      this.data.solids.push(box);
    }
    this.data.wedges.push({
      x0,
      z0,
      x1,
      z1,
      y0: yLow,
      yLow,
      yHigh,
      dir,
      side: 'hullDark',
      top,
      cast: true,
      chunk: chunkOfX((x0 + x1) / 2),
      tint: 1,
    });
    // Painted edge lines down both sides of the ramp read as "walk here" from a distance.
    this.mini(x0, z0, x1, z1, 'ramp', yHigh);
  }

  /** Turn the painted floor grid into collision columns, top faces, wall faces and edge strips. */
  finishFloors(): void {
    if (this.floorsDone) return;
    this.floorsDone = true;
    const { levels } = this.data;
    const n = MAP_COLS * MAP_ROWS;
    const levelKey = (level: number): number => Math.round(level * 4) + 64;

    // Collision: one column per rectangle of equal level and surface.
    const keys = new Int32Array(n);
    const surfaces: SurfaceType[] = ['metal', 'plating', 'grate', 'glass', 'energy'];
    for (let i = 0; i < n; i++) {
      const mat = FLOOR_MATS[this.floorMat[i] as number] as MatKey;
      keys[i] = levelKey(levels[i] as number) * 8 + surfaces.indexOf(surfaceOf(mat)) + 1;
    }
    greedyRects(keys, MAP_COLS, MAP_ROWS, (c0, r0, c1, r1, key) => {
      const level = (Math.floor(key / 8) - 64) / 4;
      const surface = surfaces[(key % 8) - 1] as SurfaceType;
      this.data.solids.push({
        minX: MAP.minX + c0,
        maxX: MAP.minX + c1,
        minZ: MAP.minZ + r0,
        maxZ: MAP.minZ + r1,
        minY: FLOOR_BOTTOM,
        maxY: level,
        flags: COL.SOLID,
        surface,
        tag: level === CHANNEL_FLOOR ? 'channel' : 'floor',
        decals: true,
      });
    });

    // Top faces: one quad per rectangle of equal level and material (the channel bed is hidden by slag).
    for (let i = 0; i < n; i++) {
      const level = levels[i] as number;
      keys[i] = level === CHANNEL_FLOOR ? 0 : levelKey(level) * 16 + (this.floorMat[i] as number) + 1;
    }
    greedyRects(keys, MAP_COLS, MAP_ROWS, (c0, r0, c1, r1, key) => {
      const level = (Math.floor(key / 16) - 64) / 4;
      const mat = FLOOR_MATS[(key % 16) - 1] as MatKey;
      const x0 = MAP.minX + c0;
      const x1 = MAP.minX + c1;
      this.data.boxes.push({
        x0,
        x1,
        z0: MAP.minZ + r0,
        z1: MAP.minZ + r1,
        y0: level,
        y1: level,
        side: mat,
        top: mat,
        faces: FACE.PY,
        cast: false,
        chunk: chunkOfX((x0 + x1) / 2),
        tint: 1,
        ao: false,
        overlay: false,
      });
    });

    // Wall faces and edge strips along every level change.
    const at = (c: number, r: number): number => levels[r * MAP_COLS + c] as number;
    const ramped = (c: number, r: number): boolean => this.rampMask[r * MAP_COLS + c] === 1;
    const wallMat = (low: number): MatKey => (low < 0 ? 'dark' : 'hullDark');
    const STRIP = 0.3;
    // Boundaries between column c-1 and c (faces look along X).
    for (let c = 1; c < MAP_COLS; c++) {
      let r = 0;
      while (r < MAP_ROWS) {
        const a = at(c - 1, r);
        const b = at(c, r);
        if (a === b) {
          r++;
          continue;
        }
        const strip = !ramped(c - 1, r) && !ramped(c, r);
        let r1 = r + 1;
        while (r1 < MAP_ROWS && at(c - 1, r1) === a && at(c, r1) === b && (!ramped(c - 1, r1) && !ramped(c, r1)) === strip) r1++;
        const x = MAP.minX + c;
        const low = Math.min(a, b);
        const high = Math.max(a, b);
        const facesPositive = a > b; // the high side is at -X, so the wall looks toward +X
        this.pushWall(x, x, MAP.minZ + r, MAP.minZ + r1, low, high, facesPositive ? FACE.PX : FACE.NX, wallMat(low));
        if (strip) {
          const sx0 = facesPositive ? x - STRIP : x;
          this.pushStrip(sx0, sx0 + STRIP, MAP.minZ + r, MAP.minZ + r1, high);
        }
        r = r1;
      }
    }
    // Boundaries between row r-1 and r (faces look along Z).
    for (let r = 1; r < MAP_ROWS; r++) {
      let c = 0;
      while (c < MAP_COLS) {
        const a = at(c, r - 1);
        const b = at(c, r);
        if (a === b) {
          c++;
          continue;
        }
        const strip = !ramped(c, r - 1) && !ramped(c, r);
        let c1 = c + 1;
        while (c1 < MAP_COLS && at(c1, r - 1) === a && at(c1, r) === b && (!ramped(c1, r - 1) && !ramped(c1, r)) === strip) c1++;
        const z = MAP.minZ + r;
        const low = Math.min(a, b);
        const high = Math.max(a, b);
        const facesPositive = a > b;
        this.pushWall(MAP.minX + c, MAP.minX + c1, z, z, low, high, facesPositive ? FACE.PZ : FACE.NZ, wallMat(low));
        if (strip) {
          const sz0 = facesPositive ? z - STRIP : z;
          this.pushStrip(MAP.minX + c, MAP.minX + c1, sz0, sz0 + STRIP, high);
        }
        c = c1;
      }
    }
  }

  private pushWall(x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, face: number, mat: MatKey): void {
    this.data.boxes.push({
      x0,
      x1,
      z0,
      z1,
      y0,
      y1,
      side: mat,
      top: mat,
      faces: face,
      cast: false,
      chunk: chunkOfX((x0 + x1) / 2),
      tint: 1,
      ao: true,
      overlay: false,
    });
  }

  private pushStrip(x0: number, x1: number, z0: number, z1: number, y: number): void {
    this.data.boxes.push({
      x0,
      x1,
      z0,
      z1,
      y0: y,
      y1: y,
      side: 'hazard',
      top: 'hazard',
      faces: FACE.PY,
      cast: false,
      chunk: chunkOfX((x0 + x1) / 2),
      tint: 1,
      ao: false,
      overlay: true,
    });
  }

  // --- solids ------------------------------------------------------------------------------------

  /** Collision box + matching visual box. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: MatKey, opts: BoxOptions = {}): void {
    this.collide(x0, y0, z0, x1, y1, z1, opts.flags ?? COL.SOLID, opts.surface ?? surfaceOf(opts.top ?? mat), opts.tag, opts.decals);
    this.visual(x0, y0, z0, x1, y1, z1, mat, opts);
    if (opts.mini) this.mini(x0, z0, x1, z1, opts.mini, y1);
  }

  /** Visual box only: trim flush on a collidable parent, or set dressing (record that with `dress`). */
  visual(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: MatKey, opts: BoxOptions = {}): void {
    const onFloor = Math.abs(y0 - Math.round(y0 * 4) / 4) < 1e-6 && this.levelAt((x0 + x1) / 2, (z0 + z1) / 2) === y0;
    this.data.boxes.push({
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      side: mat,
      top: opts.top ?? mat,
      faces: opts.faces ?? (onFloor ? FACE.NO_BOTTOM : FACE.ALL),
      cast: opts.cast ?? true,
      chunk: opts.chunk ?? chunkOfX((x0 + x1) / 2),
      tint: opts.tint ?? 1,
      ao: opts.ao ?? onFloor,
      overlay: false,
    });
  }

  /** Flat painted rectangle on a floor (lane lines, thresholds): an overlay quad in a lit material. */
  paint(x0: number, z0: number, x1: number, z1: number, y: number, mat: MatKey): void {
    this.data.boxes.push({
      x0,
      x1,
      z0,
      z1,
      y0: y,
      y1: y,
      side: mat,
      top: mat,
      faces: FACE.PY,
      cast: false,
      chunk: chunkOfX((x0 + x1) / 2),
      tint: 1,
      ao: false,
      overlay: true,
    });
  }

  /** Collision box only (invisible clips, volumes that merged visuals already draw). */
  collide(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    flags: number = COL.SOLID,
    surface: SurfaceType = 'metal',
    tag = '',
    decals = true,
  ): void {
    this.data.solids.push({ minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1, flags, surface, tag, decals });
  }

  /**
   * A solid whose top slopes (noses, buttresses, roof wedges): coarse stepped collision without decals
   * under a smooth wedge. `steps` collision slices (default 3).
   */
  wedge(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    y0: number,
    yLow: number,
    yHigh: number,
    dir: Axis,
    mat: MatKey,
    opts: { top?: MatKey; steps?: number; flags?: number; cast?: boolean; tint?: number; chunk?: number; collide?: boolean } = {},
  ): void {
    const steps = opts.steps ?? 3;
    const alongX = dir === 'x+' || dir === 'x-';
    const run = alongX ? x1 - x0 : z1 - z0;
    if (opts.collide !== false) {
      for (let i = 0; i < steps; i++) {
        const top = yLow + ((i + 0.5) * (yHigh - yLow)) / steps;
        const a = (i * run) / steps;
        const b = ((i + 1) * run) / steps;
        let bx0 = x0;
        let bx1 = x1;
        let bz0 = z0;
        let bz1 = z1;
        if (dir === 'x+') {
          bx0 = x0 + a;
          bx1 = x0 + b;
        } else if (dir === 'x-') {
          bx0 = x1 - b;
          bx1 = x1 - a;
        } else if (dir === 'z+') {
          bz0 = z0 + a;
          bz1 = z0 + b;
        } else {
          bz0 = z1 - b;
          bz1 = z1 - a;
        }
        if (top - y0 > 0.02) this.collide(bx0, y0, bz0, bx1, top, bz1, opts.flags ?? COL.SOLID, surfaceOf(mat), 'slope', false);
      }
    }
    const wedge: WedgeVisual = {
      x0,
      z0,
      x1,
      z1,
      y0,
      yLow,
      yHigh,
      dir,
      side: mat,
      top: opts.top ?? mat,
      cast: opts.cast ?? true,
      chunk: opts.chunk ?? chunkOfX((x0 + x1) / 2),
      tint: opts.tint ?? 1,
    };
    this.data.wedges.push(wedge);
  }

  /**
   * Upright cylinder (tank, column, drum). Collision is a union of three boxes (five for large radii), so
   * the visible round wall and the collision never differ by more than 6.5 % (4 %) of the radius.
   */
  cylinder(
    x: number,
    z: number,
    radius: number,
    y0: number,
    y1: number,
    mat: MatKey,
    opts: { flags?: number; segments?: number; top?: boolean; mini?: MinimapRect['kind']; tint?: number; r1?: number; cast?: boolean } = {},
  ): void {
    const flags = opts.flags ?? COL.SOLID;
    const d = radius * 0.7071;
    const surface = surfaceOf(mat);
    // The box faces are not the round wall: no decals on them.
    for (const [fx, fz] of radius >= DISC_5_RADIUS ? DISC_5 : DISC_3) {
      this.collide(x - radius * fx, y0, z - radius * fz, x + radius * fx, y1, z + radius * fz, flags, surface, 'round', false);
    }
    this.data.cylinders.push({
      x,
      z,
      y0,
      y1,
      r0: radius,
      r1: opts.r1 ?? radius,
      axis: 'y',
      segments: opts.segments ?? (radius > 2 ? 28 : radius > 0.6 ? 16 : 8),
      mat,
      capTop: opts.top ?? true,
      capBottom: false,
      cast: opts.cast ?? true,
      chunk: chunkOfX(x),
      tint: opts.tint ?? 1,
    });
    if (opts.mini) this.mini(x - d, z - d, x + d, z + d, opts.mini, y1);
  }

  /** Visual-only cylinder along any axis (pipes on racks get their collision from the rack box). */
  tube(
    x: number,
    y: number,
    z: number,
    length: number,
    radius: number,
    axis: 'x' | 'y' | 'z',
    mat: MatKey,
    opts: { chunk?: number; tint?: number; segments?: number; r1?: number; caps?: boolean; cast?: boolean } = {},
  ): void {
    this.data.cylinders.push({
      x,
      z,
      y0: y,
      // Upright tubes store their absolute top; lying ones their length (see CylinderVisual).
      y1: axis === 'y' ? y + length : length,
      r0: radius,
      r1: opts.r1 ?? radius,
      axis,
      segments: opts.segments ?? (radius > 1.5 ? 20 : 10),
      mat,
      capTop: opts.caps ?? true,
      capBottom: opts.caps ?? true,
      cast: opts.cast ?? false,
      chunk: opts.chunk ?? chunkOfX(x),
      tint: opts.tint ?? 1,
    });
  }

  // --- repeated props ------------------------------------------------------------------------------

  private instance(kind: InstanceKind, desc: InstanceDesc): void {
    this.data.instances[kind].push(desc);
  }

  /** Cargo container (6.0 x 2.6 x 2.5 m), long side along X (turns 0) or Z (turns 1). (x, z) is its centre. */
  container(x: number, z: number, turns: number, color: number, y = NaN): void {
    const base = Number.isNaN(y) ? this.levelAt(x, z) : y;
    const hx = turns % 2 === 0 ? 3 : 1.25;
    const hz = turns % 2 === 0 ? 1.25 : 3;
    this.collide(x - hx, base, z - hz, x + hx, base + 2.6, z + hz, COL.SOLID, 'metal', 'container');
    this.instance('container', { x, y: base, z, sx: 6, sy: 2.6, sz: 2.5, turns, color });
    this.mini(x - hx, z - hz, x + hx, z + hz, 'cover', base + 2.6);
  }

  /** Cargo crate (1.25 m cube by default); (x, z) is its centre. */
  crate(x: number, z: number, color: number, y = NaN, size = 1.25): void {
    const base = Number.isNaN(y) ? this.levelAt(x, z) : y;
    const h = size / 2;
    this.collide(x - h, base, z - h, x + h, base + size, z + h, COL.SOLID, 'metal', 'crate');
    this.instance('crate', { x, y: base, z, sx: size, sy: size, sz: size, turns: 0, color });
    if (base === this.levelAt(x, z)) this.mini(x - h, z - h, x + h, z + h, 'cover', base + size);
  }

  /** Slim square member (mast pole, strut): instanced visual + optional collision. */
  mast(x: number, y0: number, z: number, height: number, width: number, color: number, flags: number = COL.PLAYER | COL.ENEMY | COL.PROJECTILE): void {
    const h = width / 2;
    if (flags !== 0) this.collide(x - h, y0, z - h, x + h, y0 + height, z + h, flags, 'metal', 'mast', false);
    this.instance('mast', { x, y: y0, z, sx: width, sy: height, sz: width, turns: 0, color });
  }

  /** Round pipe along an axis from (x, y, z): instanced visual only (its rack or wall provides collision). */
  pipe(x: number, y: number, z: number, length: number, radius: number, axis: 'x' | 'y' | 'z', color: number): void {
    // The unit pipe runs along +Y; turns encodes the axis for the mesher (0 = Y, 1 = X, 2 = Z).
    this.instance('pipe', { x, y, z, sx: radius * 2, sy: length, sz: radius * 2, turns: axis === 'y' ? 0 : axis === 'x' ? 1 : 2, color });
  }

  /**
   * Railing along a straight edge: posts every ~1.5 m, a top and a mid rail. Stops bodies, lets shots
   * and sight through (COL.RAILING).
   */
  railing(x0: number, z0: number, x1: number, z1: number, y: number, color: number): void {
    const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
    const length = alongX ? Math.abs(x1 - x0) : Math.abs(z1 - z0);
    const t = 0.06;
    const xa = Math.min(x0, x1);
    const za = Math.min(z0, z1);
    if (alongX) this.collide(xa, y, za - t, xa + length, y + 1.1, za + t, COL.RAILING, 'metal', 'railing', false);
    else this.collide(xa - t, y, za, xa + t, y + 1.1, za + length, COL.RAILING, 'metal', 'railing', false);
    const posts = Math.max(1, Math.round(length / 1.5));
    for (let i = 0; i <= posts; i++) {
      const s = (i / posts) * length;
      this.instance('post', { x: alongX ? xa + s : xa, y, z: alongX ? za : za + s, sx: 0.09, sy: 1.1, sz: 0.09, turns: 0, color });
    }
    for (const h of [1.06, 0.55]) {
      this.pipe(xa, y + h, za, length, 0.035, alongX ? 'x' : 'z', color);
    }
  }

  // --- lights, signs, paint ------------------------------------------------------------------------

  /** Small emissive box. Purely visual: put it flush on something collidable. */
  light(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    color: number,
    opts: { intensity?: number; mode?: LightMode; phase?: number; chunk?: number } = {},
  ): void {
    const light: LightVisual = {
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      color,
      intensity: opts.intensity ?? 3,
      mode: opts.mode ?? 'steady',
      phase: opts.phase ?? 0,
      chunk: opts.chunk ?? chunkOfX((x0 + x1) / 2),
    };
    this.data.lights.push(light);
  }

  /** Stencilled sign (see SignVisual). */
  sign(id: SignId, x: number, y: number, z: number, w: number, h: number, facing: 'up' | Axis, turns = 0, paint: PaintColor = 'white', chunk?: number): void {
    this.data.signs.push({ id, x, y, z, w, h, facing, turns, chunk: chunk ?? chunkOfX(x), paint });
  }

  /** Painted annulus sector on a floor (angles in radians, 0 = +X, counter-clockwise seen from above). */
  ring(x: number, y: number, z: number, inner: number, outer: number, paint: PaintColor = 'white', from = 0, to = Math.PI * 2): void {
    this.data.rings.push({ x, y, z, inner, outer, from, to, chunk: chunkOfX(x), paint });
  }

  // --- markers -------------------------------------------------------------------------------------

  spawn(kind: SpawnKind, x: number, z: number, y = NaN): void {
    const zone = zoneOfX(x);
    const base = this.levelAt(x, z);
    this.data.spawns.push({ x, y: Number.isNaN(y) ? base : base + y, z, zone, kind });
  }

  dropPad(x: number, z: number): void {
    this.data.dropPads.push({ x, y: this.levelAt(x, z), z, zone: zoneOfX(x) });
    this.mini(x - 2, z - 2, x + 2, z + 2, 'dropPad', this.levelAt(x, z));
  }

  gate(desc: GateDesc): void {
    this.data.gates.push(desc);
    const a = desc.aabb;
    this.collide(a.minX, a.minY, a.minZ, a.maxX, a.maxY, a.maxZ, COL.GATE, 'energy', desc.tag, false);
    this.data.minimap.push({ minX: a.minX, minZ: a.minZ, maxX: a.maxX, maxZ: a.maxZ, kind: 'gate', level: a.maxY, zone: null, gateId: desc.id });
  }

  /**
   * Jump pad: a flush plate with a ring of guide lights and three arrow bars that chase toward the
   * launch direction. Purely a floor marking (no collision): the pad fires from the floor it lies on.
   */
  jumpPad(x: number, z: number, tx: number, tz: number, apex: number, radius = 1.3): void {
    const y = this.levelAt(x, z);
    const pad: JumpPadDesc = { x, y, z, radius, tx, ty: this.levelAt(tx, tz), tz, apex, zone: zoneOfX(x) };
    this.data.jumpPads.push(pad);
    this.mini(x - radius, z - radius, x + radius, z + radius, 'jumpPad', pad.y);
    const chunk = chunkOfX(x);
    this.data.cylinders.push({ x, z, y0: y, y1: y + 0.02, r0: radius + 0.2, r1: radius + 0.18, axis: 'y', segments: 24, mat: 'hazard', capTop: true, capBottom: false, cast: false, chunk, tint: 1 });
    this.data.cylinders.push({ x, z, y0: y, y1: y + 0.035, r0: radius, r1: radius - 0.02, axis: 'y', segments: 24, mat: 'dark', capTop: true, capBottom: false, cast: false, chunk, tint: 0.9 });
    const cyan = 0x35e0ff;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const lx = x + Math.cos(a) * (radius - 0.16);
      const lz = z + Math.sin(a) * (radius - 0.16);
      this.light(lx - 0.07, y + 0.035, lz - 0.07, lx + 0.07, y + 0.075, lz + 0.07, cyan, { intensity: 3, mode: 'pulse', phase: k / 12 });
    }
    // Arrow: three bars of shrinking width along the launch direction (snapped to the dominant axis).
    const dx = tx - x;
    const dz = tz - z;
    const alongX = Math.abs(dx) >= Math.abs(dz);
    const sign = (alongX ? dx : dz) >= 0 ? 1 : -1;
    [0.7, 0.46, 0.2].forEach((half, i) => {
      const along = (i - 1) * 0.42 * sign;
      const a0 = along - 0.09;
      const a1 = along + 0.09;
      if (alongX) this.light(x + a0, y + 0.035, z - half, x + a1, y + 0.08, z + half, cyan, { intensity: 3.6, mode: 'chase', phase: i / 3 });
      else this.light(x - half, y + 0.035, z + a0, x + half, y + 0.08, z + a1, cyan, { intensity: 3.6, mode: 'chase', phase: i / 3 });
    });
  }

  hazard(desc: HazardDesc, navBlock = true): void {
    this.data.hazards.push(desc);
    if (navBlock) this.data.navBlocked.push(desc.aabb);
    const a = desc.aabb;
    this.mini(a.minX, a.minZ, a.maxX, a.maxZ, 'hazard', a.minY);
  }

  /** Remember the bounds of non-colliding set dressing (outside the walls or above 16 m). */
  dress(aabb: Aabb): void {
    this.data.dressing.push(aabb);
  }

  /** Set-dressing box: visual only, bounds recorded, drawn in the outer chunk. */
  dressBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: MatKey, opts: BoxOptions = {}): void {
    this.visual(x0, y0, z0, x1, y1, z1, mat, { ...opts, chunk: opts.chunk ?? CHUNK_OUTER, faces: opts.faces ?? FACE.ALL, ao: false });
    this.dress({ minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1 });
  }

  mini(x0: number, z0: number, x1: number, z1: number, kind: MinimapRect['kind'], level: number): void {
    const zone: ZoneId = zoneOfX((x0 + x1) / 2);
    this.data.minimap.push({ minX: x0, minZ: z0, maxX: x1, maxZ: z1, kind, level, zone, gateId: null });
  }
}

/** Draw order of the radar (floor first, gates last). */
export const MINIMAP_ORDER: readonly MinimapRect['kind'][] = ['floor', 'ramp', 'hazard', 'dropPad', 'jumpPad', 'cover', 'wall', 'gate'];
