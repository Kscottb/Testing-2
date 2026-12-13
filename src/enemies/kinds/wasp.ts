/**
 * WASP — the flying harasser, and the only regular enemy that leaves the ground. A segmented body
 * under two pairs of wings that beat too fast to follow, one eye strip in its face (the weak point)
 * and twin guns under the chin. It holds a height inside its hover band, circles its target, and when
 * it holds an attack token it turns in, flares its eye, shrieks and commits to a strafing run: a dive
 * along a straight line over the target's head, walking a burst of light bolts up to and past him.
 *
 * It moves through EnemySystem.moveFlying (which steers it around geometry); its own look-ahead only
 * decides, before a run, whether the dive line is clear, a level pass is, or the run is called off.
 *
 * Its death is staged and purely cosmetic: it spins down trailing smoke and bursts where it meets the
 * world — no blast, no damage.
 *
 * 6 draw calls: body, left wings, right wings, wing blur, eye, thruster plume.
 */
import * as THREE from 'three';
import { COL } from '../../core/constants';
import { makeHitSphere, makeRayHit } from '../../core/make';
import { angleDelta, clamp, damp, lerp, TAU } from '../../core/math';
import type {
  DamageInfo,
  EnemyActor,
  EnemyBehavior,
  EnemyKind,
  GameContext,
  HitSphere,
  LoopHandle,
  LoopOptions,
  ProjectileOptions,
} from '../../core/types';
import { climbRate, fallSeconds, hoverHeight, stitchOffset } from '../elite/flight';
import {
  WASP_BEAT_HIGH,
  WASP_BEAT_LOW,
  WASP_BLUR_GLOW,
  WASP_CHASSIS_GLOW,
  WASP_EYE_GLOW,
  WASP_GUN_X,
  WASP_GUN_Y,
  WASP_MUZZLE_Z,
  WASP_PLUME_GLOW,
  buildWasp,
} from '../elite/waspModel';
import { errorAtDistance, leadPoint, scatter } from '../shared/aim';
import { setGlow } from '../shared/build';
import { NO_LOOP, burst, fxOptions, puff, say, sayOwned } from '../shared/feedback';
import { StateMachine } from '../shared/fsm';
import { HitFlash, StreamTicker, hoverBob } from '../shared/pose';
import { accelerateXZ, hash01, turnToward } from '../shared/steer';

export type WaspState = 'approach' | 'orbit' | 'windup' | 'run' | 'climb';

/** What tests may look at on a wasp's behaviour object. */
export interface WaspBehavior extends EnemyBehavior {
  readonly state: WaspState;
  /** Bolts still to come in the run in progress. */
  readonly shotsLeft: number;
  /** Seconds until it may ask for a token again. */
  readonly cooldown: number;
  /** World height it is steering for right now. */
  readonly wantedY: number;
  /** The wreck has met the world and burst (staged death). */
  readonly crashed: boolean;
}

// --- behaviour ---------------------------------------------------------------------------------
const ACCEL = 14;
const RUN_ACCEL = 26;
/** Vertical control: proportional gain (1/s) and the rate limits of a climb and of a dive (m/s). */
const CLIMB_GAIN = 2.2;
const CLIMB_RATE = 5;
const DIVE_RATE = 8.5;
const TURN_RATE = 4.5;
const AIM_TURN_RATE = 7;
/** Cruise speed around the orbit as a share of its speed. */
const ORBIT_SPEED = 0.85;
/** Seconds of getting nowhere before it reverses its orbit / gives up a run. */
const BLOCKED_SECONDS = 0.4;
const STALL_SECONDS = 0.3;
/** Seconds without sight after which a wind-up is called off. */
const CHARGE_SIGHT_PATIENCE = 0.3;
/** The run counts as past its target this many metres before it is overhead: the pull-up takes time. */
const PASS_MARGIN = 2;
/** Seconds into a run before the first bolt. */
const RUN_LEAD_IN = 0.12;
/** Fraction of the target's movement during a bolt's flight that the aim anticipates. */
const LEAD = 0.8;
const LEAD_MAX_SECONDS = 1;
const CLIMB_MIN_SECONDS = 0.35;
const CLIMB_MAX_SECONDS = 1.6;
const HURT_SOUND_GAP = 0.16;
const LOOP_REFRESH = 0.1;
/** Below this health fraction it trails smoke. */
const SMOKE_HEALTH = 0.4;
/** Wing beats per second at rest. */
const BEAT_HZ = 13;

// --- staged death ------------------------------------------------------------------------------
/** The slowest the world clock runs against the player clock (Overclock): the corpse time allows for it. */
const SLOWEST_WORLD = 0.4;
const CORPSE_MARGIN = 0.3;
/** The wreck keeps this share of its horizontal speed per second. */
const FALL_DRAG = 0.6;
/** What the wreck can run into: everything that stops a body or a shot. */
const WRECK_MASK = COL.ENEMY | COL.PROJECTILE;

// --- look --------------------------------------------------------------------------------------
const EYE_CHARGED = 12;
const FLASH_GLOW = 7;

const shot: ProjectileOptions & { position: THREE.Vector3; velocity: THREE.Vector3 } = {
  kind: 'lightBolt',
  position: new THREE.Vector3(),
  velocity: new THREE.Vector3(),
  faction: 'enemy',
  ownerId: 0,
  damage: 0,
  weapon: 'enemy',
};
const loopOptions: LoopOptions = { volume: 0.5, pitch: 1, fadeIn: 0.15, priority: 1, owner: 0 };
const rayHit = makeRayHit();
const want = new THREE.Vector3();
const sep = new THREE.Vector3();
const probe = new THREE.Vector3();
const muzzle = new THREE.Vector3();
const target = new THREE.Vector3();
const flat = new THREE.Vector3();
const lead = new THREE.Vector3();
const aim = new THREE.Vector3();
const step = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function createWasp(ctx: GameContext, actor: EnemyActor): WaspBehavior {
  const def = actor.def;
  const tuning = def.tuning;
  const burstCount = Math.max(1, Math.round(tuning.burstCount ?? 6));
  const burstInterval = Math.max(0.03, tuning.burstInterval ?? 0.09);
  const runSeconds = Math.max(0.6, tuning.runSeconds ?? 2.2);
  const aimError = tuning.aimError ?? 0.035;
  const avoidRadius = tuning.avoidRadius ?? 2.5;
  const orbitRadius = clamp(tuning.orbitRadius ?? 15, def.rangeMin, def.rangeMax);
  const runSpeedMul = tuning.runSpeedMul ?? 1.45;
  const diveAltitude = Math.min(tuning.diveAltitude ?? 2.7, def.hoverMin);
  const stitchLength = tuning.stitchLength ?? 5;
  const fallGravity = Math.max(1, tuning.fallGravity ?? 15);
  const fallLimit = Math.max(0.5, tuning.fallSeconds ?? 3.5);
  const telegraph = Math.max(0.35, def.telegraphSeconds);
  /** The lowest it may be over the floor outside a run (the manager's hard floor for it). */
  const diveFloor = diveAltitude * 0.85;

  const parts = buildWasp(actor.root, def.accent);
  const { frame, wingRight, wingLeft, blur, eye, plume, chassis, eyeGlow, plumeGlow, blurGlow } = parts;

  actor.spheres.push(makeHitSphere(0.36, 'body'), makeHitSphere(0.2, 'weak'), makeHitSphere(0.27, 'body'));
  const thoraxSphere = actor.spheres[0] as HitSphere;
  const eyeSphere = actor.spheres[1] as HitSphere;
  const tailSphere = actor.spheres[2] as HitSphere;

  const state = new StateMachine<WaspState>('approach');
  const flash = new HitFlash();
  const smoke = new StreamTicker();
  const drive = new THREE.Vector3();
  /** Velocity of the falling wreck. */
  const fall = new THREE.Vector3();
  /**
   * Every number that changes per substep lives in this one object: a captured `let` that holds a
   * fraction costs a heap allocation on every write, a field of an object does not.
   */
  const s = {
    /** Seconds this substep advances by: set once, so that no fraction crosses a call between the steps below. */
    dt: 0,
    // what update() measured this substep
    dx: 0,
    dz: 0,
    dist: 0,
    floor: 0,
    wantedY: 0,
    cruise: 0,
    // orbit
    side: 1,
    sideLeft: 0,
    share: 0.5,
    blocked: 0,
    unseen: 0,
    // attack
    cooldown: 0,
    shotsLeft: 0,
    shotLeft: 0,
    shotIndex: 0,
    barrel: 1,
    runX: 0,
    runZ: -1,
    passY: 0,
    passed: 0,
    stalled: 0,
    // voice
    idleLeft: 0,
    hurtGap: 0,
    loopLeft: 0,
    // pose channels
    clock: 0,
    phase: 0,
    beat: 0,
    bank: 0,
    pitch: 0,
    lift: 0,
    flare: 0,
    flinch: 0,
    recoil: 0,
    lastYaw: 0,
    // staged death
    crashed: 0,
    fallTime: 0,
    deadTime: 0,
    corpse: 0,
    spin: 0,
    tumble: 0,
    puffs: 0,
  };
  let buzz: LoopHandle = NO_LOOP;

  // The pose is computed in short steps rather than one long function: the engine only inlines the
  // small vector and maths helpers into a caller of modest size, and every call it does not inline
  // boxes its fractional arguments on the heap.

  /** Aim point, hit spheres and root from position / yaw / pitch. */
  const place = (): void => {
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    // forward = (-sin, 0, -cos)
    const cy = p.y + s.lift;
    const nose = Math.sin(s.pitch);
    actor.aimPoint.set(p.x, cy, p.z);
    thoraxSphere.center.set(p.x, cy, p.z);
    eyeSphere.center.set(p.x - sin * 0.46, cy + 0.02 + nose * 0.46, p.z - cos * 0.46);
    tailSphere.center.set(p.x + sin * 0.48, cy - 0.08 - nose * 0.48, p.z + cos * 0.48);
    actor.root.position.set(p.x, cy, p.z);
    actor.root.rotation.y = actor.yaw;
  };

  /** Bank into the turn, nose down into a dive, jolt when hit. */
  const poseBody = (): void => {
    const dt = s.dt;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const v = actor.velocity;
    const lateral = v.x * cos - v.z * sin;
    const forward = -v.x * sin - v.z * cos;
    const turning = dt > 0 ? angleDelta(s.lastYaw, actor.yaw) / dt : 0;
    s.lastYaw = actor.yaw;
    s.bank = damp(s.bank, clamp(turning * 0.32 - lateral * 0.045, -0.75, 0.75), 7, dt);
    s.pitch = damp(s.pitch, clamp(v.y * 0.075 - forward * 0.022, -0.85, 0.45), 7, dt);
    s.flinch = s.flinch > 0.004 ? s.flinch * Math.exp(-9 * dt) : 0;
    s.recoil = s.recoil > 0.004 ? s.recoil * Math.exp(-22 * dt) : 0;
    frame.rotation.set(s.pitch + s.flinch * 0.3 + s.recoil * 0.05, 0, s.bank + Math.sin(s.clock * 1.7 + s.phase * 9) * 0.04);
    frame.position.z = s.recoil * 0.04;
  };

  /** Wings, eye and plume. */
  const poseLights = (): void => {
    const dt = s.dt;
    const v = actor.velocity;
    const hit = flash.update(dt);
    const thrust = clamp(Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) / Math.max(actor.speed, 1), 0, 1.6);
    s.beat += dt * BEAT_HZ * TAU * (0.85 + thrust * 0.3);
    if (s.beat > 1e4) s.beat -= 1e4;
    const stroke = lerp(WASP_BEAT_LOW, WASP_BEAT_HIGH, 0.5 + 0.5 * Math.sin(s.beat));
    wingRight.rotation.z = stroke;
    wingLeft.rotation.z = -stroke;
    const flicker = 0.75 + 0.25 * Math.sin(s.clock * 61 + s.phase * 20);
    setGlow(blurGlow, def.accent, WASP_BLUR_GLOW * flicker * (0.8 + thrust * 0.5) + hit * 0.6);
    eye.scale.set(1 + s.flare * 0.15, 1 + s.flare * 0.9, 1);
    setGlow(eyeGlow, def.accent, lerp(WASP_EYE_GLOW, EYE_CHARGED, s.flare) * (1 - s.flinch * 0.5) + hit * FLASH_GLOW);
    chassis.emissiveIntensity = WASP_CHASSIS_GLOW + s.flare * 2.5 + hit * FLASH_GLOW;
    const burn = 0.85 + 0.15 * Math.sin(s.clock * 53 + s.phase * 31);
    plume.scale.set(1 + thrust * 0.2, (0.6 + thrust * 0.9) * burn, 1 + thrust * 0.2);
    setGlow(plumeGlow, def.accent, WASP_PLUME_GLOW * burn * (0.7 + thrust * 0.6));
  };

  /** Pose everything for a step of `s.dt` seconds (a field: see the note on `s`). */
  const pose = (): void => {
    s.lift = hoverBob(s.clock, s.phase, 0.05, 0.55) - s.flinch * 0.05;
    place();
    poseBody();
    poseLights();
  };

  /** World position of the muzzle of one gun (side +1 right, -1 left) into `out`. */
  const muzzleOf = (side: number, out: THREE.Vector3): THREE.Vector3 => {
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const reach = -WASP_MUZZLE_Z;
    return out.set(
      actor.aimPoint.x + cos * WASP_GUN_X * side - sin * reach,
      actor.aimPoint.y + WASP_GUN_Y + Math.sin(s.pitch) * reach,
      actor.aimPoint.z - sin * WASP_GUN_X * side - cos * reach,
    );
  };

  /** The attack is over (or called off): the token goes back and the next one waits `pause` seconds. */
  const endAttack = (pause: number): void => {
    ctx.enemies.releaseAttackToken(actor.id);
    s.shotsLeft = 0;
    if (pause > s.cooldown) s.cooldown = pause;
  };

  const endRun = (): void => {
    endAttack(def.attackCooldown * (0.85 + ctx.rng.next() * 0.4));
    s.side = ctx.rng.next() < 0.5 ? -1 : 1;
    s.sideLeft = 3 + ctx.rng.next() * 4;
    state.go('climb');
  };

  /**
   * The run line is fixed here. Its own look-ahead: dive only where the line down to the pass over the
   * target's head is clear, else pass level at the height it has, else call the run off.
   */
  const beginRun = (): void => {
    const p = actor.position;
    const feet = ctx.player.position;
    if (s.dist > 1) {
      s.runX = s.dx / s.dist;
      s.runZ = s.dz / s.dist;
    } else {
      s.runX = -Math.sin(actor.yaw);
      s.runZ = -Math.cos(actor.yaw);
    }
    const low = Math.max(s.floor, feet.y) + diveAltitude;
    probe.set(feet.x, low, feet.z);
    if (low < p.y && ctx.collision.lineOfSight(p, probe, COL.ENEMY)) {
      s.passY = low;
    } else {
      probe.y = p.y;
      if (!ctx.collision.lineOfSight(p, probe, COL.ENEMY)) {
        endAttack(1.2);
        s.side = -s.side;
        state.go('orbit');
        return;
      }
      s.passY = p.y;
    }
    s.passed = 0;
    s.stalled = 0;
    s.shotsLeft = burstCount;
    s.shotIndex = 0;
    s.shotLeft = RUN_LEAD_IN;
    state.go('run');
  };

  const fire = (): void => {
    const player = ctx.player;
    muzzleOf(s.barrel, muzzle);
    // A muzzle that pokes through a wall must not shoot from the far side of it.
    if (!ctx.collision.lineOfSight(actor.aimPoint, muzzle, COL.PROJECTILE)) muzzle.copy(actor.aimPoint);
    // The burst is walked along the run line: short of the target first (at his feet), then onto him.
    const off = stitchOffset(s.shotIndex, burstCount, stitchLength);
    const onTarget = clamp(1 - Math.abs(off) / 1.5, 0, 1);
    target.set(player.center.x + s.runX * off, lerp(player.position.y + 0.15, player.center.y, onTarget), player.center.z + s.runZ * off);
    flat.set(player.velocity.x, 0, player.velocity.z);
    leadPoint(muzzle, target, flat, def.projectileSpeed, LEAD, LEAD_MAX_SECONDS, lead);
    aim.subVectors(lead, muzzle);
    if (aim.lengthSq() < 1e-8) aim.set(s.runX, 0, s.runZ);
    aim.normalize();
    // The guns only fire ahead: once the target is beside or behind the nose the burst is over.
    if (aim.x * s.runX + aim.z * s.runZ < 0.25) {
      endAttack(0);
      return;
    }
    scatter(aim, errorAtDistance(aimError, s.dist, def.rangeMin), ctx.rng);

    shot.position.copy(muzzle);
    shot.velocity.copy(aim).multiplyScalar(def.projectileSpeed);
    shot.ownerId = actor.id;
    shot.damage = def.damage;
    ctx.combat.spawnProjectile(shot);

    const o = fxOptions();
    o.dir.copy(aim);
    o.normal.copy(aim);
    o.velocity.copy(actor.velocity);
    puff(ctx, 'waspMuzzle', muzzle);
    sayOwned(ctx, 'waspAttack', muzzle, actor.id, 0.9, 1 + s.shotIndex * 0.035, 2);
    // One pooled light per burst, not per bolt.
    if (s.shotIndex === 0) ctx.fx.lightFlash(muzzle, def.accent, 0.8, 6, 0.2);
    s.recoil = 1;
    s.barrel = -s.barrel;
    s.shotIndex++;
    s.shotsLeft--;
    s.shotLeft += burstInterval;
    if (s.shotsLeft <= 0) ctx.enemies.releaseAttackToken(actor.id);
  };

  /** Circle the target at the orbit radius, apart from the other wasps. */
  const orbit = (): void => {
    const dt = s.dt;
    const d = s.dist;
    s.cruise = actor.speed * ORBIT_SPEED;
    if (d < 1e-3) {
      want.set(1, 0, 0);
      return;
    }
    const nx = s.dx / d;
    const nz = s.dz / d;
    s.sideLeft -= dt;
    if (s.sideLeft <= 0 || s.blocked > BLOCKED_SECONDS) {
      s.side = -s.side;
      s.sideLeft = 3 + ctx.rng.next() * 4;
      s.blocked = 0;
    }
    const radial = clamp((d - orbitRadius) / 4, -1, 1) * 0.8;
    ctx.enemies.separation(actor, avoidRadius, sep);
    want.set(-nz * s.side + nx * radial + sep.x * 1.2, 0, nx * s.side + nz * radial + sep.z * 1.2).normalize();
    if (d > def.rangeMax * 1.05) state.go('approach');
  };

  /** Where it wants to go this substep: `want` (unit XZ), s.cruise (m/s) and s.wantedY. */
  const steer = (): void => {
    switch (state.state) {
      case 'approach':
        s.cruise = actor.speed;
        if (s.dist > 1e-3) want.set(s.dx / s.dist, 0, s.dz / s.dist);
        else want.set(0, 0, 0);
        if (s.dist <= orbitRadius * 1.15) state.go('orbit');
        break;
      case 'orbit':
        orbit();
        break;
      case 'windup':
        // It brakes and turns in: the shriek and the flare come from a wasp that hangs in the air.
        s.cruise = 0;
        want.set(0, 0, 0);
        break;
      case 'run':
        s.cruise = actor.speed * runSpeedMul;
        want.set(s.runX, 0, s.runZ);
        break;
      case 'climb':
        s.cruise = actor.speed * 0.75;
        want.set(s.runX, 0, s.runZ);
        break;
    }
    if (actor.stun > 0) s.cruise = 0;
    // The floor it will be over in a moment counts too: it starts to climb before the ledge, not at it.
    const p = actor.position;
    const ahead = ctx.nav.heightAt(p.x + actor.velocity.x * 0.6, p.z + actor.velocity.z * 0.6, s.floor);
    const base = ahead > s.floor ? ahead : s.floor;
    const hover = hoverHeight(base, ctx.player.position.y, def.hoverMin, def.hoverMax, s.share);
    s.wantedY = state.state === 'run' && s.passed === 0 && s.passY < hover ? s.passY : hover;
  };

  /** Fly it: acceleration limits, the manager's integrator, and the facing. */
  const fly = (): void => {
    const dt = s.dt;
    const p = actor.position;
    const diving = state.state === 'run';
    accelerateXZ(drive, want.x * s.cruise, want.z * s.cruise, diving ? RUN_ACCEL : ACCEL, dt);
    drive.y = climbRate(p.y, s.wantedY, CLIMB_GAIN, diving ? DIVE_RATE : CLIMB_RATE);
    // The hard floor under it: the bottom of the hover band, except on and right after a run — it is
    // let back up to the band, never snapped onto it.
    const low = diving ? diveFloor : clamp(p.y - s.floor, diveFloor, def.hoverMin);
    ctx.enemies.moveFlying(actor, drive, dt, low);
    const v = actor.velocity;
    const wanted = Math.sqrt(drive.x * drive.x + drive.z * drive.z);
    const achieved = Math.sqrt(v.x * v.x + v.z * v.z);
    s.blocked = wanted > 1 && achieved < wanted * 0.35 ? s.blocked + dt : 0;

    if (state.state === 'windup') actor.yaw = turnToward(actor.yaw, s.dx, s.dz, AIM_TURN_RATE, dt);
    else if (diving) actor.yaw = turnToward(actor.yaw, s.runX, s.runZ, AIM_TURN_RATE, dt);
    else if (achieved > 1) actor.yaw = turnToward(actor.yaw, v.x, v.z, TURN_RATE, dt);
    else actor.yaw = turnToward(actor.yaw, s.dx, s.dz, TURN_RATE, dt);
  };

  /** The strafing run in progress: the burst, the pull-up, and when it ends. */
  const run = (): void => {
    const dt = s.dt;
    if (s.passed === 0 && s.dx * s.runX + s.dz * s.runZ < PASS_MARGIN) s.passed = 1;
    if (s.shotsLeft > 0) {
      if (actor.stun > 0 || !ctx.enemies.canAttack) {
        endAttack(0);
      } else {
        s.shotLeft -= dt;
        if (s.shotLeft <= 0) fire();
      }
    }
    // Steered off its line by something in the way: the run is over.
    const along = actor.velocity.x * s.runX + actor.velocity.z * s.runZ;
    s.stalled = state.time > 0.4 && along < s.cruise * 0.4 ? s.stalled + dt : 0;
    if (state.time >= runSeconds || s.stalled > STALL_SECONDS || (s.passed === 1 && s.dist > orbitRadius)) endRun();
  };

  /** The gun side of the state machine. */
  const attack = (): void => {
    const dt = s.dt;
    switch (state.state) {
      case 'approach':
        s.flare = damp(s.flare, 0, 8, dt);
        break;
      case 'orbit':
        s.flare = damp(s.flare, 0, 8, dt);
        if (
          s.cooldown <= 0 &&
          actor.stun <= 0 &&
          s.unseen <= 0 &&
          s.dist >= def.rangeMin * 0.8 &&
          s.dist <= def.rangeMax &&
          ctx.enemies.canAttack &&
          ctx.enemies.tryAcquireAttackToken(actor.id)
        ) {
          state.go('windup');
          sayOwned(ctx, 'waspTelegraph', actor.aimPoint, actor.id, 1, 1, 2);
        }
        break;
      case 'windup':
        // Eye flare + shriek: the player gets this long to break the line or get moving.
        s.flare = damp(s.flare, 0.4 + 0.6 * clamp(state.time / telegraph, 0, 1), 18, dt);
        if (actor.stun > 0 || !ctx.enemies.canAttack || s.unseen > CHARGE_SIGHT_PATIENCE) {
          endAttack(0.9);
          state.go('orbit');
        } else if (state.time >= telegraph) {
          beginRun();
        }
        break;
      case 'run':
        s.flare = damp(s.flare, s.shotsLeft > 0 ? 1 : 0, 14, dt);
        run();
        break;
      case 'climb':
        s.flare = damp(s.flare, 0, 8, dt);
        if (state.time >= CLIMB_MAX_SECONDS || (state.time >= CLIMB_MIN_SECONDS && Math.abs(actor.position.y - s.wantedY) < 1.2)) {
          state.go('orbit');
        }
        break;
    }
  };

  /** Buzz loop, idle chatter, damage smoke. */
  const voice = (): void => {
    const dt = s.dt;
    // One look at the loop every LOOP_REFRESH: start it when it is missing (audio was just unlocked,
    // or the mixer had no voice to spare a moment ago), steer it when it runs.
    s.loopLeft -= dt;
    if (s.loopLeft <= 0) {
      s.loopLeft = LOOP_REFRESH;
      if (!buzz.active && ctx.audio.unlocked) {
        loopOptions.position = actor.aimPoint;
        loopOptions.owner = actor.id;
        loopOptions.volume = 0.5;
        loopOptions.pitch = 1;
        buzz = ctx.audio.loop('waspBuzz', loopOptions);
      }
      if (buzz.active) {
        const v = actor.velocity;
        const thrust = clamp(Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) / Math.max(actor.speed, 1), 0, 1.5);
        buzz.setPosition(actor.aimPoint);
        buzz.setVolume(0.4 + thrust * 0.3 + s.flare * 0.2, LOOP_REFRESH);
        buzz.setPitch(0.9 + thrust * 0.22 + s.flare * 0.12);
      }
    }
    if (state.state === 'orbit') {
      s.idleLeft -= dt;
      if (s.idleLeft <= 0) {
        s.idleLeft = 4 + ctx.cosmeticRng.next() * 6;
        sayOwned(ctx, 'waspIdle', actor.aimPoint, actor.id, 0.8, 1, 0);
      }
    }
    if (actor.hp < actor.maxHp * SMOKE_HEALTH && smoke.due(dt)) {
      const o = fxOptions();
      o.velocity.copy(actor.velocity);
      puff(ctx, 'enemySmoke', actor.aimPoint);
    }
  };

  /** The wreck has met something (or run out of time): the burst, and nothing is left to see. */
  const crash = (at: THREE.Vector3, normal: THREE.Vector3, boxId: number): void => {
    s.crashed = 1;
    frame.visible = false;
    buzz.stop(0.05);
    buzz = NO_LOOP;
    const o = fxOptions();
    o.normal.copy(normal);
    o.dir.copy(normal);
    puff(ctx, 'deathWasp', at);
    // No owner: the despawn that follows cuts everything the actor owns.
    say(ctx, 'waspDeath', at, 1, 1, 2);
    ctx.fx.lightFlash(at, def.accent, 1.8, 8, 0.25);
    if (boxId >= 0) ctx.fx.decal('scorch', at, normal, 1.1, boxId);
  };

  /** One step of the fall on the world clock: gravity, drag, the tumble, and the first thing in the way. */
  const fallStep = (dt: number): void => {
    const p = actor.position;
    fall.y -= fallGravity * dt;
    const keep = Math.pow(FALL_DRAG, dt);
    fall.x *= keep;
    fall.z *= keep;
    step.copy(fall).multiplyScalar(dt);
    const length = step.length();
    if (length > 1e-6) {
      step.multiplyScalar(1 / length);
      if (ctx.collision.raycast(p, step, length + actor.radius * 0.5, WRECK_MASK, rayHit)) {
        p.copy(rayHit.point).addScaledVector(rayHit.normal, 0.05);
        crash(rayHit.point, rayHit.normal, rayHit.boxId);
        return;
      }
      p.addScaledVector(step, length);
    }
    actor.velocity.copy(fall);
    // It winds up as it comes down: flat spin about the vertical, rolling over its dead side.
    s.spin += dt * (5 + s.fallTime * 9) * s.side;
    s.tumble += dt * (2.5 + s.fallTime * 4) * s.side;
    actor.yaw = s.spin;
    if (smoke.due(dt)) {
      const o = fxOptions();
      o.velocity.copy(fall).multiplyScalar(0.25);
      puff(ctx, 'enemySmoke', p);
      if ((s.puffs++ & 3) === 0) puff(ctx, 'enemySparks', p);
    }
    if (buzz.active) {
      buzz.setPosition(p);
      buzz.setPitch(Math.max(0.4, 0.95 - s.fallTime * 0.45) + 0.1 * Math.sin(s.fallTime * 37));
      buzz.setVolume(0.55 + 0.25 * Math.sin(s.fallTime * 23), 0.03);
    }
  };

  /** The falling wreck: one live wing still beating, the other dead, everything dimming. */
  const poseWreck = (dt: number): void => {
    const p = actor.position;
    actor.aimPoint.copy(p);
    thoraxSphere.center.copy(p);
    eyeSphere.center.copy(p);
    tailSphere.center.copy(p);
    actor.root.position.copy(p);
    actor.root.rotation.y = actor.yaw;
    frame.rotation.set(-0.5 + Math.sin(s.tumble * 0.7) * 0.4, 0, s.tumble);
    s.beat += dt * BEAT_HZ * TAU * 0.6;
    wingRight.rotation.z = lerp(WASP_BEAT_LOW, WASP_BEAT_HIGH, 0.5 + 0.5 * Math.sin(s.beat));
    wingLeft.rotation.z = -WASP_BEAT_HIGH - 0.5;
    const gutter = Math.max(0, 0.7 + 0.3 * Math.sin(s.fallTime * 43) - s.fallTime * 0.25);
    setGlow(eyeGlow, def.accent, WASP_EYE_GLOW * gutter);
    chassis.emissiveIntensity = WASP_CHASSIS_GLOW * gutter;
  };

  const behavior: WaspBehavior = {
    get state(): WaspState {
      return state.state;
    },
    get shotsLeft(): number {
      return s.shotsLeft;
    },
    get cooldown(): number {
      return s.cooldown;
    },
    get wantedY(): number {
      return s.wantedY;
    },
    get crashed(): boolean {
      return s.crashed === 1;
    },

    onSpawn(): void {
      const p = actor.position;
      state.reset('approach');
      flash.reset();
      smoke.reset();
      drive.set(0, 0, 0);
      fall.set(0, 0, 0);
      s.dx = s.dz = s.dist = 0;
      s.floor = ctx.nav.heightAt(p.x, p.z, p.y - def.hoverMin);
      s.wantedY = p.y;
      s.cruise = 0;
      s.side = hash01(actor.id, 1) < 0.5 ? -1 : 1;
      s.sideLeft = 2 + hash01(actor.id, 2) * 4;
      // Each wasp holds its own height in the band: a flock is layered, not a line.
      s.share = hash01(actor.id, 3);
      s.blocked = 0;
      s.unseen = 0;
      // Not the instant it arrives, and not all of a flock at once.
      s.cooldown = 1 + hash01(actor.id, 4) * 1.6;
      s.shotsLeft = 0;
      s.shotLeft = 0;
      s.shotIndex = 0;
      s.barrel = hash01(actor.id, 5) < 0.5 ? -1 : 1;
      s.runX = -Math.sin(actor.yaw);
      s.runZ = -Math.cos(actor.yaw);
      s.passY = p.y;
      s.passed = 0;
      s.stalled = 0;
      s.idleLeft = 2 + hash01(actor.id, 6) * 5;
      s.hurtGap = 0;
      s.loopLeft = 0;
      s.phase = hash01(actor.id, 7);
      s.clock = s.phase * 10;
      s.beat = s.phase * TAU;
      s.bank = s.pitch = s.lift = s.flare = s.flinch = s.recoil = 0;
      s.lastYaw = actor.yaw;
      s.crashed = 0;
      s.fallTime = s.deadTime = s.corpse = 0;
      s.spin = s.tumble = 0;
      s.puffs = 0;
      buzz = NO_LOOP;
      frame.visible = true;
      frame.position.set(0, 0, 0);
      blur.visible = true;
      plume.visible = true;
      s.dt = 0;
      pose();
    },

    update(dt: number): void {
      state.tick(dt);
      s.clock += dt;
      if (s.hurtGap > 0) s.hurtGap -= dt;
      if (s.cooldown > 0) s.cooldown -= dt;
      const p = actor.position;
      const feet = ctx.player.position;
      s.dx = feet.x - p.x;
      s.dz = feet.z - p.z;
      s.dist = Math.sqrt(s.dx * s.dx + s.dz * s.dz);
      s.unseen = ctx.enemies.hasLineOfSight(actor.id) ? 0 : s.unseen + dt;
      s.floor = ctx.nav.heightAt(p.x, p.z, s.floor);
      s.dt = dt;
      steer();
      fly();
      attack();
      voice();
      pose();
    },

    animate(dt: number): void {
      s.clock += dt;
      // Standing down: the run is gone (the manager freed the token and cut the shriek).
      if (state.state === 'windup' || state.state === 'run') {
        s.shotsLeft = 0;
        if (s.cooldown < 0.9) s.cooldown = 0.9;
        state.go('climb');
      }
      buzz = NO_LOOP;
      drive.set(0, 0, 0);
      actor.velocity.set(0, 0, 0);
      s.flare = damp(s.flare, 0, 8, dt);
      s.dt = dt;
      pose();
    },

    onDamaged(): void {
      flash.hit(1);
      s.flinch = 1;
      if (s.hurtGap <= 0) {
        s.hurtGap = HURT_SOUND_GAP;
        sayOwned(ctx, 'waspHurt', actor.aimPoint, actor.id, 0.9, 1, 1);
      }
    },

    onKilled(info: Readonly<DamageInfo>): number {
      // The staged death: it falls from where it was hit, with what speed it had plus the shove of the
      // hit that killed it. Purely cosmetic — the wreck hurts nobody.
      const p = actor.position;
      fall.copy(actor.velocity).addScaledVector(info.dir, 3);
      fall.y = Math.min(fall.y, 2);
      s.crashed = 0;
      s.fallTime = 0;
      s.deadTime = 0;
      s.spin = actor.yaw;
      s.tumble = 0;
      s.puffs = 0;
      s.flare = 0;
      smoke.reset();
      blur.visible = false;
      plume.visible = false;
      burst(ctx, 'enemySparks', p);
      say(ctx, 'waspHurt', p, 1, 0.75, 2);
      // The manager has just cut everything this actor owned: the dying whine is a new loop, and it
      // ends with the corpse.
      if (ctx.audio.unlocked) {
        loopOptions.position = p;
        loopOptions.owner = actor.id;
        loopOptions.volume = 0.7;
        loopOptions.pitch = 0.95;
        buzz = ctx.audio.loop('waspBuzz', loopOptions);
      } else {
        buzz = NO_LOOP;
      }
      // How long the fall can take on the corpse clock: the drop to the floor below, with room for a
      // world that runs slower than the player (the wreck falls on the world clock).
      const floor = ctx.nav.heightAt(p.x, p.z, s.floor);
      const drop = Math.min(fallSeconds(p.y - floor, fall.y, fallGravity) + 0.4, fallLimit);
      s.corpse = drop / SLOWEST_WORLD + CORPSE_MARGIN;
      return s.corpse;
    },

    updateDying(dt: number, playerDt: number): void {
      s.deadTime += playerDt;
      if (s.crashed === 1) return;
      s.fallTime += dt;
      fallStep(dt);
      if (s.crashed === 1) return;
      // Nothing below it within its time (a fall off the rig): it bursts in the air.
      if (s.fallTime >= fallLimit || s.deadTime >= s.corpse - 1e-3) {
        crash(actor.position, UP, -1);
        return;
      }
      poseWreck(dt);
    },

    onDespawn(): void {
      state.reset('approach');
      flash.reset();
      drive.set(0, 0, 0);
      fall.set(0, 0, 0);
      s.shotsLeft = 0;
      s.crashed = 0;
      s.flare = s.flinch = s.recoil = s.bank = s.pitch = 0;
      buzz = NO_LOOP;
      frame.visible = true;
      blur.visible = true;
      plume.visible = true;
    },
  };
  return behavior;
}

export const waspKind: EnemyKind = {
  type: 'wasp',
  create: createWasp,
};
