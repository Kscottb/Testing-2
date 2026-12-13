/**
 * Direction maths of a shot: a basis around the aim, a uniformly sampled cone, the pellet pattern and
 * the melee cone test. Plain numbers in, unit vectors out; never a NaN.
 */
import { TAU, safeNormalize } from '../core/math';
import type { Rng, Vec3Like } from '../core/types';

/** Two unit vectors perpendicular to the unit vector `dir` (and to each other): "right" and "up" of the shot. */
export function basisFor(dir: Vec3Like, right: Vec3Like, up: Vec3Like): void {
  // right = dir x worldUp; straight up or down falls back to world X.
  right.x = -dir.z;
  right.y = 0;
  right.z = dir.x;
  safeNormalize(right, 1, 0, 0);
  // up = right x dir
  up.x = right.y * dir.z - right.z * dir.y;
  up.y = right.z * dir.x - right.x * dir.z;
  up.z = right.x * dir.y - right.y * dir.x;
  safeNormalize(up, 0, 1, 0);
}

/** `dir` tilted by `angle` radians toward the azimuth `phi` around it. Returns `out` (unit length). */
export function deflect<T extends Vec3Like>(
  dir: Vec3Like,
  right: Vec3Like,
  up: Vec3Like,
  angle: number,
  phi: number,
  out: T,
): T {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const rx = Math.cos(phi) * s;
  const ry = Math.sin(phi) * s;
  out.x = dir.x * c + right.x * rx + up.x * ry;
  out.y = dir.y * c + right.y * rx + up.y * ry;
  out.z = dir.z * c + right.z * rx + up.z * ry;
  safeNormalize(out, dir.x, dir.y, dir.z);
  return out;
}

/** A direction uniformly distributed over the disc of a cone of `halfAngle` radians around `dir`. */
export function sampleCone<T extends Vec3Like>(
  dir: Vec3Like,
  right: Vec3Like,
  up: Vec3Like,
  halfAngle: number,
  rng: Rng,
  out: T,
): T {
  if (!(halfAngle > 0)) {
    out.x = dir.x;
    out.y = dir.y;
    out.z = dir.z;
    return out;
  }
  return deflect(dir, right, up, halfAngle * Math.sqrt(rng.next()), rng.next() * TAU, out);
}

/** Polar offset of one pellet inside the pattern: `radius` as a fraction 0..1 of the cone, `phi` in radians. */
export interface PelletOffset {
  radius: number;
  phi: number;
}

/**
 * Pellet `index` of `count`: one near the centre, the rest on two staggered rings with a little jitter —
 * an even, readable pattern rather than nine random rays that may all miss or all pile up.
 */
export function pelletOffset(index: number, count: number, rng: Rng, out: PelletOffset): PelletOffset {
  if (index === 0 || count <= 1) {
    out.radius = 0.12 * rng.next();
    out.phi = rng.next() * TAU;
    return out;
  }
  const outer = Math.ceil((count - 1) * 0.6);
  const inner = count - 1 - outer;
  const i = index - 1;
  if (i < inner) {
    out.radius = 0.36 + 0.14 * rng.next();
    out.phi = ((i + 0.5 * rng.next()) / Math.max(1, inner)) * TAU;
  } else {
    out.radius = 0.72 + 0.28 * rng.next();
    out.phi = ((i - inner + 0.25 + 0.5 * rng.next()) / Math.max(1, outer)) * TAU;
  }
  return out;
}

/**
 * Is a sphere (centre at offset (dx, dy, dz) from the apex, radius `radius`) touched by the cone of
 * half-angle `coneAngle` and length `range` along the unit vector `dir`?
 */
export function sphereInCone(
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  dir: Vec3Like,
  coneAngle: number,
  range: number,
): boolean {
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!Number.isFinite(dist)) return false;
  if (dist - radius > range) return false;
  // The apex is inside the sphere: it is in reach whatever the direction.
  if (dist <= radius) return true;
  const along = (dx * dir.x + dy * dir.y + dz * dir.z) / dist;
  const angle = Math.acos(along < -1 ? -1 : along > 1 ? 1 : along);
  // The sphere widens the cone by the angle it subtends.
  return angle <= coneAngle + Math.asin(radius / dist);
}
