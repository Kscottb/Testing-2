/**
 * Cinematic cameras for the modes in which nobody plays: the menu path (CinematicShot curve), the
 * game-over pull-back + orbit and the victory orbit. Pure math on three.js value types; the render
 * system copies the resulting pose into ctx.camera.
 */
import * as THREE from 'three';
import { clamp01, lerp } from '../core/math';
import type { CinematicShot, Vec3Like } from '../core/types';

/** FOV of a path key that names none (CinematicShot.fov). */
export const DEFAULT_SHOT_FOV = 55;
/** Game over: seconds of the ease, pull-back distances, orbit speed (RenderSystem doc). */
export const DEATH_EASE_SECONDS = 2.5;
export const DEATH_BACK = 7;
export const DEATH_UP = 4;
export const DEATH_ORBIT_SPEED = 0.1;
export const DEATH_LOOK_HEIGHT = 1;
/** Victory orbit (RenderSystem doc). */
export const VICTORY_ORBIT_SPEED = 0.12;
export const VICTORY_RADIUS_FACTOR = 1.25;
export const VICTORY_HEIGHT_FACTOR = 0.8;
export const CINEMATIC_FOV = 55;
/** The camera keeps this far from whatever the pull-in ray hit. */
const PULL_MARGIN = 0.35;
const PULL_MIN = 0.8;
/** Shortest duration a segment or hold may have (guards a zero in the data). */
const MIN_SECONDS = 1e-3;

/** A camera pose produced by one of the cinematic cameras. */
export interface CameraPose {
  readonly position: THREE.Vector3;
  readonly target: THREE.Vector3;
  fov: number;
}

export function makeCameraPose(): CameraPose {
  return { position: new THREE.Vector3(), target: new THREE.Vector3(), fov: CINEMATIC_FOV };
}

interface Shot {
  /** Indices into the key list, in travel order. */
  readonly keys: readonly number[];
  readonly closed: boolean;
  /** Number of curve segments: keys for a closed loop, keys - 1 for an open shot, 0 for a hold. */
  readonly segments: number;
  readonly position: THREE.CatmullRomCurve3 | null;
  readonly target: THREE.CatmullRomCurve3 | null;
}

/**
 * The menu camera path: exactly the curve CinematicShot defines (centripetal Catmull-Rom per shot, linear
 * time per segment, hard cuts between shots).
 */
export class CinematicPath {
  private readonly keys: readonly CinematicShot[];
  private readonly shots: Shot[] = [];
  private shot = 0;
  private segment = 0;
  private u = 0;
  /** Shot / segment of key 0 (where the menu always starts). */
  private startShot = 0;
  private startSegment = 0;

  constructor(keys: readonly CinematicShot[]) {
    this.keys = keys;
    const n = keys.length;
    if (n === 0) return;
    const cuts: number[] = [];
    for (let i = 0; i < n; i++) if ((keys[i] as CinematicShot).cut === true) cuts.push(i);
    if (cuts.length === 0) {
      const all: number[] = [];
      for (let i = 0; i < n; i++) all.push(i);
      this.shots.push(this.makeShot(all, n > 1));
    } else {
      // A shot runs from the key after one cut key up to and including the next cut key (it may wrap).
      for (let c = 0; c < cuts.length; c++) {
        const first = ((cuts[(c + cuts.length - 1) % cuts.length] as number) + 1) % n;
        const last = cuts[c] as number;
        const list: number[] = [];
        for (let i = first, guard = 0; guard < n; i = (i + 1) % n, guard++) {
          list.push(i);
          if (i === last) break;
        }
        this.shots.push(this.makeShot(list, false));
      }
    }
    // Where key 0 lives. A cut key is the END of its shot: starting on it means starting the next shot.
    for (let s = 0; s < this.shots.length; s++) {
      const shot = this.shots[s] as Shot;
      const at = shot.keys.indexOf(0);
      if (at < 0) continue;
      if (!shot.closed && shot.segments > 0 && at === shot.keys.length - 1) {
        this.startShot = (s + 1) % this.shots.length;
        this.startSegment = 0;
      } else {
        this.startShot = s;
        this.startSegment = at;
      }
      break;
    }
    this.restart();
  }

  /** False for an empty key list: there is nothing to follow. */
  get valid(): boolean {
    return this.shots.length > 0;
  }

  /** Back to key 0 (every time the menu is entered). */
  restart(): void {
    this.shot = this.startShot;
    this.segment = this.startSegment;
    this.u = 0;
  }

  /** Travel `dt` seconds along the path. */
  advance(dt: number): void {
    if (!this.valid || !(dt > 0)) return;
    let left = dt;
    // Bounded: a path of zero-length segments must not spin forever.
    for (let guard = 0; guard < 64 && left > 0; guard++) {
      const shot = this.shots[this.shot] as Shot;
      const seconds = this.segmentSeconds(shot, this.segment);
      const need = (1 - this.u) * seconds;
      if (left < need) {
        this.u += left / seconds;
        return;
      }
      left -= need;
      this.u = 0;
      if (shot.segments === 0) {
        // End of a hold.
        this.nextShot();
      } else if (shot.closed) {
        this.segment = (this.segment + 1) % shot.segments;
      } else if (this.segment + 1 >= shot.segments) {
        // Reached the cut key: jump to the next shot at once.
        this.nextShot();
      } else {
        this.segment++;
      }
    }
  }

  /** Write the pose at the current position of the path. Returns `out`. */
  sample(out: CameraPose): CameraPose {
    if (!this.valid) return out;
    const shot = this.shots[this.shot] as Shot;
    const a = this.keys[shot.keys[this.segment] as number] as CinematicShot;
    if (shot.segments === 0 || !shot.position || !shot.target) {
      out.position.copy(a.position);
      out.target.copy(a.target);
      out.fov = a.fov ?? DEFAULT_SHOT_FOV;
      return out;
    }
    const nextIndex = shot.closed ? (this.segment + 1) % shot.keys.length : this.segment + 1;
    const b = this.keys[shot.keys[nextIndex] as number] as CinematicShot;
    const t = Math.min(1, (this.segment + this.u) / shot.segments);
    shot.position.getPoint(t, out.position);
    shot.target.getPoint(t, out.target);
    out.fov = lerp(a.fov ?? DEFAULT_SHOT_FOV, b.fov ?? DEFAULT_SHOT_FOV, this.u);
    return out;
  }

  private nextShot(): void {
    this.shot = (this.shot + 1) % this.shots.length;
    this.segment = 0;
    this.u = 0;
  }

  private segmentSeconds(shot: Shot, segment: number): number {
    const key = this.keys[shot.keys[segment] as number] as CinematicShot;
    const seconds = Number.isFinite(key.seconds) ? key.seconds : 0;
    return Math.max(MIN_SECONDS, seconds);
  }

  private makeShot(list: number[], closed: boolean): Shot {
    if (list.length < 2) return { keys: list, closed: false, segments: 0, position: null, target: null };
    const positions = list.map((i) => (this.keys[i] as CinematicShot).position.clone());
    const targets = list.map((i) => (this.keys[i] as CinematicShot).target.clone());
    return {
      keys: list,
      closed,
      segments: closed ? list.length : list.length - 1,
      position: new THREE.CatmullRomCurve3(positions, closed, 'centripetal'),
      target: new THREE.CatmullRomCurve3(targets, closed, 'centripetal'),
    };
  }
}

/** How far a camera may sit from `from` along the unit vector `dir` when it wants `distance` (collision pull-in). */
export type PullIn = (from: THREE.Vector3, dir: THREE.Vector3, distance: number) => number;

function easeInOut(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * Game over: ease from the pose at the mode change to DEATH_BACK behind and DEATH_UP above the player,
 * then orbit, always looking at player + (0, DEATH_LOOK_HEIGHT, 0).
 */
export class DeathCamera {
  private readonly startPosition = new THREE.Vector3();
  private readonly startQuaternion = new THREE.Quaternion();
  private readonly lookQuaternion = new THREE.Quaternion();
  private readonly focus = new THREE.Vector3();
  private readonly orbit = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private startFov = CINEMATIC_FOV;
  private angle = 0;
  private time = 0;
  /** Smoothed length of the boom (pulled in at once, released slowly). */
  private boom = Math.hypot(DEATH_BACK, DEATH_UP - DEATH_LOOK_HEIGHT);

  /** Remember the pose the ease starts from; `yaw` is the player's view yaw ("behind" is derived from it). */
  begin(position: Vec3Like, quaternion: THREE.Quaternion, fov: number, yaw: number): void {
    this.startPosition.set(position.x, position.y, position.z);
    this.startQuaternion.copy(quaternion);
    this.startFov = Number.isFinite(fov) && fov > 1 ? fov : CINEMATIC_FOV;
    this.angle = Number.isFinite(yaw) ? yaw : 0;
    this.time = 0;
    this.boom = Math.hypot(DEATH_BACK, DEATH_UP - DEATH_LOOK_HEIGHT);
  }

  /**
   * Advance by `dt` and write the camera transform. `outQuaternion` receives the orientation (the ease
   * turns the start orientation into the look-at one). Returns the vertical FOV.
   */
  update(
    dt: number,
    player: Vec3Like,
    pull: PullIn,
    outPosition: THREE.Vector3,
    outQuaternion: THREE.Quaternion,
  ): number {
    const step = dt > 0 ? dt : 0;
    this.time += step;
    const e = easeInOut(this.time / DEATH_EASE_SECONDS);
    // The orbit starts when the ease is over and runs up to speed over half a second.
    const orbiting = this.time - DEATH_EASE_SECONDS;
    if (orbiting > 0) this.angle += DEATH_ORBIT_SPEED * step * clamp01(orbiting / 0.5);

    this.focus.set(player.x, player.y + DEATH_LOOK_HEIGHT, player.z);
    // Behind the view direction: forward(yaw) = (-sin, 0, -cos).
    this.orbit.set(
      player.x + Math.sin(this.angle) * DEATH_BACK,
      player.y + DEATH_UP,
      player.z + Math.cos(this.angle) * DEATH_BACK,
    );
    this.dir.subVectors(this.orbit, this.focus);
    const want = this.dir.length();
    if (want > 1e-4) this.dir.multiplyScalar(1 / want);
    else this.dir.set(0, 1, 0);
    const free = Math.max(PULL_MIN, Math.min(want, pull(this.focus, this.dir, want) - PULL_MARGIN));
    // In at once (never inside a wall), out slowly (no pumping when the orbit passes a pillar).
    this.boom = free < this.boom ? free : Math.min(free, this.boom + 4 * step);
    this.orbit.copy(this.focus).addScaledVector(this.dir, this.boom);

    outPosition.lerpVectors(this.startPosition, this.orbit, e);
    this.matrix.lookAt(this.orbit, this.focus, THREE.Object3D.DEFAULT_UP);
    this.lookQuaternion.setFromRotationMatrix(this.matrix);
    outQuaternion.slerpQuaternions(this.startQuaternion, this.lookQuaternion, e);
    return lerp(this.startFov, CINEMATIC_FOV, e);
  }
}

/** Victory: orbit the boss arena on the ring the world keeps clear, looking at its centre. */
export class VictoryCamera {
  private angle = 0;

  /** Start the orbit on the side of the arena the camera is on right now. */
  begin(camera: Vec3Like, center: Vec3Like): void {
    const dx = camera.x - center.x;
    const dz = camera.z - center.z;
    this.angle = Number.isFinite(dx) && Number.isFinite(dz) && dx * dx + dz * dz > 1e-6 ? Math.atan2(dx, dz) : 0;
  }

  /** Advance by `dt` and write the pose. Returns `out`. */
  update(dt: number, center: Vec3Like, radius: number, hoverHeight: number, out: CameraPose): CameraPose {
    if (dt > 0) this.angle += VICTORY_ORBIT_SPEED * dt;
    const r = radius * VICTORY_RADIUS_FACTOR;
    out.position.set(
      center.x + Math.sin(this.angle) * r,
      center.y + hoverHeight * VICTORY_HEIGHT_FACTOR,
      center.z + Math.cos(this.angle) * r,
    );
    out.target.set(center.x, center.y, center.z);
    out.fov = CINEMATIC_FOV;
    return out;
  }
}

/**
 * Slow handheld drift for the menu camera: a few centimetres of position and a hint of aim wander.
 * The world only guarantees a 1 m tube around the path, so the position offset stays below 0.12 m.
 */
export function handheldDrift(time: number, position: THREE.Vector3, target: THREE.Vector3): void {
  position.x += 0.045 * Math.sin(time * 0.37) + 0.025 * Math.sin(time * 0.91 + 1.3);
  position.y += 0.035 * Math.sin(time * 0.53 + 0.7) + 0.02 * Math.sin(time * 1.13 + 2.1);
  position.z += 0.045 * Math.sin(time * 0.43 + 2.4) + 0.025 * Math.sin(time * 0.79 + 0.4);
  target.x += 0.18 * Math.sin(time * 0.29 + 0.5);
  target.y += 0.12 * Math.sin(time * 0.41 + 1.9);
  target.z += 0.18 * Math.sin(time * 0.33 + 3.1);
}
