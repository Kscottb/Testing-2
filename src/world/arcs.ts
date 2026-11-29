/**
 * Jump-pad ballistics. Arcs are solved for PLAYER.GRAVITY with zero air control, exactly what
 * PlayerSystem.launch promises to fly.
 */
import { PLAYER } from '../core/constants';
import type { Vec3Like } from '../core/types';

export interface PadArc {
  /** Launch velocity. */
  vx: number;
  vy: number;
  vz: number;
  /** Seconds in the air. */
  time: number;
}

/**
 * Launch velocity that takes a body from `from` to `to` over an apex `apex` metres above the higher of
 * the two points.
 */
export function solvePadArc(from: Vec3Like, to: Vec3Like, apex: number, gravity: number = PLAYER.GRAVITY): PadArc {
  const top = Math.max(from.y, to.y) + Math.max(0.1, apex);
  const vy = Math.sqrt(2 * gravity * (top - from.y));
  const time = vy / gravity + Math.sqrt((2 * (top - to.y)) / gravity);
  return { vx: (to.x - from.x) / time, vy, vz: (to.z - from.z) / time, time };
}

/** Feet position on the arc `t` seconds after the launch, written into `out`. */
export function sampleArc<T extends Vec3Like>(from: Vec3Like, arc: PadArc, t: number, out: T, gravity: number = PLAYER.GRAVITY): T {
  out.x = from.x + arc.vx * t;
  out.y = from.y + arc.vy * t - 0.5 * gravity * t * t;
  out.z = from.z + arc.vz * t;
  return out;
}
