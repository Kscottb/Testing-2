/**
 * Mortar ballistics of the bulwark: a shell that takes a fixed time to arrive (so its ground marker
 * always counts down the same way) and the point to lob it at so that it meets a moving target.
 */
import type { Vec3Like } from '../../core/types';

/**
 * Launch velocity that carries a shell under `gravity` (m/s^2, positive down) from `from` to `to` in
 * exactly `seconds`. Writes and returns `out`.
 */
export function lobVelocity<T extends Vec3Like>(from: Vec3Like, to: Vec3Like, seconds: number, gravity: number, out: T): T {
  const t = seconds > 1e-3 ? seconds : 1e-3;
  out.x = (to.x - from.x) / t;
  out.z = (to.z - from.z) / t;
  out.y = (to.y - from.y) / t + 0.5 * gravity * t;
  return out;
}

/**
 * Where on the ground a target standing at `position` and moving with `velocity` will be when a shell
 * with flight time `seconds` comes down: `lead` 1 anticipates the whole movement, 0 none. Only the
 * horizontal movement counts (a jump is not chased); y is the target's. Writes and returns `out`.
 */
export function leadGround<T extends Vec3Like>(position: Vec3Like, velocity: Vec3Like, seconds: number, lead: number, out: T): T {
  out.x = position.x + velocity.x * seconds * lead;
  out.y = position.y;
  out.z = position.z + velocity.z * seconds * lead;
  return out;
}
