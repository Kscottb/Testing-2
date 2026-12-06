/**
 * Aiming maths for ranged kinds: where to shoot so that a projectile of finite speed meets a moving
 * target, and how to miss by a controlled amount. Kinds aim at ctx.player.center (the middle of the
 * body), never at the eye, which sails over a sliding player.
 */
import * as THREE from 'three';
import { clamp, TAU } from '../../core/math';
import type { Rng, Vec3Like } from '../../core/types';

const side = new THREE.Vector3();
const up = new THREE.Vector3();

/**
 * Seconds until a shot of `speed` m/s fired now from `origin` meets a target at `target` moving with
 * constant `velocity`. Falls back to the plain flight time when no intercept exists (target faster than
 * the shot and running away). Always within [0, maxSeconds].
 */
export function interceptTime(origin: Vec3Like, target: Vec3Like, velocity: Vec3Like, speed: number, maxSeconds: number): number {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!(speed > 0)) return 0;
  const plain = distance / speed;
  const a = velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z - speed * speed;
  const b = 2 * (dx * velocity.x + dy * velocity.y + dz * velocity.z);
  const c = distance * distance;
  let t = plain;
  if (Math.abs(a) < 1e-6) {
    if (b < -1e-6) t = -c / b;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const root = Math.sqrt(disc);
      const t1 = (-b - root) / (2 * a);
      const t2 = (-b + root) / (2 * a);
      const lo = Math.min(t1, t2);
      const hi = Math.max(t1, t2);
      if (lo > 0) t = lo;
      else if (hi > 0) t = hi;
    }
  }
  return clamp(Number.isFinite(t) ? t : plain, 0, maxSeconds);
}

/**
 * The point to shoot at: `target` moved along `velocity` for `lead` (0..1) of the intercept time.
 * lead 1 = a perfect shot at a target that keeps its course, 0 = no lead at all. Writes `out`.
 */
export function leadPoint(
  origin: Vec3Like,
  target: Vec3Like,
  velocity: Vec3Like,
  speed: number,
  lead: number,
  maxSeconds: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const t = interceptTime(origin, target, velocity, speed, maxSeconds) * lead;
  return out.set(target.x + velocity.x * t, target.y + velocity.y * t, target.z + velocity.z * t);
}

/**
 * Angular error that grows with distance: `base` radians at `reference` metres, half of it point blank,
 * at most 2.5 times as much far away. Close shots are honest, long ones scatter.
 */
export function errorAtDistance(base: number, distance: number, reference: number): number {
  return base * clamp(0.5 + (0.5 * distance) / Math.max(reference, 1e-3), 0.5, 2.5);
}

/**
 * Tilt the unit vector `dir` by a random angle within a cone of half-angle `angle` (uniform over the
 * disc, so most shots land near the edge of the error as much as near the centre). In place; returns it.
 */
export function scatter(dir: THREE.Vector3, angle: number, rng: Rng): THREE.Vector3 {
  if (!(angle > 0)) return dir;
  // Any vector not parallel to dir gives a basis of the plane across it.
  if (Math.abs(dir.y) < 0.99) side.set(0, 1, 0);
  else side.set(1, 0, 0);
  side.cross(dir).normalize();
  up.crossVectors(dir, side);
  const radius = Math.tan(angle) * Math.sqrt(rng.next());
  const turn = rng.next() * TAU;
  dir.addScaledVector(side, Math.cos(turn) * radius).addScaledVector(up, Math.sin(turn) * radius);
  return dir.normalize();
}
