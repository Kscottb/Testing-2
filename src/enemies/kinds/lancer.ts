/**
 * LANCER — the tripod sniper. A hub on three long legs with a turning head that is mostly barrel; the
 * lens in its muzzle is the weak point. It looks for a firing position inside its range band with a
 * clear line to its target (a random reachable point of the nav grid + a line test), walks there with
 * a three-legged gait — one foot in the air at a time, the others planted on the world — and plants.
 *
 * With an attack token it charges: a thin laser tracks the target with a little lag for most of the
 * telegraph, then LOCKS — it stops following, turns hazard yellow and the whine jumps — and after the
 * lock time the beam fires along that locked line. The beam is a hitscan of its own: it only hurts a
 * target that is still on the line and not behind cover; the damage goes through combat. After a few
 * shots, when rushed, or when it has lost its line for too long it walks to a new perch.
 *
 * 6 draw calls: hub, head, lens, three legs.
 */
import * as THREE from 'three';
import { COL } from '../../core/constants';
import { clearDamageInfo, makeDamageInfo, makeHitSphere, makeNavPath, makeRayHit, makeSoundOptions } from '../../core/make';
import { approachAngle, clamp, damp, dirToYaw, lerp } from '../../core/math';
import { PALETTE } from '../../core/palette';
import type {
  BeamHandle,
  BeamOptions,
  DamageInfo,
  EnemyActor,
  EnemyBehavior,
  EnemyKind,
  GameContext,
  HitSphere,
  LoopHandle,
  LoopOptions,
  SharedSoundId,
  SurfaceType,
} from '../../core/types';
import { Gait } from '../elite/gait';
import type { Foot } from '../elite/gait';
import {
  LANCER_CHASSIS_GLOW,
  LANCER_HEAD_Y,
  LANCER_HIP_RADIUS,
  LANCER_HIP_Y,
  LANCER_HUB_Y,
  LANCER_LEG_DIRS,
  LANCER_LEG_LENGTH,
  LANCER_LENS_GLOW,
  LANCER_LENS_Z,
  LANCER_PLANT_DROP,
  LANCER_STANCE,
  LANCER_STANCE_PLANTED,
  buildLancer,
} from '../elite/lancerModel';
import { aimLimb } from '../elite/limb';
import { beamHitsBody, trackPoint } from '../elite/lock';
import { setGlow } from '../shared/build';
import { NO_BEAM, NO_LOOP, burst, fxOptions, puff, say, sayOwned } from '../shared/feedback';
import { StateMachine } from '../shared/fsm';
import { HitFlash, StreamTicker } from '../shared/pose';
import { FlowFollower, hash01, turnToward } from '../shared/steer';

/**
 * seek   looking for a perch (it stands while it looks)
 * walk   on its way to one
 * settle planting its feet
 * ready  planted, waiting for its cooldown, a line of fire and a token
 * track  charging: the laser follows the target
 * lock   charging: the laser holds still; the beam fires when this ends
 * recover the moment after the shot
 */
export type LancerState = 'seek' | 'walk' | 'settle' | 'ready' | 'track' | 'lock' | 'recover';

/** What tests may look at on a lancer's behaviour object. */
export interface LancerBehavior extends EnemyBehavior {
  readonly state: LancerState;
  /** Seconds until it may ask for a token again. */
  readonly cooldown: number;
  /** Shots fired from the perch it stands on. */
  readonly shots: number;
  /** The point the laser is on (tracked, then locked). */
  readonly aimAt: Readonly<THREE.Vector3>;
}

// --- behaviour ---------------------------------------------------------------------------------
/** Seconds between two looks for a perch, and how many looks before it settles for less. */
const SEEK_INTERVAL = 0.2;
const SEEK_NEAR_TRIES = 4;
const SEEK_RELAX_TRIES = 8;
const SEEK_GIVE_UP_TRIES = 16;
const WAYPOINT_REACH = 0.55;
const PERCH_REACH = 0.25;
const WALK_TURN_RATE = 4;
/** Seconds of getting nowhere before it looks for another perch, and the longest walk it keeps up. */
const STUCK_SECONDS = 1;
const WALK_MAX_SECONDS = 16;
const HURRY = 1.35;
/** How often it re-tests its line of fire, seconds. */
const LINE_REFRESH = 0.15;
/** Head turn rate while it merely watches (rad/s); while it charges the head follows the laser. */
const HEAD_RATE = 4.5;
const HEAD_PITCH_MIN = -1.2;
const HEAD_PITCH_MAX = 1.2;
/** A head step that reaches any angle at once. */
const SNAP = 10;
/** A line of fire needs both: nothing that blocks sight, nothing that stops the beam (glass, a gate). */
const LINE_MASK = COL.SIGHT | COL.PROJECTILE;
const HURT_SOUND_GAP = 0.16;
const LOOP_REFRESH = 0.1;
const SMOKE_HEALTH = 0.4;

// --- look --------------------------------------------------------------------------------------
const LENS_CHARGED = 14;
const FLASH_GLOW = 7;
const LOCK_COLOR = PALETTE.hazard;

const IMPACT_SOUND: Readonly<Record<SurfaceType, SharedSoundId>> = {
  metal: 'impactMetal',
  plating: 'impactPlating',
  grate: 'impactGrate',
  glass: 'impactGlass',
  energy: 'impactEnergy',
};

const info = makeDamageInfo();
const rayHit = makeRayHit();
const impactSound = makeSoundOptions();
const laserOptions: BeamOptions = { kind: 'lockLaser', color: 0, seconds: 0, owner: 0 };
const shotOptions: BeamOptions = { kind: 'laser', color: 0, seconds: 0.28, owner: 0 };
const loopOptions: LoopOptions = { volume: 0.5, pitch: 1, fadeIn: 0.1, priority: 2, owner: 0 };
const want = new THREE.Vector3();
const candidate = new THREE.Vector3();
const eyeAt = new THREE.Vector3();
const pivot = new THREE.Vector3();
const lensAt = new THREE.Vector3();
const beamDir = new THREE.Vector3();
const beamEnd = new THREE.Vector3();
const hip = new THREE.Vector3();
const toe = new THREE.Vector3();
const front = new THREE.Vector3();

function createLancer(ctx: GameContext, actor: EnemyActor): LancerBehavior {
  const def = actor.def;
  const tuning = def.tuning;
  const telegraph = Math.max(0.35, def.telegraphSeconds);
  const lockSeconds = clamp(tuning.lockSeconds ?? 0.3, 0.05, telegraph - 0.1);
  const trackSeconds = telegraph - lockSeconds;
  const beamRange = tuning.beamRange ?? 90;
  const beamRadius = tuning.beamRadius ?? 0.35;
  const beamKnockback = tuning.beamKnockback ?? 5;
  const shotsPerPerch = Math.max(1, Math.round(tuning.shotsPerPerch ?? 2));
  const trackLag = tuning.trackLag ?? 0.1;
  const rushRange = tuning.rushRange ?? 9;
  const rushCooldown = tuning.rushCooldown ?? 7;
  const plantSeconds = tuning.plantSeconds ?? 0.45;
  const recoverSeconds = tuning.recoverSeconds ?? 0.55;
  const relocateMin = tuning.relocateMin ?? 7;
  const relocateMax = tuning.relocateMax ?? 28;
  const sightPatience = tuning.sightPatience ?? 2.5;
  const flinchKick = tuning.flinchKick ?? 0.6;
  /** Height of the lens over the floor once it has planted: where a perch is judged from. */
  const lensHeight = LANCER_HUB_Y - LANCER_PLANT_DROP + LANCER_HEAD_Y;

  const parts = buildLancer(actor.root, def.accent);
  const { rig, head, lens, legs, chassis, lensGlow } = parts;

  actor.spheres.push(makeHitSphere(0.46, 'body'), makeHitSphere(0.33, 'body'), makeHitSphere(0.2, 'weak'), makeHitSphere(0.3, 'body'));
  const hubSphere = actor.spheres[0] as HitSphere;
  const headSphere = actor.spheres[1] as HitSphere;
  const lensSphere = actor.spheres[2] as HitSphere;
  const bellySphere = actor.spheres[3] as HitSphere;

  const state = new StateMachine<LancerState>('seek');
  const gait = new Gait(LANCER_LEG_DIRS.length);
  gait.stepSeconds = 0.14;
  gait.lift = 0.32;
  gait.lead = 0.17;
  const follower = new FlowFollower();
  const flash = new HitFlash();
  const charge = new StreamTicker();
  const smoke = new StreamTicker();
  const path = makeNavPath();
  const drive = new THREE.Vector3();
  /** The point the laser is on. */
  const aimAt = new THREE.Vector3();
  /**
   * Every number that changes per substep lives in this one object: a captured `let` that holds a
   * fraction costs a heap allocation on every write, a field of an object does not.
   */
  const s = {
    /** Seconds the pose advances by: set before pose(), so that no fraction crosses a call. */
    dt: 0,
    dx: 0,
    dz: 0,
    dist: 0,
    // perch
    seekLeft: 0,
    tries: 0,
    relocating: 0,
    flow: 0,
    waypoint: 0,
    stuck: 0,
    hurry: 1,
    rushLeft: 0,
    // line of fire
    lineLeft: 0,
    clear: 0,
    unseen: 0,
    // attack
    cooldown: 0,
    shots: 0,
    progress: 0,
    // voice
    idleLeft: 0,
    hurtGap: 0,
    loopLeft: 0,
    // pose channels
    clock: 0,
    phase: 0,
    plant: 0,
    hubY: LANCER_HUB_Y,
    headYaw: 0,
    headPitch: 0,
    glow: 0,
    recoil: 0,
    flinch: 0,
    dip: 0,
  };
  let laser: BeamHandle = NO_BEAM;
  let whine: LoopHandle = NO_LOOP;

  const planted = (): boolean => state.state !== 'seek' && state.state !== 'walk';
  const charging = (): boolean => state.state === 'track' || state.state === 'lock';

  /** Is there a line of fire to the target from a lancer planted at `at`? */
  const clearFrom = (at: THREE.Vector3): boolean => {
    eyeAt.set(at.x, at.y + lensHeight, at.z);
    return ctx.collision.lineOfSight(eyeAt, ctx.player.center, LINE_MASK);
  };

  // --- pose --------------------------------------------------------------------------------------
  // Computed in short steps rather than one long function: the engine only inlines the small vector
  // and maths helpers into a caller of modest size, and every call it does not inline boxes its
  // fractional arguments on the heap.

  /** World pivot of the head into `pivot`, the unit direction it looks in into `beamDir`, the lens into `lensAt`. */
  const sight = (): void => {
    const p = actor.position;
    const cosPitch = Math.cos(s.headPitch);
    pivot.set(p.x, p.y + s.hubY + LANCER_HEAD_Y, p.z);
    beamDir.set(-Math.sin(s.headYaw) * cosPitch, Math.sin(s.headPitch), -Math.cos(s.headYaw) * cosPitch);
    lensAt.copy(pivot).addScaledVector(beamDir, -LANCER_LENS_Z);
  };

  /** Aim point, hit spheres and root from position / yaw / the head. */
  const place = (): void => {
    const p = actor.position;
    s.hubY = LANCER_HUB_Y - s.plant * LANCER_PLANT_DROP - s.dip * 0.1 - s.flinch * 0.05;
    const hubY = p.y + s.hubY;
    actor.aimPoint.set(p.x, hubY, p.z);
    hubSphere.center.set(p.x, hubY, p.z);
    bellySphere.center.set(p.x, hubY - 0.52, p.z);
    sight();
    headSphere.center.copy(pivot).addScaledVector(beamDir, 0.12);
    lensSphere.center.copy(pivot).addScaledVector(beamDir, -LANCER_LENS_Z - 0.06);
    actor.root.position.copy(p);
    actor.root.rotation.y = actor.yaw;
    rig.position.y = s.hubY;
  };

  /** Rest points of the feet in the world, the gait, and each leg hung between its hip and its foot. */
  const poseLegs = (): void => {
    const dt = s.dt;
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const stance = lerp(LANCER_STANCE, LANCER_STANCE_PLANTED, s.plant);
    gait.threshold = planted() ? 0.18 : 0.42;
    for (let i = 0; i < legs.length; i++) {
      const dir = LANCER_LEG_DIRS[i] as readonly [number, number];
      const lx = dir[0] * stance;
      const lz = dir[1] * stance;
      (gait.rests[i] as THREE.Vector3).set(p.x + lx * cos + lz * sin, p.y, p.z - lx * sin + lz * cos);
    }
    const before = gait.moving;
    gait.dt = dt;
    gait.update(actor.velocity);
    // A foot that has just lifted off comes down on the floor that is THERE (stairs, ramps).
    if (gait.moving >= 0 && gait.moving !== before) {
      const to = (gait.feet[gait.moving] as Foot).to;
      to.y = ctx.nav.heightAt(to.x, to.z, p.y);
    }
    if (gait.landed >= 0) s.dip = 1;
    s.dip = s.dip > 0.004 ? s.dip * Math.exp(-14 * dt) : 0;
    for (let i = 0; i < legs.length; i++) {
      const dir = LANCER_LEG_DIRS[i] as readonly [number, number];
      const at = (gait.feet[i] as Foot).at;
      const wx = at.x - p.x;
      const wz = at.z - p.z;
      hip.set(dir[0] * LANCER_HIP_RADIUS, s.hubY + LANCER_HIP_Y, dir[1] * LANCER_HIP_RADIUS);
      toe.set(wx * cos - wz * sin, at.y - p.y, wx * sin + wz * cos);
      // The knee arches up and outward.
      front.set(dir[0] * 0.55, 1, dir[1] * 0.55);
      aimLimb(legs[i] as THREE.Mesh, hip, toe, front, LANCER_LEG_LENGTH);
    }
  };

  /** Head, lens and lights. */
  const poseHead = (): void => {
    const dt = s.dt;
    const hit = flash.update(dt);
    s.flinch = s.flinch > 0.004 ? s.flinch * Math.exp(-9 * dt) : 0;
    s.recoil = s.recoil > 0.004 ? s.recoil * Math.exp(-7 * dt) : 0;
    // Component by component: three fractions handed to Euler.set() would be boxed on the way.
    const turn = head.rotation;
    turn.x = s.headPitch + s.recoil * 0.22 + s.flinch * 0.12;
    turn.y = s.headYaw - actor.yaw;
    turn.z = s.flinch * 0.1;
    head.position.z = s.recoil * 0.14;
    rig.rotation.x = s.recoil * 0.06;
    // The lens heats from its accent to the lock colour as the charge builds.
    const locked = state.state === 'lock' ? 1 : 0;
    s.glow = damp(s.glow, charging() ? 0.25 + s.progress * 0.75 : 0, 14, dt);
    lens.scale.setScalar(1 + s.glow * 0.25 + locked * 0.15);
    setGlow(lensGlow, locked === 1 ? LOCK_COLOR : def.accent, lerp(LANCER_LENS_GLOW, LENS_CHARGED, s.glow) * (1 - s.flinch * 0.4) + hit * FLASH_GLOW);
    chassis.emissiveIntensity = LANCER_CHASSIS_GLOW + s.glow * 3 + hit * FLASH_GLOW;
  };

  /** Pose everything for a step of `s.dt` seconds (a field: see the note on `s`). */
  const pose = (): void => {
    s.plant = damp(s.plant, planted() ? 1 : 0, 9, s.dt);
    place();
    poseLegs();
    poseHead();
  };

  /** Turn the head toward the world point `at` by at most `step` radians (SNAP = onto it at once). */
  const lookAt = (at: THREE.Vector3, step: number): void => {
    const p = actor.position;
    const ex = at.x - p.x;
    const ez = at.z - p.z;
    const flat = Math.sqrt(ex * ex + ez * ez);
    if (flat < 0.2) return;
    const yaw = dirToYaw(ex, ez);
    const pitch = clamp(Math.atan2(at.y - (p.y + s.hubY + LANCER_HEAD_Y), flat), HEAD_PITCH_MIN, HEAD_PITCH_MAX);
    s.headYaw = approachAngle(s.headYaw, yaw, step);
    s.headPitch = s.headPitch + clamp(pitch - s.headPitch, -step, step);
  };

  // --- the shot -----------------------------------------------------------------------------------

  /** The laser line as it stands: lens -> through aimAt -> the first thing the beam would stop at. */
  const line = (): number => {
    sight();
    let reach = beamRange;
    if (ctx.collision.raycast(lensAt, beamDir, beamRange, COL.PROJECTILE, rayHit)) reach = rayHit.distance;
    else rayHit.boxId = -1;
    beamEnd.copy(lensAt).addScaledVector(beamDir, reach);
    return reach;
  };

  const stopCharge = (): void => {
    laser.stop();
    laser = NO_BEAM;
    whine.stop(0.06);
    whine = NO_LOOP;
    s.progress = 0;
  };

  /** The charge is called off: token back, laser off, and it waits `pause` seconds before the next. */
  const abortCharge = (pause: number): void => {
    stopCharge();
    ctx.enemies.releaseAttackToken(actor.id);
    if (pause > s.cooldown) s.cooldown = pause;
    state.go('ready');
  };

  const beginCharge = (): void => {
    // The laser comes on where the head is looking and swings onto the target from there.
    sight();
    aimAt.copy(lensAt).addScaledVector(beamDir, Math.max(2, Math.sqrt(s.dist * s.dist + 1)));
    laserOptions.color = def.accent;
    laserOptions.owner = actor.id;
    line();
    laser = ctx.fx.beam(lensAt, beamEnd, laserOptions);
    laser.setIntensity(0.3);
    charge.reset();
    s.progress = 0;
    s.loopLeft = 0;
    sayOwned(ctx, 'lancerTelegraph', lensAt, actor.id, 1, 1, 2);
    state.go('track');
  };

  /** The whine of the charge: started lazily, rising with it. */
  const whineUp = (dt: number, pitch: number): void => {
    s.loopLeft -= dt;
    if (s.loopLeft > 0) return;
    s.loopLeft = LOOP_REFRESH;
    if (!whine.active && ctx.audio.unlocked) {
      loopOptions.position = lensAt;
      loopOptions.owner = actor.id;
      loopOptions.volume = 0.5;
      loopOptions.pitch = pitch;
      whine = ctx.audio.loop('lancerLaser', loopOptions);
    }
    if (whine.active) {
      whine.setPosition(lensAt);
      whine.setVolume(0.45 + s.progress * 0.45, LOOP_REFRESH);
      whine.setPitch(pitch);
    }
  };

  /** Laser, sparks at the lens and the pulsing light of a charge in progress. */
  const showCharge = (dt: number, intensity: number): void => {
    lookAt(aimAt, SNAP);
    line();
    if (!laser.active) {
      // The pool had no beam to spare a moment ago, or the handle was cancelled: ask again.
      laser = ctx.fx.beam(lensAt, beamEnd, laserOptions);
      if (state.state === 'lock') laser.setColor(LOCK_COLOR);
    }
    laser.set(lensAt, beamEnd);
    laser.setIntensity(intensity);
    if (charge.due(dt)) {
      const o = fxOptions();
      o.charge = s.progress;
      o.dir.copy(beamDir);
      o.normal.copy(beamDir);
      puff(ctx, 'lancerCharge', lensAt);
      // Keyed: one pooled light that pulses with the charge, refreshed in place.
      ctx.fx.lightFlash(lensAt, state.state === 'lock' ? LOCK_COLOR : def.accent, 0.5 + s.progress, 5, 0.16, actor.id);
    }
  };

  /** The mark of the beam where it met the world: the shared impact burst and sound, a burn, a flash. */
  const scar = (): void => {
    if (rayHit.boxId < 0) return;
    const o = fxOptions();
    o.normal.copy(rayHit.normal);
    o.dir.copy(rayHit.normal);
    o.color = def.accent;
    ctx.fx.spawn('impactLaser', beamEnd, o);
    impactSound.volume = 1;
    impactSound.pitch = 1;
    impactSound.delay = 0;
    impactSound.priority = 2;
    impactSound.owner = 0;
    ctx.audio.playAt(IMPACT_SOUND[rayHit.surface], beamEnd, impactSound);
    ctx.fx.decal('plasmaBurn', beamEnd, rayHit.normal, 0.7, rayHit.boxId);
    ctx.fx.lightFlash(beamEnd, def.accent, 1.6, 6, 0.2);
  };

  const fire = (): void => {
    const player = ctx.player;
    const reach = line();
    // Still on the locked line, and nothing between the lens and him: only then does it hurt.
    if (ctx.enemies.canAttack) {
      const at = beamHitsBody(lensAt, beamDir, reach, player.position, player.height, beamRadius + player.halfWidth);
      if (at >= 0) {
        clearDamageInfo(info);
        info.amount = def.damage;
        info.type = 'laser';
        info.faction = 'enemy';
        info.sourceId = actor.id;
        info.weapon = 'enemy';
        info.knockback = beamKnockback;
        info.dir.copy(beamDir);
        info.point.copy(lensAt).addScaledVector(beamDir, at);
        ctx.combat.applyDamage(player.targetId, info);
      }
    }
    stopCharge();
    shotOptions.color = def.accent;
    ctx.fx.beam(lensAt, beamEnd, shotOptions);
    const o = fxOptions();
    o.dir.copy(beamDir);
    o.normal.copy(beamDir);
    puff(ctx, 'lancerMuzzle', lensAt);
    sayOwned(ctx, 'lancerAttack', lensAt, actor.id, 1, 1, 3);
    ctx.fx.lightFlash(lensAt, def.accent, 2, 9, 0.22);
    scar();
    s.recoil = 1;
    s.shots++;
    ctx.enemies.releaseAttackToken(actor.id);
    s.cooldown = def.attackCooldown * (0.9 + ctx.rng.next() * 0.3);
    state.go('recover');
  };

  // --- the perch ---------------------------------------------------------------------------------

  /** Give up the perch it stands on and look for another. */
  const relocate = (hurry: number): void => {
    s.relocating = 1;
    s.tries = 0;
    s.seekLeft = 0;
    s.hurry = hurry;
    s.shots = 0;
    state.go('seek');
  };

  const setOut = (): void => {
    s.waypoint = 0;
    s.stuck = 0;
    follower.reset();
    if (s.relocating === 1) {
      burst(ctx, 'lancerRelocate', actor.position);
      sayOwned(ctx, 'lancerRelocate', actor.aimPoint, actor.id, 1, 1, 1);
    }
    state.go('walk');
  };

  /** One look for a perch: a reachable point in the range band with a line of fire, not a march away. */
  const seek = (dt: number): void => {
    s.seekLeft -= dt;
    if (s.seekLeft > 0) return;
    s.seekLeft = SEEK_INTERVAL;
    const p = actor.position;
    // A machine that already stands in its band with a clear line plants where it is.
    if (s.relocating === 0 && s.dist >= def.rangeMin * 0.85 && s.dist <= def.rangeMax && clearFrom(p)) {
      state.go('settle');
      return;
    }
    s.tries++;
    if (s.tries > SEEK_GIVE_UP_TRIES) {
      // No perch to be had: close in along the flow until there is a line, or stand where it is.
      s.flow = 1;
      setOut();
      return;
    }
    const shrink = s.tries <= SEEK_RELAX_TRIES ? 1 : 0.55;
    if (!ctx.nav.randomPointInAnnulus(ctx.player.position, def.rangeMin * shrink, def.rangeMax * 0.92, ctx.rng, candidate)) return;
    const ex = candidate.x - p.x;
    const ez = candidate.z - p.z;
    const far = ex * ex + ez * ez;
    if (s.relocating === 1 && far < relocateMin * relocateMin) return;
    if (s.tries <= SEEK_NEAR_TRIES && far > relocateMax * relocateMax) return;
    if (!clearFrom(candidate)) return;
    if (!ctx.nav.findPath(p, candidate, path) || path.count === 0) return;
    s.flow = 0;
    setOut();
  };

  /** On its way: along the path to the perch, or (without one) along the flow toward the target. */
  const walk = (dt: number): void => {
    const p = actor.position;
    const speed = actor.speed * s.hurry;
    if (s.flow === 1) {
      want.copy(follower.sample(ctx.nav, p, ctx.player.position, WALK_TURN_RATE, dt));
      s.lineLeft -= dt;
      if (s.lineLeft <= 0) {
        s.lineLeft = LINE_REFRESH * 2;
        if (!follower.reachable || (s.dist <= def.rangeMax * 0.85 && clearFrom(p))) {
          state.go('settle');
          return;
        }
      }
    } else {
      const at = path.points[s.waypoint] as THREE.Vector3;
      let wx = at.x - p.x;
      let wz = at.z - p.z;
      let d = Math.sqrt(wx * wx + wz * wz);
      // The perch itself is reached more exactly than the corners on the way: its line of fire was tested THERE.
      if (d < (s.waypoint >= path.count - 1 ? PERCH_REACH : WAYPOINT_REACH)) {
        s.waypoint++;
        if (s.waypoint >= path.count) {
          state.go('settle');
          return;
        }
        const next = path.points[s.waypoint] as THREE.Vector3;
        wx = next.x - p.x;
        wz = next.z - p.z;
        d = Math.sqrt(wx * wx + wz * wz);
      }
      if (d > 1e-4) want.set(wx / d, 0, wz / d);
      else want.set(0, 0, 0);
    }
    drive.set(want.x * speed, 0, want.z * speed);
    ctx.enemies.moveGround(actor, drive, dt);
    const v = actor.velocity;
    const achieved = Math.sqrt(v.x * v.x + v.z * v.z);
    actor.yaw = turnToward(actor.yaw, v.x, v.z, WALK_TURN_RATE, dt);
    s.stuck = achieved < speed * 0.3 ? s.stuck + dt : 0;
    if (s.stuck > STUCK_SECONDS || state.time > WALK_MAX_SECONDS) {
      // Something is in the way (or the perch is a march away): stand here if that will do, else look again.
      s.stuck = 0;
      if (s.dist <= def.rangeMax && clearFrom(p)) state.go('settle');
      else relocate(1);
    }
  };

  /** Planted and waiting: keep an eye on the line of fire, the target's distance, and the token. */
  const watch = (dt: number): void => {
    const p = actor.position;
    s.lineLeft -= dt;
    if (s.lineLeft <= 0) {
      s.lineLeft = LINE_REFRESH;
      // Judged from the lens, like the perch was: the hub sits lower and a crate at its feet must not blind it.
      s.clear = clearFrom(p) ? 1 : 0;
    }
    s.unseen = s.clear === 1 ? 0 : s.unseen + dt;
    if (s.unseen > sightPatience) {
      s.unseen = 0;
      relocate(1);
    } else if (s.dist < rushRange && s.rushLeft <= 0 && actor.stun <= 0) {
      // Rushed: it does not stand and wait for the knife. Once — then it stands its ground for a while.
      s.rushLeft = rushCooldown;
      relocate(HURRY);
    } else if (
      s.cooldown <= 0 &&
      actor.stun <= 0 &&
      s.clear === 1 &&
      s.dist <= beamRange * 0.9 &&
      ctx.enemies.canAttack &&
      ctx.enemies.tryAcquireAttackToken(actor.id)
    ) {
      beginCharge();
    }
  };

  /** One step of the state machine while it stands (everything except 'walk'). */
  const stand = (dt: number): void => {
    switch (state.state) {
      case 'seek':
        seek(dt);
        break;
      case 'settle':
        if (state.time >= plantSeconds) {
          s.relocating = 0;
          s.hurry = 1;
          s.lineLeft = 0;
          s.unseen = 0;
          state.go('ready');
        }
        break;
      case 'ready':
        watch(dt);
        break;
      case 'track':
        if (actor.stun > 0 || !ctx.enemies.canAttack) {
          abortCharge(0.8);
          break;
        }
        s.progress = clamp(state.time / trackSeconds, 0, 1);
        trackPoint(aimAt, ctx.player.center, trackLag, dt);
        showCharge(dt, 0.3 + 0.5 * s.progress);
        whineUp(dt, 0.8 + 0.45 * s.progress);
        if (state.time >= trackSeconds) {
          // LOCK: the line stops following. This is the moment to get off it.
          state.go('lock');
          laser.setColor(LOCK_COLOR);
          laser.setIntensity(1);
          sayOwned(ctx, 'lancerLock', lensAt, actor.id, 1, 1, 3);
          s.loopLeft = 0;
        }
        break;
      case 'lock':
        if (actor.stun > 0 || !ctx.enemies.canAttack) {
          abortCharge(0.8);
          break;
        }
        s.progress = 1;
        showCharge(dt, 1);
        whineUp(dt, 1.6);
        if (state.time >= lockSeconds) fire();
        break;
      case 'recover':
        if (state.time >= recoverSeconds) {
          if (s.shots >= shotsPerPerch) relocate(1);
          else state.go('ready');
        }
        break;
      default:
        break;
    }
  };

  /** Where the head looks when it is not on the laser. */
  const gaze = (dt: number): void => {
    if (charging()) return;
    if (state.state === 'walk') {
      // Eyes on the road: the barrel swings to where it is going, level.
      s.headYaw = approachAngle(s.headYaw, actor.yaw, HEAD_RATE * dt);
      s.headPitch = damp(s.headPitch, 0, 6, dt);
    } else if (s.clear === 1 || state.state === 'recover') {
      lookAt(ctx.player.center, HEAD_RATE * dt);
    } else {
      // No line: it sweeps the place its target was last heading for.
      const sweep = dirToYaw(s.dx, s.dz) + Math.sin(s.clock * 0.9 + s.phase * 6) * 0.5;
      s.headYaw = approachAngle(s.headYaw, sweep, HEAD_RATE * 0.5 * dt);
      s.headPitch = damp(s.headPitch, 0, 4, dt);
    }
  };

  /** Idle chatter and damage smoke. */
  const voice = (dt: number): void => {
    if (state.state === 'ready') {
      s.idleLeft -= dt;
      if (s.idleLeft <= 0) {
        s.idleLeft = 5 + ctx.cosmeticRng.next() * 6;
        sayOwned(ctx, 'lancerIdle', actor.aimPoint, actor.id, 0.8, 1, 0);
      }
    }
    if (actor.hp < actor.maxHp * SMOKE_HEALTH && smoke.due(dt)) {
      const o = fxOptions();
      o.velocity.copy(actor.velocity);
      puff(ctx, actor.hp < actor.maxHp * 0.2 ? 'enemySparks' : 'enemySmoke', actor.aimPoint);
    }
  };

  const behavior: LancerBehavior = {
    get state(): LancerState {
      return state.state;
    },
    get cooldown(): number {
      return s.cooldown;
    },
    get shots(): number {
      return s.shots;
    },
    get aimAt(): Readonly<THREE.Vector3> {
      return aimAt;
    },

    onSpawn(): void {
      const p = actor.position;
      state.reset('seek');
      follower.reset();
      flash.reset();
      charge.reset();
      smoke.reset();
      drive.set(0, 0, 0);
      path.count = 0;
      s.dx = ctx.player.position.x - p.x;
      s.dz = ctx.player.position.z - p.z;
      s.dist = Math.sqrt(s.dx * s.dx + s.dz * s.dz);
      s.seekLeft = hash01(actor.id, 1) * SEEK_INTERVAL;
      s.tries = 0;
      s.relocating = 0;
      s.flow = 0;
      s.waypoint = 0;
      s.stuck = 0;
      s.hurry = 1;
      s.rushLeft = 0;
      s.lineLeft = 0;
      s.clear = 0;
      s.unseen = 0;
      // Not the instant it has planted, and not all of a group at once.
      s.cooldown = 0.6 + hash01(actor.id, 2) * 1.2;
      s.shots = 0;
      s.progress = 0;
      s.idleLeft = 2 + hash01(actor.id, 3) * 5;
      s.hurtGap = 0;
      s.loopLeft = 0;
      s.phase = hash01(actor.id, 4);
      s.clock = s.phase * 10;
      s.plant = 0;
      s.hubY = LANCER_HUB_Y;
      s.headYaw = actor.yaw;
      s.headPitch = 0;
      s.glow = s.recoil = s.flinch = s.dip = 0;
      aimAt.copy(ctx.player.center);
      laser = NO_BEAM;
      whine = NO_LOOP;
      // Every foot on its rest point: the gait starts from a standing machine.
      const sin = Math.sin(actor.yaw);
      const cos = Math.cos(actor.yaw);
      for (let i = 0; i < legs.length; i++) {
        const dir = LANCER_LEG_DIRS[i] as readonly [number, number];
        const lx = dir[0] * LANCER_STANCE;
        const lz = dir[1] * LANCER_STANCE;
        (gait.rests[i] as THREE.Vector3).set(p.x + lx * cos + lz * sin, p.y, p.z - lx * sin + lz * cos);
      }
      gait.plant();
      s.dt = 0;
      pose();
    },

    update(dt: number): void {
      state.tick(dt);
      s.clock += dt;
      if (s.hurtGap > 0) s.hurtGap -= dt;
      if (s.cooldown > 0) s.cooldown -= dt;
      // The time it stands its ground after it was rushed runs on the perch, not on the way there.
      if (s.rushLeft > 0 && state.state !== 'seek' && state.state !== 'walk') s.rushLeft -= dt;
      const p = actor.position;
      const feet = ctx.player.position;
      s.dx = feet.x - p.x;
      s.dz = feet.z - p.z;
      s.dist = Math.sqrt(s.dx * s.dx + s.dz * s.dz);
      if (state.state === 'walk' && actor.stun <= 0) {
        walk(dt);
      } else {
        // Standing (or stunned in its tracks): knockback and separation still move it.
        drive.set(0, 0, 0);
        ctx.enemies.moveGround(actor, drive, dt);
        stand(dt);
      }
      gaze(dt);
      voice(dt);
      s.dt = dt;
      pose();
    },

    animate(dt: number): void {
      s.clock += dt;
      // Standing down: the charge is gone (the manager freed the token and cut the laser and the whine).
      if (charging()) {
        s.progress = 0;
        if (s.cooldown < 0.8) s.cooldown = 0.8;
        state.go('ready');
      }
      laser = NO_BEAM;
      whine = NO_LOOP;
      drive.set(0, 0, 0);
      actor.velocity.set(0, 0, 0);
      s.headPitch = damp(s.headPitch, 0, 4, dt);
      s.dt = dt;
      pose();
    },

    onDamaged(): void {
      flash.hit(1);
      s.flinch = 1;
      // A hit throws the laser off its target for a moment (not once it has locked).
      if (state.state === 'track') {
        aimAt.x += (ctx.rng.next() * 2 - 1) * flinchKick;
        aimAt.y += (ctx.rng.next() * 2 - 1) * flinchKick * 0.5;
        aimAt.z += (ctx.rng.next() * 2 - 1) * flinchKick;
      }
      if (s.hurtGap <= 0) {
        s.hurtGap = HURT_SOUND_GAP;
        sayOwned(ctx, 'lancerHurt', actor.aimPoint, actor.id, 0.9, 1, 1);
      }
    },

    onKilled(_info: Readonly<DamageInfo>): void {
      burst(ctx, 'deathLancer', actor.aimPoint);
      // No owner: the despawn that follows in this call stack cuts everything the actor owns.
      say(ctx, 'lancerDeath', actor.aimPoint, 1, 1, 2);
    },

    onDespawn(): void {
      state.reset('seek');
      flash.reset();
      follower.reset();
      drive.set(0, 0, 0);
      path.count = 0;
      s.shots = 0;
      s.progress = 0;
      s.glow = s.recoil = s.flinch = s.dip = 0;
      laser = NO_BEAM;
      whine = NO_LOOP;
    },
  };
  return behavior;
}

export const lancerKind: EnemyKind = {
  type: 'lancer',
  create: createLancer,
};
