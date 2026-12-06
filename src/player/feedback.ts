/**
 * Everything the player OWNS in fx, audio, post-processing and rumble (see FEEDBACK OWNERSHIP in the
 * contract): footsteps, jump / land / slide / dash, every reaction to a hit on the player, shield break
 * and recharge, heal and life-steal pulses, last stand, the low-health state and the Overclock treatment.
 *
 * LEVELS (post.lowHealth / overclock / dashBlur, audio.setMuffle) have this module as their one writer:
 * a level is written only when its value changes, the default exactly once when its effect ends, and
 * restore() writes every default when the run is left. Loops are acquired lazily in update().
 */
import * as THREE from 'three';
import { FX_STREAM_INTERVAL, PLAYER } from '../core/constants';
import { clearFxOptions, makeFxOptions, makeSoundOptions } from '../core/make';
import { clamp, clamp01, damp, invLerp, lerp } from '../core/math';
import type {
  DamageInfo,
  GameContext,
  LoopHandle,
  LoopOptions,
  OverclockState,
  PlayerFxId,
  PlayerLoopId,
  PlayerSoundId,
  SurfaceType,
  Vec3Like,
} from '../core/types';
import type { CameraRig } from './camera';
import type { Motor } from './motor';
import { FEEDBACK, PLACE, VITALS } from './tuning';
import type { DamageOutcome, Vitals } from './vitals';

export interface Feedback {
  /** Eased 0..1 Overclock treatment level (what post.overclock shows). */
  readonly overclockLevel: number;
  footsteps(count: number): void;
  jumped(double: boolean): void;
  landed(impactSpeed: number, hard: boolean): void;
  dashed(): void;
  dashRecharged(): void;
  slideStarted(): void;
  slideEnded(): void;
  /** Every reaction to a hit that changed health or shield, except the camera's. */
  hit(info: Readonly<DamageInfo>, outcome: Readonly<DamageOutcome>): void;
  died(): void;
  shieldRegenStarted(): void;
  shieldRecharged(): void;
  healed(): void;
  lifeStolen(): void;
  lowHealthEntered(): void;
  overclockReady(): void;
  overclockStarted(): void;
  overclockEnded(): void;
  overclockDenied(): void;
  /** Streams, loops and levels; once per player update. */
  update(dt: number): void;
  /**
   * Write every owned level back to its default. `stopLoops` also fades the loops out (leaving the run);
   * without it the handles are just dropped (reset: audio already killed them).
   */
  restore(stopLoops: boolean): void;
}

const DEAD_LOOP: LoopHandle = Object.freeze({
  active: false,
  setPosition(): void {},
  setVolume(): void {},
  setPitch(): void {},
  stop(): void {},
});

const STEP_SOUND: Record<SurfaceType, PlayerSoundId> = {
  metal: 'stepMetal',
  plating: 'stepPlating',
  grate: 'stepGrate',
  glass: 'stepMetal',
  energy: 'stepMetal',
};

/** A level with one writer: remembers what was written so the default goes out exactly once. */
interface Level {
  value: number;
  written: number;
}

export function createFeedback(
  ctx: GameContext,
  motor: Motor,
  rig: CameraRig,
  vitals: Vitals,
  overclock: OverclockState,
): Feedback {
  const fx = makeFxOptions();
  const sound = makeSoundOptions();
  const loopOptions: LoopOptions = { volume: 1, pitch: 1, fadeIn: 0.05, priority: 2 };
  const point = new THREE.Vector3();

  let slideLoop = DEAD_LOOP;
  let heartLoop = DEAD_LOOP;
  let overclockLoop = DEAD_LOOP;
  let slideGain = 0;
  let heartGain = 0;

  let sparkTimer = 0;
  let sparkSide = 1;
  let stepSide = 1;
  let dashLevel = 0;
  let concussion = 0;
  let dead = false;

  const loopRetryAt: Record<PlayerLoopId, number> = { slideLoop: 0, heartbeatLoop: 0, overclockLoop: 0 };
  let lastHurt = -1;
  let lastShieldHurt = -1;
  let lastDenied = -1;
  let lastLifeSteal = -1;

  const lowHealth: Level = { value: 0, written: 0 };
  const overclockPost: Level = { value: 0, written: 0 };
  const dashBlur: Level = { value: 0, written: 0 };
  const muffle: Level = { value: 0, written: 0 };

  const play = (id: PlayerSoundId, volume = 1, pitch = 1, priority = 2): void => {
    sound.volume = volume;
    sound.pitch = pitch;
    sound.priority = priority;
    ctx.audio.play(id, sound);
  };

  /** Fresh options on the player clock: the player's own effects keep full speed during Overclock. */
  const options = (scale = 1): typeof fx => {
    clearFxOptions(fx);
    fx.clock = 'player';
    fx.scale = scale;
    return fx;
  };

  /** A point `ahead` metres along the view from the eye, `drop` metres lower. */
  const ahead = (distance: number, drop = 0): THREE.Vector3 =>
    point.copy(rig.forward).multiplyScalar(distance).add(rig.eye).setY(rig.eye.y + rig.forward.y * distance - drop);

  /** The ground just ahead of the feet, led by the current travel: where dust is still in view a moment later. */
  const feet = (): THREE.Vector3 => {
    const p = motor.position;
    const v = motor.velocity;
    const yaw = rig.moveYaw;
    return point.set(
      p.x - Math.sin(yaw) * PLACE.FEET_AHEAD + v.x * PLACE.FEET_LEAD,
      p.y,
      p.z - Math.cos(yaw) * PLACE.FEET_AHEAD + v.z * PLACE.FEET_LEAD,
    );
  };

  const spawn = (id: PlayerFxId, at: Vec3Like, scale = 1): void => {
    ctx.fx.spawn(id, at, options(scale));
  };

  const startLoop = (id: PlayerLoopId, volume: number, pitch: number, fadeIn: number): LoopHandle => {
    // Lazy acquisition (audio may still be locked); a refused loop is retried a few times a second, not every frame.
    const now = ctx.time.elapsed;
    if (!ctx.audio.unlocked || now < loopRetryAt[id]) return DEAD_LOOP;
    loopRetryAt[id] = now + FEEDBACK.LOOP_RETRY;
    loopOptions.volume = volume;
    loopOptions.pitch = pitch;
    loopOptions.fadeIn = fadeIn;
    return ctx.audio.loop(id, loopOptions);
  };

  const writeLevel = (level: Level, value: number, apply: (v: number) => void): void => {
    const v = value < FEEDBACK.LEVEL_EPS ? 0 : value;
    level.value = v;
    if (v === level.written || (v !== 0 && Math.abs(v - level.written) < FEEDBACK.LEVEL_EPS)) return;
    level.written = v;
    apply(v);
  };
  const applyLowHealth = (v: number): void => {
    ctx.render.post.lowHealth = v;
  };
  const applyOverclock = (v: number): void => {
    ctx.render.post.overclock = v;
  };
  const applyDashBlur = (v: number): void => {
    ctx.render.post.dashBlur = v;
  };
  const applyMuffle = (v: number): void => {
    ctx.audio.setMuffle(v);
  };

  return {
    get overclockLevel(): number {
      return overclockPost.value;
    },

    footsteps(count: number): void {
      if (count <= 0) return;
      const pace = invLerp(PLAYER.CROUCH, PLAYER.SPRINT, motor.speed);
      stepSide = -stepSide;
      play(STEP_SOUND[motor.groundSurface], lerp(0.4, 0.9, pace), 1 + stepSide * 0.03, 1);
      if (motor.sprinting) spawn('footDust', motor.position, 0.9);
    },

    jumped(double: boolean): void {
      if (double) {
        play('doubleJump', 0.9);
        spawn('doubleJump', feet());
      } else {
        play('jump', 0.8);
        spawn('jumpDust', feet());
      }
    },

    landed(impactSpeed: number, hard: boolean): void {
      const weight = clamp01(impactSpeed / 12);
      if (hard) {
        play('landHard', 1, 1, 3);
        ctx.input.rumble(0.55, 0.2);
      } else {
        play('land', lerp(0.35, 1, weight), lerp(1.08, 0.94, weight));
      }
      spawn('landDust', feet(), lerp(0.55, 1.5, weight));
    },

    dashed(): void {
      play('dash', 1, 1, 3);
      const d = motor.dashDir;
      point.set(
        rig.eye.x + d.x * PLACE.DASH_AHEAD,
        rig.eye.y - PLACE.DASH_DROP,
        rig.eye.z + d.z * PLACE.DASH_AHEAD,
      );
      const o = options();
      o.dir.set(d.x, 0, d.z);
      o.normal.set(d.x, 0, d.z);
      ctx.fx.spawn('dashBurst', point, o);
      dashLevel = 1;
    },

    dashRecharged(): void {
      play('dashReady', 0.6);
    },

    slideStarted(): void {
      play('slideStart', 0.9);
      sparkTimer = FX_STREAM_INTERVAL;
    },

    slideEnded(): void {
      play('slideEnd', 0.7);
    },

    hit(info: Readonly<DamageInfo>, outcome: Readonly<DamageOutcome>): void {
      if (info.silent) return;
      const post = ctx.render.post;
      const health = outcome.healthDamage;
      const shield = outcome.shieldDamage;
      const amount = health + shield;
      const now = ctx.time.elapsed;

      // Sparks where it struck, thrown back toward the attacker.
      const at = Number.isFinite(info.point.x + info.point.y + info.point.z) ? info.point : rig.eye;
      const o = options();
      const dl = info.dir.lengthSq();
      if (dl > 1e-8 && Number.isFinite(dl)) {
        o.normal.copy(info.dir).multiplyScalar(-1 / Math.sqrt(dl));
        o.dir.copy(o.normal);
      }
      ctx.fx.spawn(health > 0 ? 'hitPlayer' : 'hitPlayerShield', at, o);

      if (health > 0) {
        post.damageFlash = Math.max(post.damageFlash, clamp(0.35 + health / 45, 0, 1));
        if (now - lastHurt >= VITALS.HURT_SOUND_INTERVAL) {
          lastHurt = now;
          play('hurt', clamp(0.7 + health / 60, 0.7, 1.2), 1, 3);
        }
      }
      if (shield > 0) {
        post.shieldFlash = Math.max(post.shieldFlash, clamp(0.3 + shield / 50, 0, 0.9));
        if (health <= 0 && now - lastShieldHurt >= VITALS.HURT_SOUND_INTERVAL) {
          lastShieldHurt = now;
          play('hurtShield', clamp(0.6 + shield / 70, 0.6, 1.1), 1, 3);
        }
      }
      if (amount >= VITALS.HEAVY_HIT) {
        post.chromaticBoost = Math.max(post.chromaticBoost, clamp(amount / 60, 0.25, 0.8));
      }
      ctx.input.rumble(clamp(0.3 + amount / 60, 0, 1), 0.15);
      // A blast at close range rings in the ears for a moment.
      if (info.splash && amount >= VITALS.CONCUSSION_DAMAGE) concussion = VITALS.CONCUSSION_MUFFLE;

      if (outcome.lastStand) {
        play('lastStand', 1, 1, 3);
        spawn('lastStand', ahead(PLACE.BURST_AHEAD, PLACE.BURST_DROP));
        post.shieldFlash = Math.max(post.shieldFlash, 1);
        post.chromaticBoost = Math.max(post.chromaticBoost, 0.8);
        ctx.input.rumble(0.9, 0.3);
      } else if (outcome.shieldBroken) {
        play('shieldBreak', 1, 1, 3);
        spawn('shieldBreak', ahead(PLACE.SHIELD_AHEAD, PLACE.SHIELD_DROP), PLACE.SHIELD_SCALE);
        post.shieldFlash = Math.max(post.shieldFlash, 0.9);
      }
    },

    died(): void {
      dead = true;
      play('death', 1, 1, 3);
      ctx.input.rumble(1, 0.4);
    },

    shieldRegenStarted(): void {
      play('shieldRechargeStart', 0.7);
    },

    shieldRecharged(): void {
      play('shieldRechargeFull', 0.8);
      spawn('shieldRecharge', ahead(PLACE.SHIELD_AHEAD, PLACE.SHIELD_DROP), PLACE.SHIELD_SCALE);
      ctx.render.post.shieldFlash = Math.max(ctx.render.post.shieldFlash, 0.3);
    },

    healed(): void {
      spawn('healPulse', ahead(PLACE.PULSE_AHEAD, PLACE.PULSE_DROP), PLACE.PULSE_SCALE);
    },

    lifeStolen(): void {
      spawn('lifeSteal', ahead(PLACE.PULSE_AHEAD, PLACE.PULSE_DROP), PLACE.PULSE_SCALE);
      const now = ctx.time.elapsed;
      if (now - lastLifeSteal < FEEDBACK.LIFESTEAL_INTERVAL) return;
      lastLifeSteal = now;
      play('lifeSteal', 0.6);
    },

    lowHealthEntered(): void {
      play('lowHealthWarning', 1, 1, 3);
    },

    overclockReady(): void {
      play('overclockReady', 0.9, 1, 3);
    },

    overclockStarted(): void {
      play('overclockStart', 1, 1, 3);
      spawn('overclockStart', ahead(PLACE.BURST_AHEAD, PLACE.BURST_DROP));
      ctx.render.post.chromaticBoost = Math.max(ctx.render.post.chromaticBoost, 0.6);
    },

    overclockEnded(): void {
      play('overclockEnd', 1, 1, 3);
      spawn('overclockEnd', ahead(PLACE.BURST_AHEAD, PLACE.BURST_DROP));
    },

    overclockDenied(): void {
      const now = ctx.time.elapsed;
      if (now - lastDenied < FEEDBACK.DENIED_INTERVAL) return;
      lastDenied = now;
      play('overclockDenied', 0.7);
    },

    update(dt: number): void {
      // --- slide: sparks ahead of the feet and the scrape loop ---
      const sliding = motor.sliding;
      if (sliding) {
        sparkTimer += dt;
        if (sparkTimer >= FX_STREAM_INTERVAL) {
          sparkTimer = Math.min(sparkTimer - FX_STREAM_INTERVAL, FX_STREAM_INTERVAL);
          const v = motor.velocity;
          const speed = Math.max(0.001, motor.speed);
          const dx = v.x / speed;
          const dz = v.z / speed;
          sparkSide = -sparkSide;
          point.set(
            motor.position.x + dx * PLACE.SLIDE_AHEAD - dz * PLACE.SLIDE_SIDE * sparkSide,
            motor.position.y + 0.03,
            motor.position.z + dz * PLACE.SLIDE_AHEAD + dx * PLACE.SLIDE_SIDE * sparkSide,
          );
          const o = options(clamp(speed / PLAYER.SLIDE_SPEED, 0.5, 1.2));
          o.dir.set(-dx * 0.6, 0.8, -dz * 0.6).normalize();
          o.velocity.set(v.x * 0.35, 0, v.z * 0.35);
          ctx.fx.spawn('slideSparks', point, o);
        }
        const gain = clamp(motor.speed / PLAYER.SLIDE_SPEED, 0.3, 1);
        if (!slideLoop.active) {
          slideLoop = startLoop('slideLoop', gain, 1, 0.04);
          slideGain = gain;
        } else if (Math.abs(gain - slideGain) > 0.03) {
          slideGain = gain;
          slideLoop.setVolume(gain, 0.08);
          slideLoop.setPitch(lerp(0.8, 1.05, gain));
        }
      } else if (slideLoop.active) {
        slideLoop.stop(0.12);
        slideLoop = DEAD_LOOP;
      }

      // --- low health: desaturation + pulse, heartbeat, muffled world ---
      const low = vitals.low;
      const severity = vitals.lowSeverity;
      if (low) {
        const gain = lerp(0.55, 1, severity);
        if (!heartLoop.active) {
          heartLoop = startLoop('heartbeatLoop', gain, lerp(1, 1.25, severity), 0.25);
          heartGain = gain;
        } else if (Math.abs(gain - heartGain) > 0.03) {
          heartGain = gain;
          heartLoop.setVolume(gain, 0.2);
          heartLoop.setPitch(lerp(1, 1.25, severity));
        }
      } else if (heartLoop.active) {
        heartLoop.stop(0.4);
        heartLoop = DEAD_LOOP;
      }
      const lowTarget = dead ? 1 : low ? lerp(VITALS.LOW_LEVEL_MIN, VITALS.LOW_LEVEL_MAX, severity) : 0;
      writeLevel(lowHealth, damp(lowHealth.value, lowTarget, FEEDBACK.LOW_RATE, dt), applyLowHealth);

      if (concussion > 0) concussion = Math.max(0, concussion - VITALS.CONCUSSION_DECAY * dt);
      const lowMuffle = low ? lerp(VITALS.LOW_MUFFLE_MIN, VITALS.LOW_MUFFLE_MAX, severity) : 0;
      const muffleTarget = dead ? VITALS.DEATH_MUFFLE : Math.max(lowMuffle, concussion);
      writeLevel(muffle, damp(muffle.value, muffleTarget, FEEDBACK.MUFFLE_RATE, dt), applyMuffle);

      // --- Overclock treatment ---
      const active = overclock.active;
      if (active && !overclockLoop.active) overclockLoop = startLoop('overclockLoop', 0.9, 1, 0.3);
      else if (!active && overclockLoop.active) {
        overclockLoop.stop(0.35);
        overclockLoop = DEAD_LOOP;
      }
      const overclockTarget = active ? 1 : 0;
      const rate = active ? FEEDBACK.OVERCLOCK_IN : FEEDBACK.OVERCLOCK_OUT;
      writeLevel(overclockPost, damp(overclockPost.value, overclockTarget, rate, dt), applyOverclock);

      // --- dash blur and speed lines ---
      if (motor.dash.active) dashLevel = 1;
      else if (dashLevel > 0) dashLevel *= Math.exp(-FEEDBACK.DASH_BLUR_DECAY * dt);
      const v = motor.velocity;
      const speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      const lines = FEEDBACK.SPEED_LINES_MAX * clamp01((speed - FEEDBACK.SPEED_LINES_FROM) / FEEDBACK.SPEED_LINES_RANGE);
      writeLevel(dashBlur, Math.max(dashLevel, lines), applyDashBlur);
    },

    restore(stopLoops: boolean): void {
      if (stopLoops) {
        if (slideLoop.active) slideLoop.stop(0.1);
        if (heartLoop.active) heartLoop.stop(0.2);
        if (overclockLoop.active) overclockLoop.stop(0.2);
      }
      slideLoop = DEAD_LOOP;
      heartLoop = DEAD_LOOP;
      overclockLoop = DEAD_LOOP;
      slideGain = 0;
      heartGain = 0;
      sparkTimer = 0;
      dashLevel = 0;
      concussion = 0;
      dead = false;
      lastHurt = lastShieldHurt = lastDenied = lastLifeSteal = -1;
      loopRetryAt.slideLoop = loopRetryAt.heartbeatLoop = loopRetryAt.overclockLoop = 0;
      lowHealth.value = lowHealth.written = 0;
      overclockPost.value = overclockPost.written = 0;
      dashBlur.value = dashBlur.written = 0;
      muffle.value = muffle.written = 0;
      const post = ctx.render.post;
      post.lowHealth = 0;
      post.overclock = 0;
      post.dashBlur = 0;
      ctx.audio.setMuffle(0);
    },
  };
}
