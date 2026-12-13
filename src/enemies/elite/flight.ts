/**
 * Flight arithmetic of the wasp: the height it holds, the geometry of a strafing run and the fall of
 * its wreck. Pure functions, so the rules can be tested without a manager.
 */
import { clamp, lerp } from '../../core/math';

/**
 * The height (world y) a flyer holds over a floor at `floor`: its own share (0..1) of the hover band
 * [hoverMin, hoverMax], raised where its target stands high enough that it would otherwise look UP at
 * it — but never out of the band over the floor below.
 */
export function hoverHeight(floor: number, targetFeet: number, hoverMin: number, hoverMax: number, share: number): number {
  const own = floor + lerp(hoverMin, hoverMax, clamp(share, 0, 1));
  return clamp(Math.max(own, targetFeet + hoverMin), floor + hoverMin, floor + hoverMax);
}

/** Vertical speed in m/s that takes a flyer at `y` toward `wanted`: proportional, limited to `maxRate`. */
export function climbRate(y: number, wanted: number, gain: number, maxRate: number): number {
  return clamp((wanted - y) * gain, -maxRate, maxRate);
}

/**
 * Where bolt `index` of `count` is aimed along the run line, in metres relative to the target (negative
 * = short of it): the burst starts short and is walked up to the target and a little past it, so the
 * impacts stitch a line that can be seen coming and sidestepped.
 */
export function stitchOffset(index: number, count: number, length: number): number {
  if (count <= 1) return 0;
  return length * (clamp(index, 0, count - 1) / (count - 1) - 0.7);
}

/**
 * Seconds a body takes to fall `height` metres (>= 0) under `gravity` when it starts with the vertical
 * speed `vy` (m/s, up positive).
 */
export function fallSeconds(height: number, vy: number, gravity: number): number {
  if (!(gravity > 0)) return 0;
  const h = height > 0 ? height : 0;
  return (vy + Math.sqrt(vy * vy + 2 * gravity * h)) / gravity;
}
