/**
 * The lancer's shot, as arithmetic: the timeline of a charge (track, lock, fire), the lag of the
 * tracking laser and the test of the beam against an upright body. Pure functions.
 */
import type { Vec3Like } from '../../core/types';

export type LockStage = 'track' | 'lock' | 'fire';

/**
 * Stage of a charge `time` seconds after it began: the laser tracks for `telegraph - lock` seconds,
 * holds still for the last `lock` seconds, and the beam fires at `telegraph`.
 */
export function lockStage(time: number, telegraph: number, lock: number): LockStage {
  if (time >= telegraph) return 'fire';
  return time >= telegraph - lock ? 'lock' : 'track';
}

/**
 * Move the tracked `point` toward `target` with the time constant `lag` (seconds): against a target
 * moving at v m/s it trails by about v * lag metres. In place.
 */
export function trackPoint(point: Vec3Like, target: Vec3Like, lag: number, dt: number): void {
  const k = lag > 1e-4 ? 1 - Math.exp(-dt / lag) : 1;
  point.x += (target.x - point.x) * k;
  point.y += (target.y - point.y) * k;
  point.z += (target.z - point.z) * k;
}

/**
 * Does a beam from `origin` along the unit vector `dir`, which the world stops after `reach` metres,
 * strike an upright body standing at `feet` (`height` tall)? The body is its vertical axis, and the
 * beam strikes when it passes within `radius` of it BEFORE the world stops it: a body whose nearest
 * point to the line lies beyond `reach` is behind cover. Returns the distance along the beam of its
 * closest approach, or -1 for a miss.
 */
export function beamHitsBody(origin: Vec3Like, dir: Vec3Like, reach: number, feet: Vec3Like, height: number, radius: number): number {
  if (!(reach > 0) || !(height > 0)) return -1;
  // Closest points of the ray P(t) = origin + dir t (t >= 0) and the axis Q(u) = feet + (0, u, 0), u in [0, height].
  const rx = origin.x - feet.x;
  const ry = origin.y - feet.y;
  const rz = origin.z - feet.z;
  const c = dir.x * rx + dir.y * ry + dir.z * rz;
  const b = dir.y;
  const denom = 1 - b * b;
  let t = denom > 1e-9 ? (b * ry - c) / denom : 0;
  if (t < 0) t = 0;
  let u = ry + b * t;
  if (u < 0) {
    u = 0;
    t = -c;
  } else if (u > height) {
    u = height;
    t = b * height - c;
  }
  if (t < 0) t = 0;
  const dx = rx + dir.x * t;
  const dy = ry + dir.y * t - u;
  const dz = rz + dir.z * t;
  if (dx * dx + dy * dy + dz * dz > radius * radius) return -1;
  return t <= reach ? t : -1;
}
