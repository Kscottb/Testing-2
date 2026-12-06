/**
 * Steering helpers for kinds: following the shared flow field with smoothing, turning with a rate
 * limit and changing velocity with an acceleration limit. Kinds decide WHERE to go with these and hand
 * the result to EnemySystem.moveGround / moveFlying, which own knockback, separation and the floor.
 */
import * as THREE from 'three';
import { angleDelta, approachAngle, dirToYaw } from '../../core/math';
import type { NavGrid, Vec3Like } from '../../core/types';

const flow = new THREE.Vector3();

/**
 * Follows the flow field toward the player with a smoothed heading. The raw flow direction may swing by
 * more than 90 degrees from one frame to the next at a corner; the heading turns after it at a bounded
 * rate instead, which rounds corners and keeps a pack from jittering.
 */
export class FlowFollower {
  /** Unit XZ heading (zero before the first sample). */
  readonly heading = new THREE.Vector3();
  /** The last sample found a way to the player. */
  reachable = false;
  private angle = 0;
  private primed = false;

  reset(): void {
    this.heading.set(0, 0, 0);
    this.reachable = false;
    this.angle = 0;
    this.primed = false;
  }

  /**
   * Sample the flow at `position` and turn the heading toward it by at most `turnRate` rad/s. Where the
   * grid knows no way (`reachable` false) the heading turns straight toward `fallback` — the integrator
   * keeps the unit on walkable ground either way. Returns the heading.
   */
  sample(nav: NavGrid, position: Vec3Like, fallback: Vec3Like, turnRate: number, dt: number): THREE.Vector3 {
    this.reachable = nav.sampleFlow(position, flow);
    if (!this.reachable) flow.set(fallback.x - position.x, 0, fallback.z - position.z);
    if (flow.x * flow.x + flow.z * flow.z < 1e-10) return this.heading;
    const wanted = Math.atan2(flow.x, flow.z);
    if (this.primed) {
      this.angle = approachAngle(this.angle, wanted, turnRate * dt);
    } else {
      this.angle = wanted;
      this.primed = true;
    }
    return this.heading.set(Math.sin(this.angle), 0, Math.cos(this.angle));
  }
}

/** Turn `yaw` toward the horizontal direction (dx, dz) by at most `rate * dt`; a zero direction keeps it. */
export function turnToward(yaw: number, dx: number, dz: number, rate: number, dt: number): number {
  if (dx * dx + dz * dz < 1e-8) return yaw;
  return approachAngle(yaw, dirToYaw(dx, dz), rate * dt);
}

/** Absolute angle in radians between `yaw` and the horizontal direction (dx, dz); 0 for a zero direction. */
export function facingError(yaw: number, dx: number, dz: number): number {
  if (dx * dx + dz * dz < 1e-8) return 0;
  return Math.abs(angleDelta(yaw, dirToYaw(dx, dz)));
}

/**
 * Change the XZ part of `velocity` toward (tx, tz) by at most `accel * dt` — the acceleration limit
 * that gives a machine weight. Y is left alone.
 */
export function accelerateXZ(velocity: THREE.Vector3, tx: number, tz: number, accel: number, dt: number): THREE.Vector3 {
  const dx = tx - velocity.x;
  const dz = tz - velocity.z;
  // Math.sqrt, not Math.hypot: hypot allocates on every call in V8, and this runs per actor per substep.
  const need = Math.sqrt(dx * dx + dz * dz);
  const step = accel * dt;
  if (need <= step || need < 1e-9) {
    velocity.x = tx;
    velocity.z = tz;
  } else {
    velocity.x += (dx / need) * step;
    velocity.z += (dz / need) * step;
  }
  return velocity;
}

/**
 * A stable pseudo-random number in [0, 1) from an entity id and a channel: per-actor variety (flank
 * side, speed, timer offsets) that needs no stored state and never disturbs the gameplay rng.
 */
export function hash01(id: number, channel = 0): number {
  let h = (Math.imul(id | 0, 0x9e3779b1) ^ Math.imul((channel + 1) | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
