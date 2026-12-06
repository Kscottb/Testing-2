/**
 * Leap ballistics: a jump that leaves the ground with a fixed horizontal speed and take-off speed and
 * lands exactly on a chosen point — gravity is what gets solved, so every leap has the same readable
 * arc whatever the height difference.
 */
import { clamp } from '../../core/math';
import type { Vec3Like } from '../../core/types';

export interface Leap {
  /** Start point. */
  x: number;
  y: number;
  z: number;
  /** Constant horizontal velocity in m/s. */
  vx: number;
  vz: number;
  /** Vertical take-off speed in m/s. */
  vy: number;
  /** Downward acceleration in m/s^2 (positive). */
  gravity: number;
  /** Flight time in seconds until the target height is reached again. */
  time: number;
}

export function makeLeap(): Leap {
  return { x: 0, y: 0, z: 0, vx: 0, vz: 0, vy: 0, gravity: 0, time: 0 };
}

/** Gravity never drops below this: a leap up onto a ledge gets a faster take-off instead of floating. */
export const LEAP_MIN_GRAVITY = 12;

/**
 * Solve the leap from `from` to `to`: flight time = horizontal distance / `speed`, clamped to
 * [minTime, maxTime] (so a short hop is not a blur and a long one not a glide); take-off speed `up`;
 * gravity such that the arc comes down on `to`. Writes and returns `out`.
 */
export function solveLeap(from: Vec3Like, to: Vec3Like, speed: number, up: number, minTime: number, maxTime: number, out: Leap): Leap {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  const time = clamp(distance / Math.max(speed, 1e-3), minTime, maxTime);
  out.x = from.x;
  out.y = from.y;
  out.z = from.z;
  out.vx = dx / time;
  out.vz = dz / time;
  out.time = time;
  // y(T) = y0 + vy T - g T^2 / 2 = y0 + dy  ->  g = 2 (vy T - dy) / T^2
  let vy = up;
  let gravity = (2 * (vy * time - dy)) / (time * time);
  if (gravity < LEAP_MIN_GRAVITY) {
    gravity = LEAP_MIN_GRAVITY;
    vy = (dy + 0.5 * gravity * time * time) / time;
  }
  out.vy = vy;
  out.gravity = gravity;
  return out;
}

/** Height of the leap `t` seconds after take-off. */
export function leapHeight(leap: Readonly<Leap>, t: number): number {
  return leap.y + leap.vy * t - 0.5 * leap.gravity * t * t;
}

/** Vertical speed of the leap `t` seconds after take-off (negative = falling). */
export function leapVerticalSpeed(leap: Readonly<Leap>, t: number): number {
  return leap.vy - leap.gravity * t;
}

/** Highest point of the arc above its start. */
export function leapApex(leap: Readonly<Leap>): number {
  return leap.vy > 0 ? (leap.vy * leap.vy) / (2 * leap.gravity) : 0;
}
