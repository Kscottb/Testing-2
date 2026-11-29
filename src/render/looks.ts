/**
 * The look of each time of day: the lighting baseline of data/timeOfDay.ts plus everything only render
 * draws (sky colours, exposure, bloom, grade, stars / ring / vortex amounts).
 * A look is a flat Float32Array so that two of them blend without allocating; colours are stored in
 * linear working space.
 */
import * as THREE from 'three';
import { TIME_OF_DAY_IDS } from '../core/constants';
import { DEG2RAD, clamp01 } from '../core/math';
import type { TimeOfDayDef, TimeOfDayId } from '../core/types';
import { TIME_OF_DAY } from '../data/timeOfDay';

/** Field offsets inside a look (colours and directions take three slots). */
export const L = {
  /** Unit vector toward the key light (the "sun" of TimeOfDayDef). */
  SUN_DIR: 0,
  SUN_COLOR: 3,
  SUN_INTENSITY: 6,
  HEMI_SKY: 7,
  HEMI_GROUND: 10,
  HEMI_INTENSITY: 13,
  FOG_COLOR: 14,
  FOG_DENSITY: 17,
  STORM: 18,
  NIGHT: 19,
  /** Scene exposure before the tone map. */
  EXPOSURE: 20,
  BLOOM: 21,
  CONTRAST: 22,
  SATURATION: 23,
  /** White balance (multiplied in scene-linear). */
  TINT: 24,
  /** Multiplied into the shadows only (split toning). */
  SHADOW_TINT: 27,
  /** Strength of the decorative vignette (only drawn with film effects). */
  VIGNETTE: 30,
  ZENITH: 31,
  /** Sky colour about 25 degrees above the horizon. */
  MID: 34,
  /** Colour of the glow around the light source and along the horizon under it. */
  GLOW: 37,
  SEA_LIT: 40,
  SEA_SHADE: 43,
  CLOUD_LIT: 46,
  CLOUD_SHADE: 49,
  /** Unit vector toward the real star: lights the ring arc and the moons (may be below the horizon). */
  STAR_DIR: 52,
  /** Brightness of the visible disc (0 = no disc, e.g. under the storm deck). */
  SUN_DISC: 55,
  /** 0..1: the disc is covered and wears a corona. */
  ECLIPSE: 56,
  STARS: 57,
  RING: 58,
  RING_COLOR: 59,
  MOONS: 62,
  /** Height multiplier of the cloud banks around the horizon. */
  COVER: 63,
  /** Coverage of the high cloud deck, 0..1. */
  OVERCAST: 64,
  /** 0..1: the storm vortex above the boss arena. */
  VORTEX: 65,
  /** scene.environmentIntensity. */
  ENV: 66,
  /** Colour of the disc and of its corona. */
  DISC_COLOR: 67,
  COUNT: 70,
} as const;

export type Look = Float32Array;

/** Everything of a look that is not in TimeOfDayDef. Colours are sRGB hex. */
interface SkyLook {
  exposure: number;
  bloom: number;
  contrast: number;
  saturation: number;
  tint: readonly [number, number, number];
  shadowTint: readonly [number, number, number];
  vignette: number;
  zenith: number;
  mid: number;
  glow: number;
  seaLit: number;
  seaShade: number;
  cloudLit: number;
  cloudShade: number;
  /** Elevation / azimuth of the real star in degrees (same convention as the sun of TimeOfDayDef). */
  starElevation: number;
  starAzimuth: number;
  sunDisc: number;
  eclipse: number;
  stars: number;
  ring: number;
  ringColor: number;
  moons: number;
  cover: number;
  overcast: number;
  vortex: number;
  env: number;
  discColor: number;
}

const SKY_LOOKS: Readonly<Record<TimeOfDayId, SkyLook>> = {
  dusk: {
    exposure: 1.12,
    bloom: 0.85,
    contrast: 1.07,
    saturation: 1.06,
    tint: [1.03, 1.0, 0.95],
    shadowTint: [0.84, 1.0, 1.08],
    vignette: 0.3,
    zenith: 0x13324a,
    mid: 0x588592,
    glow: 0xffa45c,
    seaLit: 0xf0b488,
    seaShade: 0x46667a,
    cloudLit: 0xffcda0,
    cloudShade: 0x4a5c6c,
    starElevation: 21,
    starAzimuth: 250,
    sunDisc: 1,
    eclipse: 0,
    stars: 0.04,
    ring: 1,
    ringColor: 0xffe2c4,
    moons: 0.9,
    cover: 1,
    overcast: 0.3,
    vortex: 0,
    env: 1,
    discColor: 0xffc890,
  },
  twilight: {
    exposure: 1.4,
    bloom: 0.95,
    contrast: 1.08,
    saturation: 1.08,
    tint: [1.0, 0.97, 1.05],
    shadowTint: [0.88, 0.94, 1.12],
    vignette: 0.34,
    zenith: 0x080b28,
    mid: 0x2a2c6c,
    glow: 0xff7a9c,
    seaLit: 0xa56cae,
    seaShade: 0x1c2140,
    cloudLit: 0xe293c4,
    cloudShade: 0x27284e,
    starElevation: 11,
    starAzimuth: 262,
    sunDisc: 0.85,
    eclipse: 0,
    stars: 0.55,
    ring: 1,
    ringColor: 0xf2cfee,
    moons: 1,
    cover: 1.1,
    overcast: 0.38,
    vortex: 0,
    env: 1,
    discColor: 0xff9ac0,
  },
  stormnight: {
    exposure: 1.7,
    bloom: 1.05,
    contrast: 1.1,
    saturation: 1.0,
    tint: [0.96, 1.0, 1.06],
    shadowTint: [0.82, 0.98, 1.16],
    vignette: 0.4,
    zenith: 0x03060c,
    mid: 0x0a121e,
    glow: 0x33486a,
    seaLit: 0x2c4058,
    seaShade: 0x05090f,
    cloudLit: 0x42566e,
    cloudShade: 0x070b13,
    starElevation: -24,
    starAzimuth: 268,
    sunDisc: 0,
    eclipse: 0,
    stars: 0.5,
    ring: 0.6,
    ringColor: 0xb9c8ec,
    moons: 0.7,
    cover: 1.3,
    overcast: 0.88,
    vortex: 0,
    env: 1.1,
    discColor: 0x8fa6d8,
  },
  eclipse: {
    exposure: 1.4,
    bloom: 1.1,
    contrast: 1.12,
    saturation: 1.04,
    tint: [1.04, 0.97, 1.0],
    shadowTint: [0.9, 0.9, 1.1],
    vignette: 0.42,
    zenith: 0x080208,
    mid: 0x1b0716,
    glow: 0xff3a70,
    seaLit: 0x5c1a3a,
    seaShade: 0x0a030a,
    cloudLit: 0x521a36,
    cloudShade: 0x0e0410,
    starElevation: 50,
    starAzimuth: 90,
    sunDisc: 1,
    eclipse: 1,
    stars: 0.3,
    ring: 0.4,
    ringColor: 0xff8aa8,
    moons: 0.35,
    cover: 1.25,
    overcast: 0.62,
    vortex: 1,
    env: 1.1,
    discColor: 0xff5a90,
  },
};

const color = new THREE.Color();

/** Direction for an elevation / azimuth in degrees (azimuth 0 = -Z, 90 = +X), written at `offset`. */
export function writeDirection(out: Float32Array, offset: number, elevation: number, azimuth: number): void {
  const el = elevation * DEG2RAD;
  const az = azimuth * DEG2RAD;
  out[offset] = Math.sin(az) * Math.cos(el);
  out[offset + 1] = Math.sin(el);
  out[offset + 2] = -Math.cos(az) * Math.cos(el);
}

function writeHex(out: Float32Array, offset: number, hex: number): void {
  color.setHex(hex);
  out[offset] = color.r;
  out[offset + 1] = color.g;
  out[offset + 2] = color.b;
}

function write3(out: Float32Array, offset: number, v: readonly [number, number, number]): void {
  out[offset] = v[0];
  out[offset + 1] = v[1];
  out[offset + 2] = v[2];
}

/** Build the look of one time of day from its table row. */
export function makeLook(def: TimeOfDayDef, sky: SkyLook = SKY_LOOKS[def.id]): Look {
  const out = new Float32Array(L.COUNT);
  writeDirection(out, L.SUN_DIR, def.sunElevation, def.sunAzimuth);
  writeHex(out, L.SUN_COLOR, def.sunColor);
  out[L.SUN_INTENSITY] = def.sunIntensity;
  writeHex(out, L.HEMI_SKY, def.ambientSky);
  writeHex(out, L.HEMI_GROUND, def.ambientGround);
  out[L.HEMI_INTENSITY] = def.ambientIntensity;
  writeHex(out, L.FOG_COLOR, def.fogColor);
  out[L.FOG_DENSITY] = def.fogDensity;
  out[L.STORM] = clamp01(def.storm);
  out[L.NIGHT] = clamp01(def.night);
  out[L.EXPOSURE] = sky.exposure;
  out[L.BLOOM] = sky.bloom;
  out[L.CONTRAST] = sky.contrast;
  out[L.SATURATION] = sky.saturation;
  write3(out, L.TINT, sky.tint);
  write3(out, L.SHADOW_TINT, sky.shadowTint);
  out[L.VIGNETTE] = sky.vignette;
  writeHex(out, L.ZENITH, sky.zenith);
  writeHex(out, L.MID, sky.mid);
  writeHex(out, L.GLOW, sky.glow);
  writeHex(out, L.SEA_LIT, sky.seaLit);
  writeHex(out, L.SEA_SHADE, sky.seaShade);
  writeHex(out, L.CLOUD_LIT, sky.cloudLit);
  writeHex(out, L.CLOUD_SHADE, sky.cloudShade);
  writeDirection(out, L.STAR_DIR, sky.starElevation, sky.starAzimuth);
  out[L.SUN_DISC] = sky.sunDisc;
  out[L.ECLIPSE] = sky.eclipse;
  out[L.STARS] = sky.stars;
  out[L.RING] = sky.ring;
  writeHex(out, L.RING_COLOR, sky.ringColor);
  out[L.MOONS] = sky.moons;
  out[L.COVER] = sky.cover;
  out[L.OVERCAST] = sky.overcast;
  out[L.VORTEX] = sky.vortex;
  out[L.ENV] = sky.env;
  writeHex(out, L.DISC_COLOR, sky.discColor);
  return out;
}

/** The four keyframes. */
export const LOOKS: Readonly<Record<TimeOfDayId, Look>> = (() => {
  const out = {} as Record<TimeOfDayId, Look>;
  for (const id of TIME_OF_DAY_IDS) out[id] = makeLook(TIME_OF_DAY[id]);
  return out;
})();

/** Spherical interpolation of the unit vector at `offset` (falls back to a or b for degenerate input). */
function slerpAt(out: Float32Array, a: Float32Array, b: Float32Array, offset: number, weights: BlendWeights, direction: boolean): void {
  const raw = direction ? weights.directionK : weights.k;
  const k = raw < 0 ? 0 : raw > 1 ? 1 : raw;
  const ax = a[offset] as number;
  const ay = a[offset + 1] as number;
  const az = a[offset + 2] as number;
  const bx = b[offset] as number;
  const by = b[offset + 1] as number;
  const bz = b[offset + 2] as number;
  const dot = Math.min(1, Math.max(-1, ax * bx + ay * by + az * bz));
  const angle = Math.acos(dot);
  let wa = 1 - k;
  let wb = k;
  // Nearly parallel: plain lerp is exact enough. Nearly opposite: the lerp below still gives a direction
  // unless it cancels to zero, which the length guard catches.
  if (angle > 1e-3 && angle < Math.PI - 1e-3) {
    const s = Math.sin(angle);
    wa = Math.sin((1 - k) * angle) / s;
    wb = Math.sin(k * angle) / s;
  }
  let x = ax * wa + bx * wb;
  let y = ay * wa + by * wb;
  let z = az * wa + bz * wb;
  // (Math.hypot would box its arguments on every call.)
  const len = Math.sqrt(x * x + y * y + z * z);
  if (!(len > 1e-5)) {
    const pick = k < 0.5 ? a : b;
    x = pick[offset] as number;
    y = pick[offset + 1] as number;
    z = pick[offset + 2] as number;
  } else {
    x /= len;
    y /= len;
    z /= len;
  }
  out[offset] = x;
  out[offset + 1] = y;
  out[offset + 2] = z;
}

/** True when the key-light directions of two looks are further apart than `angle` radians. */
export function sunsFurtherApart(a: Look, b: Look, angle: number): boolean {
  return sunAngleBetween(a, b) > angle;
}

/** Angle in radians between the key-light directions of two looks. */
export function sunAngleBetween(a: Look, b: Look): number {
  const o = L.SUN_DIR;
  const dot =
    (a[o] as number) * (b[o] as number) +
    (a[o + 1] as number) * (b[o + 1] as number) +
    (a[o + 2] as number) * (b[o + 2] as number);
  return Math.acos(Math.min(1, Math.max(-1, dot)));
}

/** Blend weights 0..1: `k` for everything, `directionK` for the key-light direction. */
export interface BlendWeights {
  k: number;
  directionK: number;
}

/**
 * out = a blended toward b by k (0..1): numbers and colours linearly, the two directions on the sphere.
 * `directionK` lets the caller move the light on its own curve (see TimeOfDayBlend). `out` may be a or b.
 */
export function blendLooks(out: Look, a: Look, b: Look, k: number, directionK: number = k): Look {
  blendArgs.k = k;
  blendArgs.directionK = directionK;
  return blendLooksBy(out, a, b, blendArgs);
}

const blendArgs: BlendWeights = { k: 0.5, directionK: 0.5 };

/**
 * blendLooks with the weights handed over in fields: the per-frame caller passes no bare fractional
 * number (an argument of a call the engine does not inline is boxed).
 */
export function blendLooksBy(out: Look, a: Look, b: Look, weights: BlendWeights): Look {
  const k = weights.k;
  const t = k < 0 ? 0 : k > 1 ? 1 : k;
  // Directions first: they read a and b before the linear pass may overwrite an aliased `out`.
  const sx = out === a || out === b ? scratchDirs : out;
  slerpAt(sx, a, b, L.SUN_DIR, weights, true);
  slerpAt(sx, a, b, L.STAR_DIR, weights, false);
  const s0 = sx[L.SUN_DIR] as number;
  const s1 = sx[L.SUN_DIR + 1] as number;
  const s2 = sx[L.SUN_DIR + 2] as number;
  const r0 = sx[L.STAR_DIR] as number;
  const r1 = sx[L.STAR_DIR + 1] as number;
  const r2 = sx[L.STAR_DIR + 2] as number;
  for (let i = 0; i < L.COUNT; i++) {
    const av = a[i] as number;
    out[i] = av + ((b[i] as number) - av) * t;
  }
  out[L.SUN_DIR] = s0;
  out[L.SUN_DIR + 1] = s1;
  out[L.SUN_DIR + 2] = s2;
  out[L.STAR_DIR] = r0;
  out[L.STAR_DIR + 1] = r1;
  out[L.STAR_DIR + 2] = r2;
  return out;
}

const scratchDirs = new Float32Array(L.COUNT);
