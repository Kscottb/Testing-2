/**
 * BULWARK — the heavy assault frame. A broad armoured torso on two reverse-jointed legs, mortar tubes on
 * its shoulders and a projected energy shield across its front. It is slow and it turns slowly: the way
 * to kill it is to get around it, to the reactor vents on its back (the weak points).
 *
 *   Shield   Every hit that arrives from inside the frontal arc is soaked by the shield pool, whatever
 *            it struck (shield plates are hit spheres too, so shots visibly stop at the barrier), and
 *            is reported as a shield hit. The pool recharges after a quiet delay. The hit that empties
 *            it BREAKS it: the frame staggers, open and helpless, and the shield stays down until it
 *            has recharged to a good part of its pool.
 *   Mortars  With an attack token it braces and lobs a volley of shells with a fixed flight time: the
 *            first at where its target will be, the next at where he stands. Combat flies them and
 *            draws their landing markers.
 *   Stomp    A target that comes close gets a telegraphed stomp: a shock ring runs out along the floor
 *            from its feet. The ring drawn on the floor IS the damage front; a jump clears it.
 *   Enrage   Below a share of its health everything comes faster.
 *
 * The stagger is its own state (it never touches actor.stun). It walks on the nav grid with its centre
 * and keeps its much wider body out of walls with overlap probes of the collision world.
 *
 * 8 draw calls: hull, mortar tubes, two thighs, two shins, reactor vents, shield.
 */
import * as THREE from 'three';
import { COL } from '../../core/constants';
import { clearDamageInfo, makeDamageInfo, makeHitSphere, makeRayHit } from '../../core/make';
import { clamp, damp } from '../../core/math';
import type {
  Aabb,
  DamageInfo,
  DamageResult,
  EnemyActor,
  EnemyBehavior,
  EnemyKind,
  GameContext,
  HitSphere,
  LoopHandle,
  LoopOptions,
  ProjectileOptions,
  TelegraphHandle,
  TelegraphOptions,
} from '../../core/types';
import {
  BULWARK_ANKLE,
  BULWARK_CHASSIS_GLOW,
  BULWARK_HIP_X,
  BULWARK_HIP_Y,
  BULWARK_SHIELD_GLOW,
  BULWARK_SHIELD_Y,
  BULWARK_SHIN,
  BULWARK_STANCE,
  BULWARK_THIGH,
  BULWARK_TUBE_LENGTH,
  BULWARK_TUBE_REST,
  BULWARK_TUBE_X,
  BULWARK_TUBE_Y,
  BULWARK_TUBE_Z,
  BULWARK_VENT_GLOW,
  BULWARK_VENT_X,
  BULWARK_VENT_Y,
  BULWARK_VENT_Z,
  buildBulwark,
} from '../elite/bulwarkModel';
import { Gait } from '../elite/gait';
import type { Foot } from '../elite/gait';
import { aimLimb, solveKnee } from '../elite/limb';
import { leadGround, lobVelocity } from '../elite/mortar';
import { inShieldArc, makeShieldPool, regenShield, resetShield, soakShield } from '../elite/shield';
import { shockFront, shockReaches, shockSweeps } from '../elite/shock';
import { setGlow } from '../shared/build';
import { NO_LOOP, NO_TELEGRAPH, burst, fxOptions, puff, say, sayOwned } from '../shared/feedback';
import { StateMachine } from '../shared/fsm';
import { HitFlash, StreamTicker } from '../shared/pose';
import { FlowFollower, facingError, hash01, turnToward } from '../shared/steer';

/**
 * idle         walking or standing, nothing in progress
 * mortarWindup braced, tubes up: the volley is coming
 * volley       lobbing its shells
 * stompWindup  one foot raised over the filling circle on the floor
 * ring         the shock front is running out
 * recover      the moment after an attack
 * stagger      its shield has just been broken
 */
export type BulwarkAttack = 'idle' | 'mortarWindup' | 'volley' | 'stompWindup' | 'ring' | 'recover' | 'stagger';

/** What tests may look at on a bulwark's behaviour object. */
export interface BulwarkBehavior extends EnemyBehavior {
  readonly attack: BulwarkAttack;
  /** Points left in the shield pool, and whether it is online. */
  readonly shield: number;
  readonly shieldUp: boolean;
  readonly staggered: boolean;
  readonly enraged: boolean;
  /** Seconds until it may ask for a token again, and until it may stomp again. */
  readonly cooldown: number;
  readonly stompCooldown: number;
  /** Radius of the shock front right now (0 = none). */
  readonly front: number;
}

// --- behaviour ---------------------------------------------------------------------------------
/** How fast the heading it walks along may swing (rad/s): corners of the flow are rounded. */
const HEADING_RATE = 2.5;
/** It only walks when it faces within this of where it is going (radians), at full speed within half of it. */
const WALK_CONE = 1.1;
/** It lobs at a target it cannot see while he is closer than this (it hears him). */
const BLIND_RANGE = 30;
/** A stomp needs its target within this height of its own floor. */
const STOMP_LEVEL = 2.2;
const RECOVER_SECONDS = 0.55;
/** Seconds before it braces again after a volley of which no shell found a free arc. */
const NO_ARC_RETRY = 1.5;
/** Seconds between two looks for a free mortar arc while it waits to fire. */
const ARC_REFRESH = 0.4;
/** After a stagger it does not attack for this long. */
const STAGGER_GRACE = 0.9;
/** Half width of the body box that must stay out of walls, and how far ahead it is probed. */
const BODY_HALF = 1.05;
const BODY_LOOK = 0.5;
/** Chord length in seconds with which a mortar arc is tested against the world. */
const ARC_STEP = 0.1;
const HURT_SOUND_GAP = 0.25;
const LOOP_REFRESH = 0.1;
/** Footfall: camera trauma and the radius it is felt in. */
const STEP_SHAKE = 0.2;
const STEP_SHAKE_RADIUS = 14;

// --- look --------------------------------------------------------------------------------------
const FLASH_GLOW = 6;
const TUBE_RAISED = 1.2;

const info = makeDamageInfo();
const rayHit = makeRayHit();
const shell: ProjectileOptions & { position: THREE.Vector3; velocity: THREE.Vector3 } = {
  kind: 'mortar',
  position: new THREE.Vector3(),
  velocity: new THREE.Vector3(),
  faction: 'enemy',
  ownerId: 0,
  damage: 0,
  weapon: 'enemy',
  gravity: 0,
  splashRadius: 0,
  splashDamage: 0,
  landingTelegraph: 0,
};
const marker: TelegraphOptions & { position: THREE.Vector3 } = { kind: 'circle', position: new THREE.Vector3(), radius: 1, seconds: 0, owner: 0 };
const servoOptions: LoopOptions = { volume: 0.4, pitch: 1, fadeIn: 0.3, priority: 2, owner: 0 };
const humOptions: LoopOptions = { volume: 0.3, pitch: 1, fadeIn: 0.4, priority: 1, owner: 0 };
const body: Aabb = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
const DOWN = new THREE.Vector3(0, -1, 0);
/** Knees bend backward; shins face forward. Model space. */
const KNEE_BEND = new THREE.Vector3(0, 0.15, 1).normalize();
const SHIN_FRONT = new THREE.Vector3(0, 0, -1);
const want = new THREE.Vector3();
const probe = new THREE.Vector3();
const muzzle = new THREE.Vector3();
const target = new THREE.Vector3();
const lob = new THREE.Vector3();
const chord = new THREE.Vector3();
const at = new THREE.Vector3();
const hip = new THREE.Vector3();
const knee = new THREE.Vector3();
const ankle = new THREE.Vector3();

function createBulwark(ctx: GameContext, actor: EnemyActor): BulwarkBehavior {
  const def = actor.def;
  const tuning = def.tuning;
  const shieldHp = Math.max(0, tuning.shieldHp ?? 250);
  const shieldRegenDelay = tuning.shieldRegenDelay ?? 5;
  const shieldRegenRate = tuning.shieldRegenRate ?? 45;
  const shieldArc = clamp(tuning.shieldArc ?? 1.05, 0.2, 1.5);
  const shieldRestore = clamp(tuning.shieldRestore ?? 0.4, 0.05, 1);
  const staggerSeconds = tuning.staggerSeconds ?? 2.5;
  const mortarRadius = tuning.mortarRadius ?? 4.5;
  const mortarCount = Math.max(1, Math.round(tuning.mortarCount ?? 2));
  const mortarSeconds = Math.max(0.5, tuning.mortarSeconds ?? 1.4);
  const mortarWindup = Math.max(0.35, tuning.mortarWindup ?? 0.8);
  const mortarInterval = Math.max(0.1, tuning.mortarInterval ?? 0.4);
  const mortarMinRange = tuning.mortarMinRange ?? 5.5;
  const mortarLead = tuning.mortarLead ?? 0.85;
  const mortarScatter = tuning.mortarScatter ?? 1.1;
  const mortarGravity = tuning.mortarGravity ?? 22;
  const mortarLowGravity = tuning.mortarLowGravity ?? 9;
  const stompRange = tuning.stompRange ?? 4.5;
  const stompRadius = tuning.stompRadius ?? 6.5;
  const stompDamage = tuning.stompDamage ?? 30;
  const stompWindup = Math.max(0.35, tuning.stompWindup ?? 0.7);
  const stompCooldown = tuning.stompCooldown ?? 5;
  const stompSpeed = Math.max(1, tuning.stompSpeed ?? 13);
  const stompHeight = tuning.stompHeight ?? 0.7;
  const stompKnockback = tuning.stompKnockback ?? 9;
  const turnRate = tuning.turnRate ?? 1.3;
  const enrageHealth = tuning.enrageHealth ?? 0.3;
  const enrageCooldownMul = tuning.enrageCooldownMul ?? 0.6;
  const enrageMortars = Math.max(0, Math.round(tuning.enrageMortars ?? 1));
  const enrageSpeedMul = tuning.enrageSpeedMul ?? 1.3;
  const deathSeconds = Math.max(0.2, tuning.deathSeconds ?? 1.1);

  const parts = buildBulwark(actor.root, def.accent, shieldArc);
  const { frame, tubes, shield, thighs, shins, chassis, ventGlow, shieldGlow } = parts;

  actor.spheres.push(
    makeHitSphere(0.95, 'body'),
    makeHitSphere(0.7, 'body'),
    makeHitSphere(0.45, 'armor'),
    makeHitSphere(0.45, 'armor'),
    makeHitSphere(0.48, 'armor'),
    makeHitSphere(0.48, 'armor'),
    makeHitSphere(0.3, 'weak'),
    makeHitSphere(0.3, 'weak'),
    makeHitSphere(1.1, 'shield'),
    makeHitSphere(0.9, 'shield'),
    makeHitSphere(0.9, 'shield'),
    makeHitSphere(0.85, 'shield'),
  );
  const spheres = actor.spheres;
  /** Where each sphere sits in model space (x right, y up from the floor, z back), in the order above. */
  const SPHERE_AT: readonly (readonly [number, number, number])[] = [
    [0, BULWARK_HIP_Y + 0.85, 0.05],
    [0, BULWARK_HIP_Y - 0.05, 0],
    [-0.6, 0.75, 0.3],
    [0.6, 0.75, 0.3],
    [-1.1, BULWARK_HIP_Y + 1.05, 0.05],
    [1.1, BULWARK_HIP_Y + 1.05, 0.05],
    [-BULWARK_VENT_X, BULWARK_HIP_Y + BULWARK_VENT_Y, BULWARK_VENT_Z + 0.07],
    [BULWARK_VENT_X, BULWARK_HIP_Y + BULWARK_VENT_Y, BULWARK_VENT_Z + 0.07],
    [0, 2, -1.3],
    [-0.8, 2, -0.89],
    [0.8, 2, -0.89],
    [0, 0.95, -1.2],
  ];
  const FIRST_SHIELD_SPHERE = 8;

  const attack = new StateMachine<BulwarkAttack>('idle');
  const pool = makeShieldPool();
  const gait = new Gait(2);
  gait.lift = 0.42;
  const follower = new FlowFollower();
  const flash = new HitFlash();
  const sparks = new StreamTicker();
  const drive = new THREE.Vector3();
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
    unseen: 0,
    blocked: 0,
    // attacks
    cooldown: 0,
    stompLeft: 0,
    shellsLeft: 0,
    shellLeft: 0,
    shellIndex: 0,
    fired: 0,
    arcLeft: 0,
    arcFree: 0,
    tube: 1,
    front: 0,
    ringY: 0,
    ringHit: 0,
    stompFoot: 0,
    enraged: 0,
    // voice
    idleLeft: 0,
    hurtGap: 0,
    loopLeft: 0,
    // pose channels
    clock: 0,
    phase: 0,
    hipY: BULWARK_HIP_Y,
    dip: 0,
    sway: 0,
    lean: 0,
    brace: 0,
    slump: 0,
    footLift: 0,
    tubePitch: BULWARK_TUBE_REST,
    tubeAim: BULWARK_TUBE_REST,
    launch: 0,
    flinch: 0,
    shieldFlash: 0,
    shieldFade: 1,
    // staged death
    deathT: 0,
    burst: 0,
  };
  let servo: LoopHandle = NO_LOOP;
  let hum: LoopHandle = NO_LOOP;
  let warn: TelegraphHandle = NO_TELEGRAPH;
  let ring: TelegraphHandle = NO_TELEGRAPH;

  const busy = (): boolean => attack.state !== 'idle' && attack.state !== 'recover';

  // --- pose --------------------------------------------------------------------------------------
  // Computed in short steps rather than one long function: the engine only inlines the small vector
  // and maths helpers into a caller of modest size, and every call it does not inline boxes its
  // fractional arguments on the heap.

  /** Aim point, hit spheres and root from position / yaw. */
  const place = (): void => {
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const drop = s.hipY - BULWARK_HIP_Y;
    for (let i = 0; i < spheres.length; i++) {
      const local = SPHERE_AT[i] as readonly [number, number, number];
      // Everything above the knees rides down with the hips.
      const y = local[1] > 1 ? local[1] + drop : local[1];
      (spheres[i] as HitSphere).center.set(p.x + local[0] * cos + local[2] * sin, p.y + y, p.z - local[0] * sin + local[2] * cos);
    }
    actor.aimPoint.copy((spheres[0] as HitSphere).center);
    actor.root.position.copy(p);
    actor.root.rotation.y = actor.yaw;
  };

  /** Switch the shield plates (hit spheres) with the shield. */
  const plates = (on: boolean): void => {
    for (let i = FIRST_SHIELD_SPHERE; i < spheres.length; i++) (spheres[i] as HitSphere).enabled = on;
  };

  /** Rest points of the feet in the world, the gait, and the footfalls. */
  const stride = (): void => {
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const v = actor.velocity;
    const speed = Math.sqrt(v.x * v.x + v.z * v.z);
    gait.threshold = speed > 0.4 ? 0.5 : 0.32;
    gait.stepSeconds = clamp(1.05 / Math.max(speed, 1), 0.28, 0.44);
    gait.lead = gait.stepSeconds * 0.95;
    for (let i = 0; i < 2; i++) {
      const lx = i === 0 ? -BULWARK_STANCE : BULWARK_STANCE;
      (gait.rests[i] as THREE.Vector3).set(p.x + lx * cos, p.y, p.z - lx * sin);
    }
    const before = gait.moving;
    gait.dt = s.dt;
    gait.update(v);
    // A foot that has just lifted off comes down on the floor that is THERE (stairs, ramps).
    if (gait.moving >= 0 && gait.moving !== before) {
      const to = (gait.feet[gait.moving] as Foot).to;
      to.y = ctx.nav.heightAt(to.x, to.z, p.y);
    }
    if (gait.landed >= 0) footfall((gait.feet[gait.landed] as Foot).at);
  };

  /** A foot has come down: the thud, the jolt through the frame, the shake in the player's camera. */
  const footfall = (where: THREE.Vector3): void => {
    s.dip = 1;
    if (actor.dying) return;
    sayOwned(ctx, 'bulwarkStep', where, actor.id, 0.9, 0.94 + ctx.cosmeticRng.next() * 0.12, 1);
    ctx.player.addShakeAt(where, STEP_SHAKE, STEP_SHAKE_RADIUS);
  };

  /** Hips, hull and tubes: the weight of the frame over its legs. */
  const poseFrame = (): void => {
    const dt = s.dt;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const v = actor.velocity;
    const forward = -v.x * sin - v.z * cos;
    s.dip = s.dip > 0.004 ? s.dip * Math.exp(-9 * dt) : 0;
    s.flinch = s.flinch > 0.004 ? s.flinch * Math.exp(-8 * dt) : 0;
    s.launch = s.launch > 0.004 ? s.launch * Math.exp(-7 * dt) : 0;
    const windup = attack.state === 'mortarWindup' || attack.state === 'volley' ? 1 : 0;
    s.brace = damp(s.brace, windup, 7, dt);
    s.slump = damp(s.slump, attack.state === 'stagger' ? 1 : 0, attack.state === 'stagger' ? 9 : 3.5, dt);
    s.footLift = damp(s.footLift, attack.state === 'stompWindup' ? 1 : 0, attack.state === 'stompWindup' ? 7 : 30, dt);
    // The hull rolls over the standing leg while the other is in the air.
    const airborne = gait.moving < 0 ? 0 : gait.moving === 0 ? 1 : -1;
    s.sway = damp(s.sway, airborne * 0.06 + (attack.state === 'stompWindup' ? (s.stompFoot === 0 ? 0.09 : -0.09) : 0), 6, dt);
    s.lean = damp(s.lean, clamp(-forward * 0.03, -0.12, 0.12) + s.brace * 0.1 - s.footLift * 0.1 - s.slump * 0.34, 6, dt);
    const dead = s.deathT > 0 ? clamp(s.deathT / deathSeconds, 0, 1) : 0;
    const shudder = (s.slump * 0.02 + dead * 0.05) * Math.sin(s.clock * 47);
    s.hipY = BULWARK_HIP_Y - s.dip * 0.08 - s.brace * 0.14 - s.slump * 0.36 - dead * dead * 0.75 + Math.sin(s.clock * 1.6 + s.phase * 6) * 0.012;
    frame.position.set(-s.sway * 1.2, s.hipY, s.launch * 0.06);
    frame.rotation.set(s.lean - dead * 0.5 + s.launch * 0.05 + s.flinch * 0.04 + shudder, 0, s.sway + shudder * 0.6);
    s.tubePitch = damp(s.tubePitch, windup === 1 ? s.tubeAim : BULWARK_TUBE_REST - s.slump * 0.9, 6, dt);
    tubes.rotation.x = s.tubePitch - s.launch * 0.12;
    tubes.position.z = BULWARK_TUBE_Z + s.launch * 0.1;
  };

  /** Both legs, hung between hip, knee and the foot that stands on the world. */
  const poseLegs = (): void => {
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    for (let i = 0; i < 2; i++) {
      const foot = (gait.feet[i] as Foot).at;
      const wx = foot.x - p.x;
      const wz = foot.z - p.z;
      hip.set((i === 0 ? -BULWARK_HIP_X : BULWARK_HIP_X) - s.sway * 1.2, s.hipY, 0);
      ankle.set(wx * cos - wz * sin, foot.y - p.y + BULWARK_ANKLE, wx * sin + wz * cos);
      if (i === s.stompFoot && s.footLift > 0.01) {
        ankle.y += s.footLift * 0.85;
        ankle.z -= s.footLift * 0.25;
      }
      solveKnee(hip, ankle, KNEE_BEND, BULWARK_THIGH, BULWARK_SHIN, knee);
      aimLimb(thighs[i] as THREE.Mesh, hip, knee, KNEE_BEND);
      aimLimb(shins[i] as THREE.Mesh, knee, ankle, SHIN_FRONT);
    }
  };

  /** Shield, vents and the lights of the hull. */
  const poseLights = (): void => {
    const dt = s.dt;
    const hit = flash.update(dt);
    s.shieldFlash = s.shieldFlash > 0.004 ? s.shieldFlash * Math.exp(-11 * dt) : 0;
    s.shieldFade = damp(s.shieldFade, pool.up ? 1 : 0, pool.up ? 4 : 30, dt);
    const visible = pool.up && !actor.dying;
    shield.visible = visible;
    if (visible) {
      const share = pool.max > 0 ? pool.hp / pool.max : 0;
      // A shield that is nearly gone gutters.
      const gutter = share < 0.3 ? 0.6 + 0.4 * Math.sin(s.clock * 31) : 1;
      const pulse = 0.85 + 0.15 * Math.sin(s.clock * 2.3 + s.phase * 9);
      setGlow(shieldGlow, def.accent, (BULWARK_SHIELD_GLOW * (0.45 + 0.55 * share) * pulse * gutter + s.shieldFlash * 1.5) * s.shieldFade);
      shield.scale.setScalar(1 + s.shieldFlash * 0.03 + (1 - s.shieldFade) * 0.15);
    }
    const dead = s.deathT > 0 ? clamp(s.deathT / deathSeconds, 0, 1) : 0;
    const rage = s.enraged === 1 ? 0.75 + 0.25 * Math.sin(s.clock * 19) : 0;
    const overload = dead * (1.5 + Math.sin(s.clock * 60)) * 4;
    // Open vents burn brighter: after a break they are the invitation.
    setGlow(ventGlow, def.accent, BULWARK_VENT_GLOW * (0.85 + 0.15 * Math.sin(s.clock * 5 + s.phase * 4)) * (1 + s.slump * 1.6 + rage * 0.7) + hit * FLASH_GLOW + overload);
    chassis.emissiveIntensity = BULWARK_CHASSIS_GLOW * (1 + rage * 0.9 + s.brace * 0.8) + hit * FLASH_GLOW + overload;
  };

  /** Pose everything for a step of `s.dt` seconds (a field: see the note on `s`). */
  const pose = (): void => {
    stride();
    poseFrame();
    place();
    poseLegs();
    poseLights();
  };

  // --- shield ------------------------------------------------------------------------------------

  /** The shield has just been emptied: the burst, the stagger, and whatever it was doing is over. */
  const breakShield = (): void => {
    plates(false);
    ctx.enemies.releaseAttackToken(actor.id);
    warn.cancel();
    warn = NO_TELEGRAPH;
    ring.cancel();
    ring = NO_TELEGRAPH;
    hum.stop(0.1);
    hum = NO_LOOP;
    s.shellsLeft = 0;
    s.front = 0;
    attack.go('stagger');
    at.copy(actor.aimPoint).addScaledVector(want.set(-Math.sin(actor.yaw), 0, -Math.cos(actor.yaw)), 1.4);
    burst(ctx, 'bulwarkShieldBreak', at);
    sayOwned(ctx, 'bulwarkShieldBreak', at, actor.id, 1.2, 1, 3);
    ctx.fx.lightFlash(at, def.accent, 3, 12, 0.3);
    ctx.player.addShakeAt(actor.position, 0.35, 18);
  };

  /** Recharge; the shield snaps back on once it has enough. */
  const recharge = (dt: number): void => {
    if (!regenShield(pool, dt, shieldRegenDelay, shieldRegenRate, shieldRestore)) return;
    plates(true);
    s.shieldFade = 0;
    at.copy(actor.aimPoint).addScaledVector(want.set(-Math.sin(actor.yaw), 0, -Math.cos(actor.yaw)), 1.2);
    burst(ctx, 'bulwarkShieldRestore', at);
    sayOwned(ctx, 'bulwarkShieldRestore', at, actor.id, 1, 1, 2);
  };

  // --- movement ----------------------------------------------------------------------------------

  /** Would the body fit with its centre at `where`? (Above step height, below its head.) */
  const fits = (where: THREE.Vector3): boolean => {
    body.minX = where.x - BODY_HALF;
    body.maxX = where.x + BODY_HALF;
    body.minZ = where.z - BODY_HALF;
    body.maxZ = where.z + BODY_HALF;
    body.minY = where.y + 0.7;
    body.maxY = where.y + def.height - 0.3;
    return ctx.collision.overlapBox(body, COL.ENEMY) < 0;
  };

  /**
   * The nav grid is built for a slim agent: where the path hugs a wall, the frame's shoulders would go
   * through it. Take out of `drive` whatever would carry the body box into geometry.
   */
  const keepClear = (): boolean => {
    const p = actor.position;
    const speed = Math.sqrt(drive.x * drive.x + drive.z * drive.z);
    if (speed < 1e-3) return true;
    const ux = drive.x / speed;
    const uz = drive.z / speed;
    if (fits(probe.set(p.x + ux * BODY_LOOK, p.y, p.z + uz * BODY_LOOK))) return true;
    // Already in something (pushed there, spawned there): nothing to protect, just get out.
    if (!fits(p)) return true;
    const freeX = Math.abs(ux) > 0.1 && fits(probe.set(p.x + Math.sign(ux) * BODY_LOOK, p.y, p.z));
    const freeZ = Math.abs(uz) > 0.1 && fits(probe.set(p.x, p.y, p.z + Math.sign(uz) * BODY_LOOK));
    if (freeX && (!freeZ || Math.abs(ux) >= Math.abs(uz))) drive.z = 0;
    else if (freeZ) drive.x = 0;
    else {
      drive.set(0, 0, 0);
      return false;
    }
    return true;
  };

  /** Walk toward its target until it stands at the near edge of its band; turn — slowly — to face. */
  const advance = (dt: number): void => {
    const p = actor.position;
    const sees = s.unseen <= 0;
    const rage = s.enraged === 1 ? enrageSpeedMul : 1;
    const walking = !busy() && (s.dist > def.rangeMin || (!sees && s.dist > stompRange));
    drive.set(0, 0, 0);
    if (walking) {
      want.copy(follower.sample(ctx.nav, p, ctx.player.position, HEADING_RATE, dt));
      // It walks where it faces: first the turn, then the step.
      const off = facingError(actor.yaw, want.x, want.z);
      const pace = clamp((WALK_CONE - off) / (WALK_CONE * 0.5), 0, 1) * actor.speed * rage;
      drive.set(want.x * pace, 0, want.z * pace);
      s.blocked = keepClear() ? 0 : s.blocked + dt;
      actor.yaw = turnToward(actor.yaw, want.x, want.z, turnRate * rage, dt);
    } else if (attack.state !== 'ring' && attack.state !== 'stompWindup') {
      // Standing: the shield follows its target, at the turn rate that lets him get around it.
      actor.yaw = turnToward(actor.yaw, s.dx, s.dz, turnRate * rage * (busy() ? 0.6 : 1), dt);
    }
  };

  // --- mortars -----------------------------------------------------------------------------------

  /** World position of the mouth of one pair of tubes (side +1 right, -1 left) into `out`. */
  const tubeMouth = (side: number, out: THREE.Vector3): THREE.Vector3 => {
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const reach = BULWARK_TUBE_LENGTH - 0.1;
    const lx = BULWARK_TUBE_X * side;
    const lz = BULWARK_TUBE_Z - Math.cos(s.tubePitch) * reach;
    const p = actor.position;
    return out.set(p.x + lx * cos + lz * sin, p.y + s.hipY + BULWARK_TUBE_Y + Math.sin(s.tubePitch) * reach, p.z - lx * sin + lz * cos);
  };

  /** Does a shell launched from `from` with the velocity `lob` fly free until just before it lands? */
  const arcClear = (from: THREE.Vector3, gravity: number): boolean => {
    at.copy(from);
    let vy = lob.y;
    for (let t = 0; t < mortarSeconds - 0.2; t += ARC_STEP) {
      chord.set(lob.x * ARC_STEP, vy * ARC_STEP - 0.5 * gravity * ARC_STEP * ARC_STEP, lob.z * ARC_STEP);
      const length = chord.length();
      if (length < 1e-6) return true;
      chord.multiplyScalar(1 / length);
      if (ctx.collision.raycast(at, chord, length, COL.PROJECTILE, rayHit)) return false;
      at.addScaledVector(chord, length);
      vy -= gravity * ARC_STEP;
    }
    return true;
  };

  /**
   * Is there an arc from the tubes to where the target stands right now? Asked before it braces, so
   * that it does not wind up under a roof for a volley it cannot fire.
   */
  const canLob = (): boolean => {
    const feet = ctx.player.position;
    tubeMouth(s.tube, muzzle);
    target.set(feet.x, ctx.nav.heightAt(feet.x, feet.z, feet.y), feet.z);
    lobVelocity(muzzle, target, mortarSeconds, mortarGravity, lob);
    if (arcClear(muzzle, mortarGravity)) return true;
    lobVelocity(muzzle, target, mortarSeconds, mortarLowGravity, lob);
    return arcClear(muzzle, mortarLowGravity);
  };

  /** Lob one shell. False when no arc to its point is free (under a roof): that shell is not fired. */
  const launch = (): boolean => {
    const player = ctx.player;
    tubeMouth(s.tube, muzzle);
    // The first shell goes where he will be, the second where he stands, any further in between.
    const lead = s.shellIndex === 0 ? mortarLead : s.shellIndex === 1 ? 0 : mortarLead * 0.5;
    leadGround(player.position, player.velocity, mortarSeconds, lead, target);
    if (!ctx.nav.isWalkable(target.x, target.z)) target.copy(player.position);
    target.x += (ctx.rng.next() * 2 - 1) * mortarScatter;
    target.z += (ctx.rng.next() * 2 - 1) * mortarScatter;
    target.y = ctx.nav.heightAt(target.x, target.z, player.position.y);
    // The high arc; under a ceiling the flat one; else nothing.
    let gravity = mortarGravity;
    lobVelocity(muzzle, target, mortarSeconds, gravity, lob);
    if (!arcClear(muzzle, gravity)) {
      gravity = mortarLowGravity;
      lobVelocity(muzzle, target, mortarSeconds, gravity, lob);
      if (!arcClear(muzzle, gravity)) return false;
    }
    shell.position.copy(muzzle);
    shell.velocity.copy(lob);
    shell.ownerId = actor.id;
    shell.damage = def.damage;
    shell.gravity = gravity;
    shell.splashRadius = mortarRadius;
    shell.splashDamage = def.damage;
    shell.landingTelegraph = mortarRadius;
    ctx.combat.spawnProjectile(shell);

    s.tubeAim = clamp(Math.atan2(lob.y, Math.sqrt(lob.x * lob.x + lob.z * lob.z)), 0.5, 1.4);
    const o = fxOptions();
    o.dir.copy(lob).normalize();
    o.normal.copy(o.dir);
    puff(ctx, 'bulwarkMortarMuzzle', muzzle);
    sayOwned(ctx, 'bulwarkAttack', muzzle, actor.id, 1, 1 - s.shellIndex * 0.04, 3);
    ctx.fx.lightFlash(muzzle, def.accent, 1.6, 9, 0.22);
    ctx.player.addShakeAt(muzzle, 0.16, 14);
    s.launch = 1;
    s.fired++;
    return true;
  };

  const endVolley = (): void => {
    ctx.enemies.releaseAttackToken(actor.id);
    // A volley that could not be fired at all (the arc closed while it braced) is tried again soon.
    const pause = s.fired > 0 ? def.attackCooldown * (0.9 + ctx.rng.next() * 0.25) : NO_ARC_RETRY;
    s.cooldown = pause * (s.enraged === 1 ? enrageCooldownMul : 1);
    s.shellsLeft = 0;
    attack.go('recover');
  };

  // --- stomp -------------------------------------------------------------------------------------

  const beginStomp = (): void => {
    const p = actor.position;
    // The circle on the floor fills over the wind-up: when it is full the foot comes down.
    marker.kind = 'circle';
    marker.position.copy(p);
    marker.radius = stompRadius;
    marker.seconds = stompWindup;
    marker.owner = actor.id;
    warn = ctx.fx.telegraph(marker);
    s.stompFoot = s.stompFoot === 0 ? 1 : 0;
    sayOwned(ctx, 'bulwarkTelegraph', actor.aimPoint, actor.id, 1, 1.2, 3);
    attack.go('stompWindup');
  };

  /** The foot comes down: the slam under it, and the ring that will carry the damage outward. */
  const slam = (): void => {
    const p = actor.position;
    warn.cancel();
    warn = NO_TELEGRAPH;
    s.dip = 1.6;
    s.front = 0;
    s.ringY = p.y;
    s.ringHit = 0;
    burst(ctx, 'bulwarkStomp', p);
    sayOwned(ctx, 'bulwarkStomp', p, actor.id, 1.2, 1, 3);
    ctx.player.addShakeAt(p, 0.7, 24);
    ctx.fx.lightFlash(at.set(p.x, p.y + 0.6, p.z), def.accent, 2.5, 11, 0.25);
    if (ctx.collision.raycast(at, DOWN, 2, COL.ENEMY, rayHit)) ctx.fx.decal('crack', rayHit.point, rayHit.normal, 2.6, rayHit.boxId);
    marker.kind = 'shock';
    marker.position.copy(p);
    marker.radius = actor.radius;
    marker.seconds = 0;
    marker.owner = actor.id;
    ring = ctx.fx.telegraph(marker);
    attack.go('ring');
  };

  /** One step of the shock front: move the ring, and hit whoever it sweeps over on the floor. */
  const spread = (): void => {
    const player = ctx.player;
    const before = s.front;
    const after = shockFront(attack.time, actor.radius, stompSpeed, stompRadius);
    s.front = after;
    ring.setRadius(after);
    if (
      s.ringHit === 0 &&
      ctx.enemies.canAttack &&
      shockSweeps(before, after, s.dist, player.halfWidth) &&
      shockReaches(s.ringY, player.position.y, stompHeight)
    ) {
      s.ringHit = 1;
      clearDamageInfo(info);
      info.amount = stompDamage;
      info.type = 'shock';
      info.faction = 'enemy';
      info.sourceId = actor.id;
      info.weapon = 'enemy';
      info.splash = true;
      info.knockback = stompKnockback;
      // Outward and a little up: the ring throws him off his feet.
      if (s.dist > 1e-3) info.dir.set(s.dx / s.dist, 0.35, s.dz / s.dist).normalize();
      else info.dir.set(0, 1, 0);
      info.point.copy(player.position);
      ctx.combat.applyDamage(player.targetId, info);
    }
    if (after >= stompRadius) {
      ring.cancel();
      ring = NO_TELEGRAPH;
      s.front = 0;
      s.stompLeft = stompCooldown * (s.enraged === 1 ? enrageCooldownMul : 1);
      attack.go('recover');
    }
  };

  /** The attack side of the state machine. */
  const act = (dt: number): void => {
    switch (attack.state) {
      case 'idle':
        if (!ctx.enemies.canAttack) break;
        if (s.stompLeft <= 0 && s.dist <= stompRange && Math.abs(ctx.player.position.y - actor.position.y) <= STOMP_LEVEL) {
          beginStomp();
        } else if (s.cooldown <= 0 && s.dist >= mortarMinRange && s.dist <= def.rangeMax && (s.unseen <= 0 || s.dist <= BLIND_RANGE)) {
          // The arc costs a fan of rays: it is looked at a few times a second, not on every substep
          // of the wait for a token. Under a roof there is no volley; it keeps closing in.
          s.arcLeft -= dt;
          if (s.arcLeft <= 0) {
            s.arcLeft = ARC_REFRESH;
            s.arcFree = canLob() ? 1 : 0;
          }
          if (s.arcFree === 0 || !ctx.enemies.tryAcquireAttackToken(actor.id)) break;
          s.arcLeft = 0;
          s.shellsLeft = mortarCount + (s.enraged === 1 ? enrageMortars : 0);
          s.shellIndex = 0;
          s.fired = 0;
          s.shellLeft = 0;
          s.tubeAim = TUBE_RAISED;
          sayOwned(ctx, 'bulwarkTelegraph', actor.aimPoint, actor.id, 1, 1, 3);
          attack.go('mortarWindup');
        }
        break;
      case 'mortarWindup':
        if (!ctx.enemies.canAttack) endVolley();
        else if (attack.time >= mortarWindup) attack.go('volley');
        break;
      case 'volley':
        if (!ctx.enemies.canAttack) {
          endVolley();
          break;
        }
        s.shellLeft -= dt;
        if (s.shellLeft <= 0) {
          launch();
          s.tube = -s.tube;
          s.shellIndex++;
          s.shellsLeft--;
          s.shellLeft += mortarInterval;
          if (s.shellsLeft <= 0) endVolley();
        }
        break;
      case 'stompWindup':
        if (attack.time >= stompWindup) slam();
        break;
      case 'ring':
        spread();
        break;
      case 'recover':
        if (attack.time >= RECOVER_SECONDS) attack.go('idle');
        break;
      case 'stagger':
        if (attack.time < staggerSeconds) break;
        // It needs a moment to find its feet before it attacks again.
        if (s.cooldown < STAGGER_GRACE) s.cooldown = STAGGER_GRACE;
        if (s.stompLeft < STAGGER_GRACE) s.stompLeft = STAGGER_GRACE;
        attack.go('idle');
        break;
    }
  };

  /** Below its enrage health, once: it announces it. */
  const temper = (): void => {
    if (s.enraged === 1 || actor.hp >= actor.maxHp * enrageHealth) return;
    s.enraged = 1;
    if (s.cooldown > 1) s.cooldown = 1;
    sayOwned(ctx, 'bulwarkIdle', actor.aimPoint, actor.id, 1.3, 0.7, 3);
    burst(ctx, 'enemySparks', actor.aimPoint, 2.5);
    ctx.fx.lightFlash(actor.aimPoint, def.accent, 2.5, 10, 0.4);
    ctx.player.addShakeAt(actor.position, 0.3, 16);
  };

  /** Servo and shield loops, idle growl, the smoke and sparks of a damaged or reeling frame. */
  const voice = (dt: number): void => {
    // One look at the loops every LOOP_REFRESH: start what is missing (audio was just unlocked, or the
    // mixer had no voice to spare a moment ago), steer what runs.
    s.loopLeft -= dt;
    if (s.loopLeft <= 0) {
      s.loopLeft = LOOP_REFRESH;
      const v = actor.velocity;
      const effort = clamp(Math.sqrt(v.x * v.x + v.z * v.z) / Math.max(actor.speed, 1), 0, 1.3);
      if (ctx.audio.unlocked) {
        if (!servo.active) {
          servoOptions.position = actor.aimPoint;
          servoOptions.owner = actor.id;
          servo = ctx.audio.loop('bulwarkServo', servoOptions);
        }
        if (pool.up && !hum.active) {
          humOptions.position = actor.aimPoint;
          humOptions.owner = actor.id;
          hum = ctx.audio.loop('bulwarkShieldHum', humOptions);
        }
      }
      if (servo.active) {
        servo.setPosition(actor.aimPoint);
        servo.setVolume(0.3 + effort * 0.35 + s.brace * 0.25, LOOP_REFRESH);
        servo.setPitch(0.85 + effort * 0.2 + s.brace * 0.15 + (s.enraged === 1 ? 0.1 : 0));
      }
      if (hum.active) {
        hum.setPosition(actor.aimPoint);
        hum.setVolume(0.2 + 0.3 * (pool.max > 0 ? pool.hp / pool.max : 0) + s.shieldFlash * 0.3, LOOP_REFRESH);
      }
    }
    if (attack.state === 'idle') {
      s.idleLeft -= dt;
      if (s.idleLeft <= 0) {
        s.idleLeft = 6 + ctx.cosmeticRng.next() * 6;
        sayOwned(ctx, 'bulwarkIdle', actor.aimPoint, actor.id, 0.9, 1, 0);
      }
    }
    if ((s.enraged === 1 || attack.state === 'stagger') && sparks.due(dt)) {
      // From the vents: an open frame bleeds sparks, an enraged one smoke.
      const sin = Math.sin(actor.yaw);
      const cos = Math.cos(actor.yaw);
      at.copy(actor.aimPoint);
      at.x += sin * BULWARK_VENT_Z;
      at.z += cos * BULWARK_VENT_Z;
      puff(ctx, attack.state === 'stagger' ? 'enemySparks' : 'enemySmoke', at);
    }
  };

  const behavior: BulwarkBehavior = {
    get attack(): BulwarkAttack {
      return attack.state;
    },
    get shield(): number {
      return pool.hp;
    },
    get shieldUp(): boolean {
      return pool.up;
    },
    get staggered(): boolean {
      return attack.state === 'stagger';
    },
    get enraged(): boolean {
      return s.enraged === 1;
    },
    get cooldown(): number {
      return s.cooldown;
    },
    get stompCooldown(): number {
      return s.stompLeft;
    },
    get front(): number {
      return s.front;
    },

    onSpawn(): void {
      const p = actor.position;
      attack.reset('idle');
      resetShield(pool, shieldHp);
      plates(pool.up);
      follower.reset();
      flash.reset();
      sparks.reset();
      drive.set(0, 0, 0);
      s.dx = s.dz = s.dist = 0;
      s.unseen = 0;
      s.blocked = 0;
      // Not the instant it lands.
      s.cooldown = 1.2 + hash01(actor.id, 1) * 1.5;
      s.stompLeft = 1;
      s.shellsLeft = 0;
      s.shellLeft = 0;
      s.shellIndex = 0;
      s.fired = 0;
      s.arcLeft = 0;
      s.arcFree = 0;
      s.tube = hash01(actor.id, 2) < 0.5 ? -1 : 1;
      s.front = 0;
      s.ringY = p.y;
      s.ringHit = 0;
      s.stompFoot = hash01(actor.id, 3) < 0.5 ? 0 : 1;
      s.enraged = 0;
      s.idleLeft = 3 + hash01(actor.id, 4) * 5;
      s.hurtGap = 0;
      s.loopLeft = 0;
      s.phase = hash01(actor.id, 5);
      s.clock = s.phase * 10;
      s.hipY = BULWARK_HIP_Y;
      s.dip = s.sway = s.lean = s.brace = s.slump = s.footLift = s.launch = s.flinch = 0;
      s.tubePitch = s.tubeAim = BULWARK_TUBE_REST;
      s.shieldFlash = 0;
      s.shieldFade = 1;
      s.deathT = 0;
      s.burst = 0;
      servo = NO_LOOP;
      hum = NO_LOOP;
      warn = NO_TELEGRAPH;
      ring = NO_TELEGRAPH;
      frame.visible = true;
      for (let i = 0; i < 2; i++) {
        (thighs[i] as THREE.Mesh).visible = true;
        (shins[i] as THREE.Mesh).visible = true;
      }
      // Both feet on their rest points: the gait starts from a standing machine.
      const sin = Math.sin(actor.yaw);
      const cos = Math.cos(actor.yaw);
      for (let i = 0; i < 2; i++) {
        const lx = i === 0 ? -BULWARK_STANCE : BULWARK_STANCE;
        (gait.rests[i] as THREE.Vector3).set(p.x + lx * cos, p.y, p.z - lx * sin);
      }
      gait.plant();
      s.dt = 0;
      pose();
    },

    update(dt: number): void {
      attack.tick(dt);
      s.clock += dt;
      if (s.hurtGap > 0) s.hurtGap -= dt;
      if (s.cooldown > 0) s.cooldown -= dt;
      if (s.stompLeft > 0) s.stompLeft -= dt;
      const p = actor.position;
      const feet = ctx.player.position;
      s.dx = feet.x - p.x;
      s.dz = feet.z - p.z;
      s.dist = Math.sqrt(s.dx * s.dx + s.dz * s.dz);
      s.unseen = ctx.enemies.hasLineOfSight(actor.id) ? 0 : s.unseen + dt;
      recharge(dt);
      temper();
      if (attack.state === 'stagger') drive.set(0, 0, 0);
      else advance(dt);
      ctx.enemies.moveGround(actor, drive, dt);
      act(dt);
      voice(dt);
      s.dt = dt;
      pose();
    },

    animate(dt: number): void {
      s.clock += dt;
      // Standing down: whatever it was winding up is gone (the manager freed the token and removed its
      // markers and sounds). A ring already under way is gone with them.
      if (attack.state !== 'idle' && attack.state !== 'stagger') {
        s.shellsLeft = 0;
        s.front = 0;
        if (s.cooldown < 1) s.cooldown = 1;
        attack.go('idle');
      }
      servo = NO_LOOP;
      hum = NO_LOOP;
      warn = NO_TELEGRAPH;
      ring = NO_TELEGRAPH;
      drive.set(0, 0, 0);
      actor.velocity.set(0, 0, 0);
      s.dt = dt;
      pose();
    },

    filterDamage(hit: Readonly<DamageInfo>, baseDamage: number, result: DamageResult): number {
      // Where the hit comes from: against its direction of travel, else from the point it struck.
      let fromX = -hit.dir.x;
      let fromZ = -hit.dir.z;
      if (fromX * fromX + fromZ * fromZ < 1e-8 && hit.point.lengthSq() > 0) {
        fromX = hit.point.x - actor.position.x;
        fromZ = hit.point.z - actor.position.z;
      }
      if (!pool.up || !inShieldArc(actor.yaw, fromX, fromZ, shieldArc)) {
        // Past the shield. A shot that clipped a shield plate from outside the arc lands on the frame.
        if (hit.part !== 'shield') return baseDamage;
        result.part = 'body';
        return hit.amount > 0 && Number.isFinite(hit.amount) ? hit.amount : 0;
      }
      const amount = hit.amount > 0 && Number.isFinite(hit.amount) ? hit.amount : 0;
      const soaked = soakShield(pool, amount);
      result.shieldDamage = soaked;
      result.part = 'shield';
      s.shieldFlash = 1;
      if (pool.up) return 0;
      // The hit that emptied the pool breaks the shield; what the pool could not take reaches the frame.
      breakShield();
      return amount - soaked;
    },

    onDamaged(_hit: Readonly<DamageInfo>, result: Readonly<DamageResult>): void {
      if (!(result.healthDamage > 0)) return;
      flash.hit(1);
      s.flinch = 1;
      if (s.hurtGap <= 0) {
        s.hurtGap = HURT_SOUND_GAP;
        sayOwned(ctx, 'bulwarkHurt', actor.aimPoint, actor.id, 1, 1, 2);
      }
    },

    onKilled(_hit: Readonly<DamageInfo>): number {
      // A short staged death: the reactor overloads while the frame sinks to its knees, then it bursts.
      // Nothing of it deals damage.
      s.deathT = 1e-4;
      s.burst = 0;
      s.shellsLeft = 0;
      s.front = 0;
      servo = NO_LOOP;
      hum = NO_LOOP;
      warn = NO_TELEGRAPH;
      ring = NO_TELEGRAPH;
      plates(false);
      shield.visible = false;
      sparks.reset();
      attack.go('recover');
      burst(ctx, 'enemySparks', actor.aimPoint, 2.5);
      // No owner: the despawn at the end of the corpse time cuts everything the actor owns.
      say(ctx, 'bulwarkHurt', actor.aimPoint, 1.2, 0.6, 3);
      return deathSeconds + 0.05;
    },

    updateDying(_dt: number, playerDt: number): void {
      if (s.burst === 1) return;
      // The corpse clock: the staging takes the same time whatever the world's clock is doing.
      s.clock += playerDt;
      s.deathT += playerDt;
      if (s.deathT >= deathSeconds) {
        const p = actor.position;
        s.burst = 1;
        frame.visible = false;
        for (let i = 0; i < 2; i++) {
          (thighs[i] as THREE.Mesh).visible = false;
          (shins[i] as THREE.Mesh).visible = false;
        }
        burst(ctx, 'deathBulwark', actor.aimPoint);
        say(ctx, 'bulwarkDeath', actor.aimPoint, 1.2, 1, 3);
        ctx.fx.lightFlash(actor.aimPoint, def.accent, 5, 16, 0.45);
        ctx.player.addShakeAt(p, 0.8, 28);
        if (ctx.collision.raycast(at.set(p.x, p.y + 0.6, p.z), DOWN, 2, COL.ENEMY, rayHit)) {
          ctx.fx.decal('scorch', rayHit.point, rayHit.normal, 3.2, rayHit.boxId);
        }
        return;
      }
      if (sparks.due(playerDt)) puff(ctx, 'enemySparks', actor.aimPoint);
      actor.velocity.set(0, 0, 0);
      s.dt = playerDt;
      pose();
    },

    onDespawn(): void {
      attack.reset('idle');
      flash.reset();
      follower.reset();
      drive.set(0, 0, 0);
      s.shellsLeft = 0;
      s.front = 0;
      s.enraged = 0;
      s.deathT = 0;
      s.burst = 0;
      s.dip = s.sway = s.lean = s.brace = s.slump = s.footLift = s.launch = s.flinch = 0;
      servo = NO_LOOP;
      hum = NO_LOOP;
      warn = NO_TELEGRAPH;
      ring = NO_TELEGRAPH;
      frame.visible = true;
      for (let i = 0; i < 2; i++) {
        (thighs[i] as THREE.Mesh).visible = true;
        (shins[i] as THREE.Mesh).visible = true;
      }
    },
  };
  return behavior;
}

export const bulwarkKind: EnemyKind = {
  type: 'bulwark',
  create: createBulwark,
};
