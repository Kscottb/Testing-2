/**
 * MERIDIAN-7 — shared constants and the plain-data vocabulary of the level description.
 * Everything in here is DOM-free and WebGL-free: the layout is built and validated in node.
 */
import type { Aabb, BoxDesc, MinimapRect, SpawnKind, SurfaceType, ZoneId } from '../core/types';

/** Playable footprint (also the nav grid extent): 150 m x 90 m, cells of 1 m starting at minX / minZ. */
export const MAP = { minX: -75, maxX: 75, minZ: -45, maxZ: 45, minY: -4, maxY: 40 } as const;
export const MAP_COLS = MAP.maxX - MAP.minX;
export const MAP_ROWS = MAP.maxZ - MAP.minZ;
/** Below this the player is put back on the rig and enemies are culled. */
export const KILL_Y = -12;

/** Zone wall bands (4 m thick); a zone boundary runs through the middle of its band. */
export const BAND_WEST = { x0: -27, x1: -23, mid: -25 } as const;
export const BAND_EAST = { x0: 27, x1: 31, mid: 29 } as const;
export const WALL_HEIGHT = 6;
export const GATE_HEIGHT = 5;
/** Top of a gate portal's header, width of its frame pillars and height of the beacons on the header. */
export const GATE_HEAD_TOP = { main: 6.8, side: 6.4 } as const;
export const GATE_PILLAR = 1.2;
export const GATE_BEACON_HEIGHT = 0.3;
/** Half thickness of a gate's blocking slab: 1.2 m covers the two nav cell columns next to the boundary. */
export const GATE_HALF_THICKNESS = 0.6;
export const PARAPET_HEIGHT = 2.5;
export const PARAPET_THICKNESS = 1;
/** Terrace heights: the only walkable levels besides the floor. */
export const TERRACE_LOW = 1.5;
export const TERRACE_HIGH = 3;
/** Floor of the sunken slag channel and the height of the molten surface drawn in it. */
export const CHANNEL_FLOOR = -1;
export const SLAG_SURFACE = -0.72;
/** Bottom of every floor column. */
export const FLOOR_BOTTOM = -2;
/** Collision risers of a walkable ramp. */
export const RAMP_STEP = 0.25;

export const ZONE_NAMES: Readonly<Record<ZoneId, string>> = {
  deck: 'LANDING DECK',
  refinery: 'REFINERY',
  spire: 'CORE SPIRE',
};

/** Boss arena: centre of the pit, radius of its floor, hover height of the Conductor's anchor. */
export const ARENA = { x: 53, z: 0, radius: 20, hoverHeight: 11 } as const;
/** Clear cylinder around the boss anchor (brief section 8): no geometry of any kind inside. */
export const BOSS_VOLUME = { radius: 12, fromY: 5, toY: 26 } as const;

/** Lit, textured surface families (one shared MeshStandardMaterial each). */
export type MatKey =
  | 'hull'
  | 'hullDark'
  | 'deck'
  | 'plate'
  | 'spire'
  | 'grate'
  | 'trim'
  | 'hazard'
  | 'steel'
  | 'dark'
  | 'glass'
  | 'tank'
  | 'core';

/** Mesh chunks (frustum culling granularity): the three zones and the set dressing outside the walls. */
export const CHUNK_OUTER = 3;
export const CHUNK_COUNT = 4;

/** Face selection bits of a visual box. */
export const FACE = { PX: 1, NX: 2, PY: 4, NY: 8, PZ: 16, NZ: 32, SIDES: 51, ALL: 63, NO_BOTTOM: 55 } as const;

export interface BoxVisual {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  side: MatKey;
  top: MatKey;
  faces: number;
  /** Casts a shadow (large structures only). */
  cast: boolean;
  chunk: number;
  /** Multiplies the baked vertex tint (per-object value variation). */
  tint: number;
  /** Fake ambient occlusion: darken the lower part of the side faces. */
  ao: boolean;
  /** Flush surface overlay (painted lines, edge strips): drawn with polygon offset. */
  overlay: boolean;
}

export type Axis = 'x+' | 'x-' | 'z+' | 'z-';

/** A box whose top slopes from `yLow` up to `yHigh` along `dir` (ramps, noses, buttresses). */
export interface WedgeVisual {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Bottom of the solid. */
  y0: number;
  yLow: number;
  yHigh: number;
  /** Direction in which the surface RISES. */
  dir: Axis;
  side: MatKey;
  top: MatKey;
  cast: boolean;
  chunk: number;
  tint: number;
}

export interface CylinderVisual {
  x: number;
  z: number;
  y0: number;
  y1: number;
  r0: number;
  r1: number;
  /** Axis of the cylinder; 'y' is upright. For 'x' / 'z', (x, y0, z) is the centre of the start cap and y1 the length. */
  axis: 'x' | 'y' | 'z';
  segments: number;
  mat: MatKey;
  capTop: boolean;
  capBottom: boolean;
  cast: boolean;
  chunk: number;
  tint: number;
}

/** Flat annulus sector painted on a floor (landing circle, arena rings). */
export interface RingVisual {
  x: number;
  y: number;
  z: number;
  inner: number;
  outer: number;
  from: number;
  to: number;
  chunk: number;
  /** Atlas paint colour slot. */
  paint: PaintColor;
}

export type PaintColor = 'white' | 'yellow' | 'orange' | 'cyan' | 'red' | 'dark';

/** Named regions of the signage atlas (see textures.ts). */
export type SignId =
  | 'pad07'
  | 'meridian'
  | 'deck'
  | 'refinery'
  | 'spire'
  | 'arrow'
  | 'arrowUp'
  | 'slag'
  | 'voltage'
  | 'keepClear'
  | 'noStep'
  | 'dropA'
  | 'dropB'
  | 'dropC'
  | 'num1'
  | 'num2'
  | 'num3'
  | 'num4'
  | 'num5'
  | 'num6'
  | 'chevrons'
  | 'steam'
  | 'jump'
  | 'core'
  | 'cross'
  | 'gateMain'
  | 'gateSide';

/** A stencilled sign: a quad lying on a floor ('up') or standing on a wall. */
export interface SignVisual {
  id: SignId;
  /** Centre of the quad. */
  x: number;
  y: number;
  z: number;
  /** Width (along the reading direction) and height in metres. */
  w: number;
  h: number;
  /** 'up': on the floor; otherwise the outward normal of the wall it is painted on. */
  facing: 'up' | Axis;
  /** Rotation about the facing axis in quarter turns (floor signs: 0 reads when looking north, -Z). */
  turns: number;
  chunk: number;
  paint: PaintColor;
}

export type LightMode = 'steady' | 'chase' | 'blink' | 'pulse';

/** A small emissive box (guidance strip, beacon lens, lamp head, pad chevron). */
export interface LightVisual {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  color: number;
  /** HDR multiplier (bloom starts near 1). */
  intensity: number;
  mode: LightMode;
  /** 0..1 offset inside the animation cycle. */
  phase: number;
  chunk: number;
}

export type InstanceKind = 'container' | 'crate' | 'post' | 'mast' | 'pipe';

/** One instance of a repeated prop: a unit shape scaled to (sx, sy, sz), yawed in quarter turns. */
export interface InstanceDesc {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  /** Quarter turns about Y. */
  turns: number;
  color: number;
}

export interface SpawnDesc {
  x: number;
  y: number;
  z: number;
  zone: ZoneId;
  kind: SpawnKind;
}

export interface DropPadDesc {
  x: number;
  y: number;
  z: number;
  zone: ZoneId;
}

export interface GateDesc {
  id: string;
  from: ZoneId;
  to: ZoneId;
  kind: 'main' | 'side';
  /** Blocking slab = nav region. */
  aabb: Aabb;
  tag: string;
  /** Centre of the doorway on the floor. */
  x: number;
  z: number;
}

export interface JumpPadDesc {
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Feet position where the arc lands. */
  tx: number;
  ty: number;
  tz: number;
  /** Height of the apex above the higher of the two ends. */
  apex: number;
  zone: ZoneId;
}

export interface HazardDesc {
  aabb: Aabb;
  kind: 'slag' | 'steam' | 'arc';
  dps: number;
  /** Seconds active / idle per cycle (0 idle = always on) and the offset of this hazard inside the cycle. */
  onSeconds: number;
  offSeconds: number;
  offset: number;
  /** Where its effect and sound come from. */
  fx: { x: number; y: number; z: number };
}

/** Cosmetic spark emitters (damaged conduits). */
export interface SparkDesc {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
}

/** Everything the level consists of. Pure data: collision, visuals, gameplay markers. */
export interface LevelData {
  solids: BoxDesc[];
  boxes: BoxVisual[];
  wedges: WedgeVisual[];
  cylinders: CylinderVisual[];
  rings: RingVisual[];
  signs: SignVisual[];
  lights: LightVisual[];
  instances: Record<InstanceKind, InstanceDesc[]>;
  spawns: SpawnDesc[];
  dropPads: DropPadDesc[];
  gates: GateDesc[];
  jumpPads: JumpPadDesc[];
  hazards: HazardDesc[];
  sparks: SparkDesc[];
  minimap: MinimapRect[];
  /** Bounds of the non-colliding set dressing (camera-path and clearance tests look at these too). */
  dressing: Aabb[];
  /** Nav regions that are never walkable (hazards). */
  navBlocked: Aabb[];
  /** Floor level per nav cell (row * MAP_COLS + col); NaN where no authored floor exists. */
  levels: Float32Array;
  /** Channel segments that hold slag (drawn by the slag shader). */
  slag: Aabb[];
}

export function surfaceOf(mat: MatKey): SurfaceType {
  switch (mat) {
    case 'grate':
      return 'grate';
    case 'glass':
      return 'glass';
    case 'hull':
    case 'deck':
    case 'spire':
    case 'trim':
    case 'hazard':
    case 'tank':
      return 'plating';
    default:
      return 'metal';
  }
}

export function zoneOfX(x: number): ZoneId {
  return x < BAND_WEST.mid ? 'deck' : x < BAND_EAST.mid ? 'refinery' : 'spire';
}

export function chunkOfX(x: number): number {
  return x < BAND_WEST.mid ? 0 : x < BAND_EAST.mid ? 1 : 2;
}
