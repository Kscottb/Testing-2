/**
 * A stepping gait for legged machines: every foot stands on a point of the WORLD and stays there while
 * the body moves over it; when it has fallen too far behind where it should stand it lifts, swings to a
 * point ahead of the body and comes down again — one foot at a time, the one that is worst off first.
 * The legs are then hung between hip and foot (limb.ts), so a planted foot never slides.
 *
 * The owner writes `rests` (where each foot would stand if the machine stood still, in world space,
 * on the floor) and `dt` before every update. The tuning lives in fields, not in arguments: fractions that cross
 * a call are boxed on the heap, and this runs for every legged machine on every substep.
 */
import * as THREE from 'three';

export interface Foot {
  /** Where the foot is right now (world). */
  readonly at: THREE.Vector3;
  /** The step in progress: where it lifted off and where it comes down. */
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
  /** Progress of the step in the air, 0..1; 1 = planted. */
  t: number;
}

export class Gait {
  readonly feet: Foot[] = [];
  /** World rest point of each foot: written by the owner before update(). */
  readonly rests: THREE.Vector3[] = [];
  /** A planted foot farther than this (metres, XZ) from its rest point steps. */
  threshold = 0.5;
  /** Seconds one step takes. */
  stepSeconds = 0.2;
  /** Height of the swing at its top. */
  lift = 0.3;
  /** A step lands this many seconds of the body's movement ahead of the rest point. */
  lead = 0.2;
  /** Seconds the next update() advances by: written by the owner (a field, not an argument, for the reason above). */
  dt = 0;
  /** Index of the foot that came down in the last update(), or -1. */
  landed = -1;
  /** Index of the foot in the air right now, or -1. */
  moving = -1;

  constructor(count: number) {
    for (let i = 0; i < count; i++) {
      this.feet.push({ at: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(), t: 1 });
      this.rests.push(new THREE.Vector3());
    }
  }

  /** Stand every foot on its rest point (a fresh spawn). */
  plant(): void {
    for (let i = 0; i < this.feet.length; i++) {
      const foot = this.feet[i] as Foot;
      const rest = this.rests[i] as THREE.Vector3;
      foot.at.copy(rest);
      foot.from.copy(rest);
      foot.to.copy(rest);
      foot.t = 1;
    }
    this.landed = -1;
    this.moving = -1;
  }

  /** Advance by `dt` seconds; `velocity` is the body's (the swing leads it). */
  update(velocity: THREE.Vector3): void {
    this.landed = -1;
    let moving = this.moving;
    if (moving < 0) {
      // Nobody in the air: the foot that is farthest from where it should stand goes next.
      let worst = this.threshold * this.threshold;
      for (let i = 0; i < this.feet.length; i++) {
        const at = (this.feet[i] as Foot).at;
        const rest = this.rests[i] as THREE.Vector3;
        const ex = at.x - rest.x;
        const ez = at.z - rest.z;
        const error = ex * ex + ez * ez;
        if (error > worst) {
          worst = error;
          moving = i;
        }
      }
      if (moving < 0) return;
      const foot = this.feet[moving] as Foot;
      const rest = this.rests[moving] as THREE.Vector3;
      foot.from.copy(foot.at);
      foot.to.set(rest.x + velocity.x * this.lead, rest.y, rest.z + velocity.z * this.lead);
      foot.t = 0;
      this.moving = moving;
    }
    const foot = this.feet[moving] as Foot;
    foot.t += this.dt / this.stepSeconds;
    if (foot.t >= 1) {
      foot.t = 1;
      foot.at.copy(foot.to);
      this.landed = moving;
      this.moving = -1;
      return;
    }
    // Ease out of the lift-off and into the landing; the height is a plain arc.
    const u = foot.t * foot.t * (3 - 2 * foot.t);
    foot.at.lerpVectors(foot.from, foot.to, u);
    foot.at.y += Math.sin(Math.PI * foot.t) * this.lift;
  }
}
