/**
 * The first-person camera rig: view angles with recoil, smoothed eye height (crouch, steps, landings),
 * head bob, strafe roll and slide tilt, FOV kicks and ADS zoom, trauma shake, the directional hit punch
 * and the death slump. It is the only writer of ctx.camera while the run is being played.
 *
 * Two layers are kept apart on purpose:
 *   - what the player aims with: base angles + recoil, eye position        -> `forward`, `eye`, aim ray
 *   - what is only seen: shake, hit punch, roll, bob roll, death slump     -> camera only
 */
import * as THREE from 'three';
import { COL, PLAYER } from '../core/constants';
import { makeRayHit } from '../core/make';
import { clamp, clamp01, damp, invLerp, lerp, TAU, yawPitchToDir } from '../core/math';
import type { GameContext } from '../core/types';
import type { Motor } from './motor';
import { CAMERA } from './tuning';

export interface CameraRig {
  /** Camera position without shake. */
  readonly eye: THREE.Vector3;
  /** Unit view direction: recoil in, shake out. */
  readonly forward: THREE.Vector3;
  /** View angles including recoil. */
  readonly yaw: number;
  readonly pitch: number;
  /** Yaw the movement input is relative to (the aim without recoil). */
  readonly moveYaw: number;
  /** Vertical FOV in degrees as written to ctx.camera. */
  readonly fov: number;
  /** Multiplier for look input (1 at the hip, 1 / zoom at full ADS). */
  readonly lookScale: number;
  /** Footfalls counted during the last update(). */
  readonly footfalls: number;
  /** 0..1 camera trauma. */
  readonly trauma: number;
  /** Apply a look delta in radians (already scaled). */
  look(yaw: number, pitch: number): void;
  /** Set the aim and drop any recoil. */
  setLook(yaw: number, pitch: number): void;
  addRecoil(pitch: number, yaw: number): void;
  /** Add camera trauma 0..1 (scaled by the screen-shake setting here). */
  addShake(trauma: number): void;
  /** Knock the view away from a hit: `angle` relative to the view (0 ahead, +PI/2 left), `known` false = no direction. */
  punch(angle: number, damage: number, known: boolean): void;
  /** Landing dip for a touchdown at `impactSpeed` m/s. */
  land(impactSpeed: number): void;
  /** The small push-off dip of a jump (stronger for a mid-air jump). */
  jump(double: boolean): void;
  /** FOV punch and roll kick of a dash; `side` is the dash direction along the view's right axis (-1..1). */
  dashKick(side: number): void;
  setAds(amount: number, zoom: number): void;
  /** Advance every spring and timer by `dt`, then write ctx.camera. */
  update(dt: number, alive: boolean, overclock: number, speedScale: number): void;
  /** Write ctx.camera from the current state (no time passes). */
  compose(): void;
  /** Forget the smoothing (after a teleport) and write ctx.camera. */
  snap(): void;
  /** Pristine rig looking along `yaw`. */
  reset(yaw: number): void;
}

interface Spring {
  x: number;
  v: number;
}

/** One axis of recoil: the offset applied to the view plus the part of the kick that is still on its way. */
interface Kick extends Spring {
  pending: number;
}

/** Exact step of a damped spring pulling toward 0 (frame-rate independent). `zeta` >= 1 is treated as critical. */
function stepSpring(s: Spring, omega: number, zeta: number, dt: number): void {
  if (!(dt > 0)) return;
  const x0 = s.x;
  const v0 = s.v;
  if (zeta >= 1) {
    const e = Math.exp(-omega * dt);
    const c = v0 + omega * x0;
    s.x = (x0 + c * dt) * e;
    s.v = (v0 - c * omega * dt) * e;
    return;
  }
  const a = zeta * omega;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const e = Math.exp(-a * dt);
  const cos = Math.cos(wd * dt);
  const sin = Math.sin(wd * dt);
  const c = (v0 + a * x0) / wd;
  s.x = e * (x0 * cos + c * sin);
  s.v = -a * s.x + e * wd * (c * cos - x0 * sin);
}

/** Smooth deterministic noise in about -1..1 (three detuned sines; no RNG, so runs are repeatable). */
function noise(t: number, seed: number): number {
  return (
    Math.sin(TAU * t + seed) * 0.5 +
    Math.sin(TAU * 0.61 * t + seed * 1.7 + 1.3) * 0.3 +
    Math.sin(TAU * 0.23 * t + seed * 2.9 + 4.1) * 0.2
  );
}

const UP = new THREE.Vector3(0, 1, 0);
const RECOIL_OMEGA = 2 / CAMERA.RECOIL_RECOVERY;
const CAMERA_PITCH_LIMIT = Math.PI / 2 - 0.005;

export function createCameraRig(ctx: GameContext, motor: Motor): CameraRig {
  const eye = new THREE.Vector3();
  const forward = new THREE.Vector3(0, 0, -1);
  const rayOrigin = new THREE.Vector3();
  const rayHit = makeRayHit();

  let baseYaw = 0;
  let basePitch = 0;
  let viewYaw = 0;
  let viewPitch = 0;

  const recoilPitch: Kick = { x: 0, v: 0, pending: 0 };
  const recoilYaw: Kick = { x: 0, v: 0, pending: 0 };
  let recoilHold = 0;

  let eyeHeight: number = PLAYER.EYE;
  /** Highest eye offset the ceiling above a crouched player allows. */
  let eyeCeiling = Infinity;
  /** Offset that hides the pop of a step-up / snap-down; a spring, so the eye's speed stays continuous on stairs. */
  const step: Spring = { x: 0, v: 0 };
  const dip: Spring = { x: 0, v: 0 };

  let stride = CAMERA.STRIDE_REST_PHASE;
  let bobAmount = 0;
  let restTime = 0;
  let footfalls = 0;

  let roll = 0;
  const punchRoll: Spring = { x: 0, v: 0 };
  const punchPitch: Spring = { x: 0, v: 0 };

  let fovKick = 0;
  let dashFov = 0;
  let overclockFov = 0;
  let fov: number = ctx.camera.fov;
  let ads = 0;
  let adsZoom = 1;

  let trauma = 0;
  let shakeTime = 0;
  let death = 0;

  const eyeTarget = (alive: boolean): number => {
    if (!alive) return CAMERA.DEATH_EYE;
    if (motor.sliding) return PLAYER.CROUCH_EYE - CAMERA.SLIDE_EYE_DROP;
    return motor.crouching ? PLAYER.CROUCH_EYE : PLAYER.EYE;
  };

  /** A crouched player may be under something low: keep the eye below it while the height eases. */
  const measureCeiling = (): void => {
    eyeCeiling = Infinity;
    if (motor.height >= PLAYER.HEIGHT - 0.01) return;
    const from = motor.height - 0.05;
    if (eyeHeight + step.x <= from - CAMERA.HEADROOM) return;
    rayOrigin.set(motor.position.x, motor.position.y + from, motor.position.z);
    if (ctx.collision.raycast(rayOrigin, UP, PLAYER.HEIGHT - from + 0.3, COL.PLAYER, rayHit)) {
      eyeCeiling = from + rayHit.distance - CAMERA.HEADROOM;
    }
  };

  /** View angles and direction from aim + recoil. */
  const aim = (): void => {
    viewYaw = baseYaw + recoilYaw.x;
    viewPitch = clamp(basePitch + recoilPitch.x, -CAMERA.PITCH_LIMIT, CAMERA.PITCH_LIMIT);
    yawPitchToDir(viewYaw, viewPitch, forward);
  };

  const compose = (): void => {
    const cam = ctx.camera;
    aim();

    // Right axis of the view: (cos yaw, 0, -sin yaw).
    const rx = Math.cos(viewYaw);
    const rz = -Math.sin(viewYaw);
    const swing = Math.sin(Math.PI * stride);
    const bobX = CAMERA.BOB_X * bobAmount * swing;
    // One dip per step, lowest at the footfall.
    const bobY = -CAMERA.BOB_Y * bobAmount * Math.cos(TAU * stride);
    const feet = motor.position;
    const offset = clamp(eyeHeight + step.x + dip.x + bobY, 0.2, Math.max(0.2, eyeCeiling));
    eye.set(feet.x + rx * bobX, feet.y + offset, feet.z + rz * bobX);

    const shake = trauma * trauma;
    let shakeYaw = 0;
    let shakePitch = 0;
    let shakeRoll = 0;
    let shakeX = 0;
    let shakeY = 0;
    if (shake > 1e-5) {
      const t = shakeTime * CAMERA.SHAKE_FREQ;
      shakeYaw = CAMERA.SHAKE_YAW * shake * noise(t, 0.0);
      shakePitch = CAMERA.SHAKE_PITCH * shake * noise(t, 11.3);
      shakeRoll = CAMERA.SHAKE_ROLL * shake * noise(t, 23.9);
      shakeX = CAMERA.SHAKE_OFFSET * shake * noise(t, 37.1);
      shakeY = CAMERA.SHAKE_OFFSET * shake * noise(t, 51.7);
    }

    cam.position.set(eye.x + rx * shakeX, eye.y + shakeY, eye.z + rz * shakeX);
    cam.rotation.set(
      clamp(viewPitch + shakePitch + punchPitch.x + CAMERA.DEATH_PITCH * death, -CAMERA_PITCH_LIMIT, CAMERA_PITCH_LIMIT),
      viewYaw + shakeYaw,
      roll - CAMERA.BOB_ROLL * bobAmount * swing + shakeRoll + punchRoll.x + CAMERA.DEATH_ROLL * death,
    );

    const setting = ctx.settings.data.fov;
    const base = Number.isFinite(setting) ? clamp(setting, 30, 130) : 78;
    const kick = (fovKick + dashFov + overclockFov) * (1 - ads);
    const next = clamp((base + kick) / (1 + (adsZoom - 1) * ads), CAMERA.FOV_MIN, CAMERA.FOV_MAX);
    if (Math.abs(cam.fov - next) > 1e-4) {
      cam.fov = next;
      cam.updateProjectionMatrix();
    }
    fov = next;
    cam.updateMatrixWorld();
  };

  /** Take as much of a look delta as opposes the recoil out of the recoil; returns what is left for the aim. */
  const absorb = (kick: Kick, delta: number): number => {
    const total = kick.x + kick.pending;
    if (delta === 0 || total === 0 || delta > 0 === total > 0) return delta;
    const sign = delta > 0 ? 1 : -1;
    const take = Math.min(Math.abs(delta), Math.abs(total));
    // First out of the offset already applied (the view follows the hand), then out of what is still on its way.
    const applied = Math.min(take, Math.max(0, -sign * kick.x));
    kick.x += sign * applied;
    kick.pending += sign * (take - applied);
    return delta - sign * take;
  };

  const snap = (): void => {
    step.x = 0;
    step.v = 0;
    dip.x = 0;
    dip.v = 0;
    eyeHeight = eyeTarget(true);
    bobAmount = 0;
    stride = CAMERA.STRIDE_REST_PHASE;
    restTime = 0;
    measureCeiling();
    compose();
  };

  return {
    eye,
    forward,
    get yaw(): number {
      return viewYaw;
    },
    get pitch(): number {
      return viewPitch;
    },
    get moveYaw(): number {
      return baseYaw;
    },
    get fov(): number {
      return fov;
    },
    get lookScale(): number {
      return 1 / (1 + (adsZoom - 1) * ads);
    },
    get footfalls(): number {
      return footfalls;
    },
    get trauma(): number {
      return trauma;
    },

    look(dyaw: number, dpitch: number): void {
      if (!Number.isFinite(dyaw) || !Number.isFinite(dpitch)) return;
      // Pulling against the kick uses the kick up first, so the recovery never drags the aim past the target.
      baseYaw += absorb(recoilYaw, dyaw);
      basePitch = clamp(basePitch + absorb(recoilPitch, dpitch), -CAMERA.PITCH_LIMIT, CAMERA.PITCH_LIMIT);
    },

    setLook(yaw: number, pitch: number): void {
      if (Number.isFinite(yaw)) baseYaw = yaw;
      if (Number.isFinite(pitch)) basePitch = clamp(pitch, -CAMERA.PITCH_LIMIT, CAMERA.PITCH_LIMIT);
      recoilPitch.x = recoilPitch.v = recoilPitch.pending = 0;
      recoilYaw.x = recoilYaw.v = recoilYaw.pending = 0;
      recoilHold = 0;
      compose();
    },

    addRecoil(pitch: number, yaw: number): void {
      if (!Number.isFinite(pitch) || !Number.isFinite(yaw)) return;
      // Part of the kick lands in the frame of the shot, the rest follows within a few frames.
      recoilPitch.x += pitch * CAMERA.RECOIL_INSTANT;
      recoilYaw.x += yaw * CAMERA.RECOIL_INSTANT;
      recoilPitch.pending += pitch * (1 - CAMERA.RECOIL_INSTANT);
      recoilYaw.pending += yaw * (1 - CAMERA.RECOIL_INSTANT);
      const maxPitch = CAMERA.RECOIL_MAX_PITCH;
      const maxYaw = CAMERA.RECOIL_MAX_YAW;
      recoilPitch.x = clamp(recoilPitch.x, -maxPitch, maxPitch);
      recoilYaw.x = clamp(recoilYaw.x, -maxYaw, maxYaw);
      recoilPitch.pending = clamp(recoilPitch.pending, -maxPitch - recoilPitch.x, maxPitch - recoilPitch.x);
      recoilYaw.pending = clamp(recoilYaw.pending, -maxYaw - recoilYaw.x, maxYaw - recoilYaw.x);
      recoilPitch.v = 0;
      recoilYaw.v = 0;
      recoilHold = CAMERA.RECOIL_HOLD;
      // The next shot of the same substep already aims along the kicked view.
      aim();
    },

    addShake(amount: number): void {
      const scaled = amount * clamp(ctx.settings.data.screenShake, 0, 1.5);
      if (!(scaled > 0)) return;
      trauma = Math.min(1, trauma + scaled);
    },

    punch(angle: number, damage: number, known: boolean): void {
      const strength = clamp(damage / CAMERA.PUNCH_DAMAGE, 0.3, 1.6) * clamp(ctx.settings.data.screenShake, 0, 1.5);
      if (!(strength > 0)) return;
      const w = CAMERA.PUNCH_FREQ;
      if (known && Number.isFinite(angle)) {
        // A hit from the left throws the head to the right; one from the front throws it back.
        punchRoll.v -= Math.sin(angle) * CAMERA.PUNCH_ROLL * strength * w;
        punchPitch.v += Math.cos(angle) * CAMERA.PUNCH_PITCH * strength * w;
      } else {
        punchPitch.v -= CAMERA.PUNCH_PITCH * 0.7 * strength * w;
      }
    },

    land(impactSpeed: number): void {
      if (!(impactSpeed > 0)) return;
      dip.v -= Math.min(impactSpeed * CAMERA.DIP_PER_SPEED, CAMERA.DIP_MAX_VELOCITY);
    },

    jump(double: boolean): void {
      dip.v -= double ? CAMERA.DOUBLE_JUMP_KICK : CAMERA.JUMP_KICK;
    },

    dashKick(side: number): void {
      dashFov = CAMERA.FOV_DASH;
      if (Number.isFinite(side)) punchRoll.v -= clamp(side, -1, 1) * CAMERA.DASH_ROLL * CAMERA.PUNCH_FREQ;
    },

    setAds(amount: number, zoom: number): void {
      ads = Number.isFinite(amount) ? clamp01(amount) : 0;
      adsZoom = Number.isFinite(zoom) ? clamp(zoom, 1, 12) : 1;
    },

    update(dt: number, alive: boolean, overclock: number, speedScale: number): void {
      footfalls = 0;
      if (dt > 0) {
        shakeTime += dt;
        if (shakeTime > 3600) shakeTime -= 3600;

        // --- recoil: deliver the rest of the kick, hold, then spring back ---
        const deliver = 1 - Math.exp(-CAMERA.RECOIL_DELIVERY * dt);
        recoilPitch.x += recoilPitch.pending * deliver;
        recoilYaw.x += recoilYaw.pending * deliver;
        recoilPitch.pending -= recoilPitch.pending * deliver;
        recoilYaw.pending -= recoilYaw.pending * deliver;
        if (recoilHold > 0) recoilHold -= dt;
        else {
          stepSpring(recoilPitch, RECOIL_OMEGA, 1, dt);
          stepSpring(recoilYaw, RECOIL_OMEGA, 1, dt);
          if (Math.abs(recoilPitch.x) < 1e-6 && Math.abs(recoilPitch.v) < 1e-5) recoilPitch.x = recoilPitch.v = 0;
          if (Math.abs(recoilYaw.x) < 1e-6 && Math.abs(recoilYaw.v) < 1e-5) recoilYaw.x = recoilYaw.v = 0;
        }

        // --- shake and hit punch ---
        if (trauma > 0) trauma = Math.max(0, trauma - CAMERA.TRAUMA_DECAY * dt);
        stepSpring(punchRoll, CAMERA.PUNCH_FREQ, CAMERA.PUNCH_DAMPING, dt);
        stepSpring(punchPitch, CAMERA.PUNCH_FREQ, CAMERA.PUNCH_DAMPING, dt);
        punchRoll.x = clamp(punchRoll.x, -CAMERA.PUNCH_MAX, CAMERA.PUNCH_MAX);
        punchPitch.x = clamp(punchPitch.x, -CAMERA.PUNCH_MAX, CAMERA.PUNCH_MAX);

        // --- eye height: crouch / slide easing, hidden steps, landing dip ---
        const events = motor.events;
        step.x = clamp(step.x - events.stepped + events.snapped, -CAMERA.STEP_MAX, CAMERA.STEP_MAX);
        stepSpring(step, CAMERA.STEP_FREQ, 1, dt);
        if (Math.abs(step.x) < 1e-4 && Math.abs(step.v) < 1e-3) step.x = step.v = 0;
        eyeHeight = damp(eyeHeight, eyeTarget(alive), alive ? CAMERA.CROUCH_RATE : CAMERA.DEATH_RATE, dt);
        stepSpring(dip, CAMERA.DIP_FREQ, CAMERA.DIP_DAMPING, dt);
        death = alive ? 0 : damp(death, 1, CAMERA.DEATH_RATE, dt);

        // --- stride: head bob and footfalls ---
        const scale = speedScale > 0.05 ? speedScale : 1;
        const speed = motor.speed / scale;
        const walking = alive && motor.grounded && !motor.sliding && !motor.dash.active && speed > 0.6;
        if (walking) {
          restTime = 0;
          const length =
            speed <= PLAYER.WALK
              ? lerp(CAMERA.STRIDE_CROUCH, CAMERA.STRIDE_WALK, invLerp(PLAYER.CROUCH, PLAYER.WALK, speed))
              : lerp(CAMERA.STRIDE_WALK, CAMERA.STRIDE_SPRINT, invLerp(PLAYER.WALK, PLAYER.SPRINT, speed));
          const before = Math.floor(stride);
          stride += events.walked / (length * scale);
          footfalls = Math.max(0, Math.floor(stride) - before);
          if (stride >= 1024) stride -= 1024;
        } else if (motor.grounded) {
          restTime += dt;
          if (restTime > CAMERA.STRIDE_REST_SECONDS && bobAmount < 0.02) stride = CAMERA.STRIDE_REST_PHASE;
        }
        const bobTarget = walking ? clamp(speed / PLAYER.WALK, 0, CAMERA.BOB_SPRINT_GAIN) * (1 - ads) : 0;
        bobAmount = damp(bobAmount, bobTarget, CAMERA.BOB_FADE_RATE, dt);

        // --- roll: lean into a strafe, tilt through a slide ---
        const side = motor.velocity.x * Math.cos(baseYaw) - motor.velocity.z * Math.sin(baseYaw);
        let rollTarget = alive ? -clamp(side / (PLAYER.WALK * scale), -1.5, 1.5) * CAMERA.STRAFE_ROLL : 0;
        if (motor.sliding) rollTarget -= CAMERA.SLIDE_ROLL;
        roll = damp(roll, rollTarget, CAMERA.ROLL_RATE, dt);

        // --- field of view: speed, dash, Overclock ---
        const fast = motor.speed / scale;
        const kickTarget = alive
          ? CAMERA.FOV_SPRINT * invLerp(PLAYER.WALK + 0.6, PLAYER.SPRINT, fast) +
            (CAMERA.FOV_FAST - CAMERA.FOV_SPRINT) * invLerp(PLAYER.SPRINT, PLAYER.SPRINT * 2, fast)
          : 0;
        fovKick = damp(fovKick, kickTarget, kickTarget > fovKick ? CAMERA.FOV_RATE_UP : CAMERA.FOV_RATE_DOWN, dt);
        dashFov *= Math.exp(-CAMERA.FOV_DASH_DECAY * dt);
        if (dashFov < 0.01) dashFov = 0;
        overclockFov = CAMERA.FOV_OVERCLOCK * clamp01(overclock);
      }
      measureCeiling();
      compose();
    },

    compose,
    snap,

    reset(yaw: number): void {
      baseYaw = Number.isFinite(yaw) ? yaw : 0;
      basePitch = 0;
      recoilPitch.x = recoilPitch.v = recoilPitch.pending = 0;
      recoilYaw.x = recoilYaw.v = recoilYaw.pending = 0;
      recoilHold = 0;
      punchRoll.x = punchRoll.v = 0;
      punchPitch.x = punchPitch.v = 0;
      roll = 0;
      fovKick = 0;
      dashFov = 0;
      overclockFov = 0;
      ads = 0;
      adsZoom = 1;
      trauma = 0;
      shakeTime = 0;
      death = 0;
      footfalls = 0;
      snap();
    },
  };
}
