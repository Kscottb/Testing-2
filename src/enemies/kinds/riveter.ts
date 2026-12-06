/**
 * RIVETER — the hovering gun platform. A triangular deck over a keel that tapers down to a thruster,
 * one large eye in its face (the weak point) and a gun pod under each front corner. It is not a flyer:
 * it rides its thruster a little above the floor and paths on the nav grid. It closes to its range
 * band, strafes there with changes of direction, backs off when rushed and, once it holds an attack
 * token, flares its eye, chirps and fires a three-round burst of plasma bolts ahead of its target.
 *
 * 4 draw calls: hull, gun yoke, eye, thruster plume.
 */
import * as THREE from 'three';
import { COL } from '../../core/constants';
import { makeHitSphere } from '../../core/make';
import { angleDelta, clamp, damp, dirToYaw, lerp, TAU } from '../../core/math';
import { PALETTE } from '../../core/palette';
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
import { errorAtDistance, leadPoint, scatter } from '../shared/aim';
import { MeshBuilder, at, makeChassisMaterial, makeGlowMaterial, setGlow, shadeGlow } from '../shared/build';
import { NO_LOOP, burst, fxOptions, puff, say, sayOwned } from '../shared/feedback';
import { StateMachine } from '../shared/fsm';
import { HitFlash, StreamTicker, hoverBob } from '../shared/pose';
import { FlowFollower, accelerateXZ, facingError, hash01, turnToward } from '../shared/steer';

export type RiveterMove = 'approach' | 'hold' | 'retreat';
export type RiveterAttack = 'idle' | 'telegraph' | 'burst' | 'recover';

/** What tests may look at on a riveter's behaviour object. */
export interface RiveterBehavior extends EnemyBehavior {
  readonly move: RiveterMove;
  readonly attack: RiveterAttack;
  /** Bolts still to come in the burst in progress. */
  readonly shotsLeft: number;
  /** Seconds until it may ask for a token again. */
  readonly cooldown: number;
}

// --- behaviour ---------------------------------------------------------------------------------
const ACCEL = 7.5;
const TURN_RATE = 4.2;
const FACE_RATE = 5.5;
/** Fraction of its speed it keeps while charging and firing: the burst comes from a steady platform. */
const FIRING_SPEED = 0.35;
/** It only opens fire when the gun line is this close to the target (radians). */
const AIM_TOLERANCE = 0.3;
/** Seconds without sight after which it gives up a position / a charge. */
const SIGHT_PATIENCE = 0.7;
const CHARGE_SIGHT_PATIENCE = 0.25;
/** Seconds of getting nowhere before it reverses its strafe / stops backing into a wall. */
const BLOCKED_SECONDS = 0.35;
/** Fraction of the target's movement during the bolt's flight that the aim anticipates. */
const LEAD = 0.85;
const LEAD_MAX_SECONDS = 1.2;
const RECOVER_SECONDS = 0.35;
const HURT_SOUND_GAP = 0.16;
const LOOP_REFRESH = 0.1;
/** Below this health fraction it trails smoke. */
const SMOKE_HEALTH = 0.4;

// --- shape (model space: forward = -Z, origin = hull centre) -----------------------------------
const EYE_Z = -0.33;
const EYE_Y = -0.03;
const EYE_RADIUS = 0.19;
const GUN_X = 0.5;
const GUN_Y = 0.03;
const GUN_PIVOT_Z = -0.2;
const MUZZLE_Z = -0.95;
const NOZZLE_Y = -0.56;
/** How far the eye can turn in its socket, radians. */
const EYE_TRAVEL = 0.35;

// --- look --------------------------------------------------------------------------------------
const CHASSIS_GLOW = 2;
const EYE_GLOW = 3.4;
const EYE_CHARGED = 11;
const PLUME_GLOW = 3;
const FLASH_GLOW = 7;

const STEEL = 0x596069;
const PLATE = 0x4b535c;
const SHADOW = 0x14171b;

interface RiveterAssets {
  hull: THREE.BufferGeometry;
  guns: THREE.BufferGeometry;
  eye: THREE.BufferGeometry;
  plume: THREE.BufferGeometry;
  chassis: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
}

/** Brightness of the eye lens by the angle from its pole (0..1 = pole..rim): a dark pupil in a hot iris. */
function eyeShade(t: number): number {
  if (t < 0.2) return 0.1;
  if (t < 0.36) return lerp(0.1, 1.7, (t - 0.2) / 0.16);
  return lerp(1.7, 0.3, (t - 0.36) / 0.64);
}

let assets: RiveterAssets | null = null;

function buildHull(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  // Deck: a delta with its broad edge to the front.
  b.hexa(
    [-0.74, 0.14, -0.34, 0.74, 0.14, -0.34, 0.13, 0.14, 0.66, -0.13, 0.14, 0.66, -0.64, 0.29, -0.28, 0.64, 0.29, -0.28, 0.1, 0.29, 0.58, -0.1, 0.29, 0.58],
    PALETTE.gunmetal,
  );
  // Keel: the inverted pyramid down to the thruster.
  b.hexa(
    [-0.11, -0.5, -0.04, 0.11, -0.5, -0.04, 0.07, -0.5, 0.17, -0.07, -0.5, 0.17, -0.5, 0.14, -0.3, 0.5, 0.14, -0.3, 0.11, 0.14, 0.52, -0.11, 0.14, 0.52],
    PALETTE.gunmetal,
  );
  // Raised armour on the deck and a tail fin: the profile from the side.
  b.hexa(
    [-0.42, 0.29, -0.2, 0.42, 0.29, -0.2, 0.09, 0.29, 0.42, -0.09, 0.29, 0.42, -0.34, 0.36, -0.15, 0.34, 0.36, -0.15, 0.06, 0.36, 0.36, -0.06, 0.36, 0.36],
    PLATE,
  );
  b.hexa(
    [-0.022, 0.34, 0.08, 0.022, 0.34, 0.08, 0.022, 0.34, 0.6, -0.022, 0.34, 0.6, -0.014, 0.5, 0.36, 0.014, 0.5, 0.36, 0.014, 0.74, 0.66, -0.014, 0.74, 0.66],
    STEEL,
  );
  b.box(0.035, 0.035, 0.05, at(0, 0.71, 0.63), 0xffffff, { glow: true });
  // Brow over the eye and the socket it sits in.
  b.hexa(
    [-0.36, 0.16, -0.44, 0.36, 0.16, -0.44, 0.4, 0.14, -0.3, -0.4, 0.14, -0.3, -0.3, 0.25, -0.4, 0.3, 0.25, -0.4, 0.4, 0.29, -0.28, -0.4, 0.29, -0.28],
    PLATE,
  );
  b.add(new THREE.CylinderGeometry(0.27, 0.3, 0.14, 10), at(0, EYE_Y, -0.24, Math.PI / 2, 0, 0), SHADOW);
  b.add(new THREE.TorusGeometry(0.245, 0.035, 5, 12), at(0, EYE_Y, -0.315), STEEL);
  // Cheek plates either side of the eye, leaning in toward the keel.
  for (const s of [-1, 1]) {
    b.hexa(
      [
        s * 0.2, -0.36, -0.2, s * 0.16, -0.36, -0.14, s * 0.2, -0.36, -0.06, s * 0.24, -0.36, -0.1,
        s * 0.5, 0.12, -0.36, s * 0.34, 0.12, -0.36, s * 0.34, 0.12, -0.26, s * 0.5, 0.12, -0.26,
      ],
      PALETTE.gunmetalLight,
    );
    // Wing-tip winglets and their running lights.
    b.hexa(
      [
        s * 0.7, -0.08, -0.3, s * 0.74, -0.08, -0.3, s * 0.74, -0.08, -0.06, s * 0.7, -0.08, -0.06,
        s * 0.66, 0.2, -0.36, s * 0.76, 0.2, -0.36, s * 0.6, 0.2, 0.06, s * 0.5, 0.2, 0.06,
      ],
      STEEL,
    );
    b.box(0.03, 0.045, 0.2, at(s * 0.745, 0.215, -0.14, 0, s * 0.22, 0), 0xffffff, { glow: true });
    // Vents along the keel.
    b.box(0.02, 0.2, 0.05, at(s * 0.2, -0.16, 0.2, 0.5, 0, s * 0.42), 0xffffff, { glow: true });
  }
  // Thruster bell.
  b.add(new THREE.CylinderGeometry(0.1, 0.15, 0.13, 8), at(0, NOZZLE_Y + 0.03, 0.065), STEEL);
  b.add(new THREE.CylinderGeometry(0.105, 0.105, 0.025, 8), at(0, NOZZLE_Y - 0.035, 0.065), 0xffffff, { glow: true });
  return b.build();
}

/** Both gun pods, modelled around their pitch pivot. */
function buildGuns(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const half = Math.PI / 2;
  for (const s of [-1, 1]) {
    const x = s * GUN_X;
    // Breech housing, barrel shroud, barrel, muzzle brake with a hot bore.
    b.box(0.2, 0.19, 0.36, at(x, 0, -0.02), PALETTE.gunmetalLight);
    b.box(0.05, 0.05, 0.3, at(x, 0.115, -0.02), STEEL);
    b.add(new THREE.CylinderGeometry(0.075, 0.085, 0.24, 8), at(x, 0, -0.3, half, 0, 0), PALETTE.gunmetal, { smooth: true });
    b.add(new THREE.CylinderGeometry(0.043, 0.05, 0.36, 8), at(x, 0, -0.56, half, 0, 0), STEEL, { smooth: true });
    b.add(new THREE.CylinderGeometry(0.07, 0.07, 0.09, 8), at(x, 0, MUZZLE_Z - GUN_PIVOT_Z + 0.07, half, 0, 0), PALETTE.gunmetal);
    b.add(new THREE.CylinderGeometry(0.04, 0.04, 0.012, 8), at(x, 0, MUZZLE_Z - GUN_PIVOT_Z + 0.022, half, 0, 0), 0xffffff, { glow: true });
    // Strut up to the deck.
    b.box(0.07, 0.12, 0.1, at(x, 0.12, 0.06), SHADOW);
  }
  return b.build();
}

function riveterAssets(accent: number): RiveterAssets {
  if (!assets) {
    const plume = new THREE.ConeGeometry(0.1, 0.5, 8, 3, true);
    // Tip down, base at the nozzle; white-hot at the bell, fading out toward the tip.
    plume.rotateX(Math.PI);
    plume.translate(0, -0.25, 0);
    shadeGlow(plume, (_x, y) => lerp(1.5, 0.1, Math.pow(clamp(-y / 0.5, 0, 1), 0.7)));
    // A lens: the front half of a sphere with its pole forward, shaded in rings around the pole.
    const eye = new THREE.SphereGeometry(EYE_RADIUS, 16, 7, 0, TAU, 0, Math.PI * 0.5);
    eye.rotateX(-Math.PI / 2);
    shadeGlow(eye, (_x, _y, z) => eyeShade(Math.acos(clamp(-z / EYE_RADIUS, -1, 1)) / (Math.PI * 0.5)));
    assets = {
      hull: buildHull(),
      guns: buildGuns(),
      eye,
      plume,
      chassis: makeChassisMaterial(accent, CHASSIS_GLOW),
      glow: makeGlowMaterial(accent, EYE_GLOW, true),
    };
  }
  return assets;
}

const shot: ProjectileOptions & { position: THREE.Vector3; velocity: THREE.Vector3 } = {
  kind: 'plasmaBolt',
  position: new THREE.Vector3(),
  velocity: new THREE.Vector3(),
  faction: 'enemy',
  ownerId: 0,
  damage: 0,
  weapon: 'enemy',
};
const loopOptions: LoopOptions = { volume: 0.5, pitch: 1, fadeIn: 0.2, priority: 1, owner: 0 };
const want = new THREE.Vector3();
const muzzle = new THREE.Vector3();
const aim = new THREE.Vector3();
const lead = new THREE.Vector3();
const flat = new THREE.Vector3();

function createRiveter(ctx: GameContext, actor: EnemyActor): RiveterBehavior {
  const def = actor.def;
  const tuning = def.tuning;
  const hover = tuning.hover ?? 1.3;
  const burstCount = Math.max(1, Math.round(tuning.burstCount ?? 3));
  const burstInterval = Math.max(0.03, tuning.burstInterval ?? 0.14);
  const strafeSeconds = Math.max(0.3, tuning.strafeSeconds ?? 1.8);
  const aimError = tuning.aimError ?? 0.02;
  const telegraph = Math.max(0.35, def.telegraphSeconds);
  const prefer = lerp(def.rangeMin, def.rangeMax, 0.35);

  // --- meshes ---
  const shared = riveterAssets(def.accent);
  const chassis = shared.chassis.clone();
  const eyeGlow = shared.glow.clone();
  const plumeGlow = shared.glow.clone();
  /** The hovering machine: bobs, banks and pitches as one. */
  const frame = new THREE.Group();
  frame.rotation.order = 'YXZ';
  const hull = new THREE.Mesh(shared.hull, chassis);
  hull.castShadow = true;
  const guns = new THREE.Mesh(shared.guns, chassis);
  guns.castShadow = true;
  guns.position.set(0, GUN_Y, GUN_PIVOT_Z);
  const eye = new THREE.Mesh(shared.eye, eyeGlow);
  eye.position.set(0, EYE_Y, EYE_Z + 0.09);
  const plume = new THREE.Mesh(shared.plume, plumeGlow);
  plume.position.set(0, NOZZLE_Y - 0.04, 0.065);
  frame.add(hull, guns, eye, plume);
  actor.root.add(frame);

  actor.spheres.push(makeHitSphere(0.56, 'body'), makeHitSphere(0.21, 'weak'), makeHitSphere(0.23, 'body'), makeHitSphere(0.23, 'body'));
  const bodySphere = actor.spheres[0] as HitSphere;
  const eyeSphere = actor.spheres[1] as HitSphere;
  const podRight = actor.spheres[2] as HitSphere;
  const podLeft = actor.spheres[3] as HitSphere;

  // --- state ---
  const move = new StateMachine<RiveterMove>('approach');
  const attack = new StateMachine<RiveterAttack>('idle');
  const follower = new FlowFollower();
  const flash = new HitFlash();
  const charge = new StreamTicker();
  const smoke = new StreamTicker();
  const drive = new THREE.Vector3();
  /**
   * Every number that changes per substep lives in this one object: a captured `let` that holds a
   * fraction costs a heap allocation on every write, a field of an object does not.
   */
  const s = {
    strafeSide: 1,
    strafeLeft: 0,
    blocked: 0,
    unseen: 0,
    cooldown: 0,
    shotsLeft: 0,
    shotLeft: 0,
    barrel: 1,
    idleLeft: 0,
    hurtGap: 0,
    loopLeft: 0,
    clock: 0,
    phase: 0,
    // pose channels
    bank: 0,
    lean: 0,
    gunPitch: 0,
    recoil: 0,
    flare: 0,
    flinch: 0,
    lift: 0,
    look: 0,
    gaze: 0,
  };
  let hoverLoop: LoopHandle = NO_LOOP;

  // The pose is computed in three short steps rather than one long function: the engine only inlines
  // the small vector and maths helpers into a caller of modest size, and every call it does not inline
  // boxes its fractional arguments on the heap.

  /** Aim point, hit spheres and root from position / yaw / hover. */
  const place = (): void => {
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    // forward = (-sin, 0, -cos), right = (cos, 0, -sin)
    s.lift = hover + hoverBob(s.clock, s.phase, 0.07, 0.42) - s.flinch * 0.06;
    const cy = p.y + s.lift;
    actor.aimPoint.set(p.x, cy, p.z);
    bodySphere.center.set(p.x + sin * 0.14, cy, p.z + cos * 0.14);
    eyeSphere.center.set(p.x - sin * 0.36, cy + EYE_Y, p.z - cos * 0.36);
    podRight.center.set(p.x + cos * GUN_X - sin * 0.42, cy + GUN_Y, p.z - sin * GUN_X - cos * 0.42);
    podLeft.center.set(p.x - cos * GUN_X - sin * 0.42, cy + GUN_Y, p.z + sin * GUN_X - cos * 0.42);

    actor.root.position.copy(p);
    actor.root.rotation.y = actor.yaw;
  };

  /** Hull and guns: bank into the strafe, lean into acceleration, jolt when hit. */
  const poseHull = (dt: number): void => {
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const v = actor.velocity;
    const lateral = v.x * cos - v.z * sin;
    const forward = -v.x * sin - v.z * cos;
    s.bank = damp(s.bank, clamp(-lateral * 0.075, -0.4, 0.4), 6, dt);
    s.lean = damp(s.lean, clamp(-forward * 0.05, -0.25, 0.25), 6, dt);
    s.flinch = s.flinch > 0.004 ? s.flinch * Math.exp(-9 * dt) : 0;
    s.recoil = s.recoil > 0.004 ? s.recoil * Math.exp(-18 * dt) : 0;
    frame.position.set(0, s.lift, 0);
    frame.rotation.set(s.lean + s.flinch * 0.22 + s.recoil * 0.04, Math.sin(s.clock * 0.9 + s.phase * 6) * 0.03, s.bank + Math.sin(s.clock * 1.3 + s.phase * 9) * 0.025);
    guns.rotation.x = s.gunPitch;
    guns.position.z = GUN_PIVOT_Z + s.recoil * 0.09;
  };

  /**
   * Eye, lights and plume: the eye follows its target within the socket, swells and burns as the burst
   * builds, and dims for a blink when the hull is hit.
   */
  const poseLights = (dt: number): void => {
    const p = actor.position;
    const v = actor.velocity;
    const hit = flash.update(dt);
    const target = ctx.player.center;
    const ex = target.x - p.x;
    const ez = target.z - p.z;
    const range = Math.sqrt(ex * ex + ez * ez);
    if (range > 0.5) {
      s.look = damp(s.look, clamp(angleDelta(actor.yaw, dirToYaw(ex, ez)), -EYE_TRAVEL, EYE_TRAVEL), 8, dt);
      s.gaze = damp(s.gaze, clamp(Math.atan2(target.y - (p.y + s.lift + EYE_Y), range), -EYE_TRAVEL, EYE_TRAVEL), 8, dt);
    }
    eye.rotation.set(s.gaze - s.lean, s.look, 0);
    eye.scale.setScalar(1 + s.flare * 0.16);
    setGlow(eyeGlow, def.accent, lerp(EYE_GLOW, EYE_CHARGED, s.flare) * (1 - s.flinch * 0.5) + hit * FLASH_GLOW);
    chassis.emissiveIntensity = CHASSIS_GLOW + s.flare * 2.5 + hit * FLASH_GLOW;
    const thrust = clamp(Math.sqrt(v.x * v.x + v.z * v.z) / Math.max(actor.speed, 1), 0, 1);
    const flicker = 0.85 + 0.15 * Math.sin(s.clock * 47 + s.phase * 20) + 0.08 * Math.sin(s.clock * 113);
    plume.scale.set(1 + thrust * 0.25, (0.8 + thrust * 0.6) * flicker, 1 + thrust * 0.25);
    setGlow(plumeGlow, def.accent, PLUME_GLOW * flicker * (0.8 + thrust * 0.6));
  };

  /** Aim point, hit spheres and meshes from position / yaw / the pose channels. */
  const pose = (dt: number): void => {
    place();
    poseHull(dt);
    poseLights(dt);
  };

  /** World position of the muzzle of one barrel (side +1 right, -1 left) into `out`. */
  const muzzleOf = (side: number, out: THREE.Vector3): THREE.Vector3 => {
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    const reach = -MUZZLE_Z;
    return out.set(
      actor.aimPoint.x + cos * GUN_X * side - sin * reach,
      actor.aimPoint.y + GUN_Y + Math.sin(s.gunPitch) * (reach + GUN_PIVOT_Z),
      actor.aimPoint.z - sin * GUN_X * side - cos * reach,
    );
  };

  const endAttack = (pause: number): void => {
    ctx.enemies.releaseAttackToken(actor.id);
    s.cooldown = Math.max(s.cooldown, pause);
    s.shotsLeft = 0;
    if (attack.state !== 'idle') attack.go('idle');
  };

  const fire = (distance: number): void => {
    const player = ctx.player;
    muzzleOf(s.barrel, muzzle);
    // A muzzle that pokes through a wall must not shoot from the far side of it.
    if (!ctx.collision.lineOfSight(actor.aimPoint, muzzle, COL.PROJECTILE)) muzzle.copy(actor.aimPoint);
    // Lead the body centre along the ground; a jump is not chased.
    flat.set(player.velocity.x, 0, player.velocity.z);
    leadPoint(muzzle, player.center, flat, def.projectileSpeed, LEAD, LEAD_MAX_SECONDS, lead);
    aim.subVectors(lead, muzzle);
    if (aim.lengthSq() < 1e-8) aim.set(-Math.sin(actor.yaw), 0, -Math.cos(actor.yaw));
    aim.normalize();
    scatter(aim, errorAtDistance(aimError, distance, def.rangeMin), ctx.rng);

    shot.position.copy(muzzle);
    shot.velocity.copy(aim).multiplyScalar(def.projectileSpeed);
    shot.ownerId = actor.id;
    shot.damage = def.damage;
    ctx.combat.spawnProjectile(shot);

    const o = fxOptions();
    o.dir.copy(aim);
    o.normal.copy(aim);
    o.velocity.copy(actor.velocity);
    puff(ctx, 'riveterMuzzle', muzzle);
    sayOwned(ctx, 'riveterAttack', muzzle, actor.id, 1, 1 + (burstCount - s.shotsLeft) * 0.05, 2);
    // One pooled light per burst, not per bolt.
    if (s.shotsLeft === burstCount) ctx.fx.lightFlash(muzzle, def.accent, 0.9, 6, 0.12);
    s.recoil = 1;
    s.barrel = -s.barrel;
  };

  const behavior: RiveterBehavior = {
    get move(): RiveterMove {
      return move.state;
    },
    get attack(): RiveterAttack {
      return attack.state;
    },
    get shotsLeft(): number {
      return s.shotsLeft;
    },
    get cooldown(): number {
      return s.cooldown;
    },

    onSpawn(): void {
      move.reset('approach');
      attack.reset('idle');
      follower.reset();
      flash.reset();
      charge.reset();
      smoke.reset();
      drive.set(0, 0, 0);
      s.strafeSide = hash01(actor.id, 1) < 0.5 ? -1 : 1;
      s.strafeLeft = strafeSeconds * (0.5 + hash01(actor.id, 2));
      s.blocked = 0;
      s.unseen = 0;
      // Not the instant it lands, and not all of a group at once.
      s.cooldown = 0.7 + hash01(actor.id, 3) * 1.1;
      s.shotsLeft = 0;
      s.shotLeft = 0;
      s.barrel = hash01(actor.id, 4) < 0.5 ? -1 : 1;
      s.idleLeft = 1.5 + hash01(actor.id, 5) * 4;
      s.hurtGap = 0;
      s.loopLeft = 0;
      s.phase = hash01(actor.id, 6);
      s.clock = s.phase * 10;
      hoverLoop = NO_LOOP;
      s.bank = s.lean = s.gunPitch = s.recoil = s.flare = s.flinch = s.look = s.gaze = 0;
      pose(0);
    },

    update(dt: number): void {
      move.tick(dt);
      attack.tick(dt);
      s.clock += dt;
      if (s.hurtGap > 0) s.hurtGap -= dt;
      if (s.cooldown > 0) s.cooldown -= dt;
      const player = ctx.player;
      const dx = player.position.x - actor.position.x;
      const dz = player.position.z - actor.position.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      const stunned = actor.stun > 0;
      const sees = ctx.enemies.hasLineOfSight(actor.id);
      s.unseen = sees ? 0 : s.unseen + dt;
      const firing = attack.state === 'telegraph' || attack.state === 'burst';

      // --- where to be ---
      switch (move.state) {
        case 'approach':
          if (sees && distance < def.rangeMax * 0.8) move.go('hold');
          break;
        case 'hold':
          if (s.unseen > SIGHT_PATIENCE || distance > def.rangeMax * 0.95) move.go('approach');
          else if (distance < def.rangeMin * 0.75) move.go('retreat');
          break;
        case 'retreat':
          // Far enough again — or backed against something: stand and fight.
          if (distance > def.rangeMin * 1.05 || s.blocked > BLOCKED_SECONDS || s.unseen > SIGHT_PATIENCE) {
            s.blocked = 0;
            move.go(s.unseen > SIGHT_PATIENCE ? 'approach' : 'hold');
          }
          break;
      }
      let speed = actor.speed * (firing ? FIRING_SPEED : 1);
      if (stunned) {
        want.set(0, 0, 0);
      } else if (move.state === 'approach' || distance < 1e-3) {
        want.copy(follower.sample(ctx.nav, actor.position, player.position, TURN_RATE, dt));
      } else {
        const nx = dx / distance;
        const nz = dz / distance;
        s.strafeLeft -= dt;
        if (s.strafeLeft <= 0 || (move.state === 'hold' && s.blocked > BLOCKED_SECONDS)) {
          s.strafeSide = -s.strafeSide;
          s.strafeLeft = strafeSeconds * (0.7 + ctx.rng.next() * 0.7);
          s.blocked = 0;
        }
        if (move.state === 'hold') {
          // Circle at the preferred distance, drifting in or out toward it.
          const radial = clamp((distance - prefer) / 5, -1, 1) * 0.6;
          want.set(-nz * s.strafeSide + nx * radial, 0, nx * s.strafeSide + nz * radial);
          speed *= 0.85;
        } else {
          want.set(-nx - nz * s.strafeSide * 0.45, 0, -nz + nx * s.strafeSide * 0.45);
        }
        want.normalize();
      }
      accelerateXZ(drive, want.x * speed, want.z * speed, ACCEL, dt);
      ctx.enemies.moveGround(actor, drive, dt);
      const wanted = Math.sqrt(drive.x * drive.x + drive.z * drive.z);
      const achieved = Math.sqrt(actor.velocity.x * actor.velocity.x + actor.velocity.z * actor.velocity.z);
      s.blocked = wanted > 1 && achieved < wanted * 0.35 ? s.blocked + dt : 0;

      if (sees || firing) actor.yaw = turnToward(actor.yaw, dx, dz, FACE_RATE, dt);
      else actor.yaw = turnToward(actor.yaw, actor.velocity.x, actor.velocity.z, TURN_RATE, dt);
      // The guns track the body centre in pitch.
      const drop = player.center.y - (actor.position.y + s.lift + GUN_Y);
      s.gunPitch = damp(s.gunPitch, sees ? clamp(Math.atan2(drop, Math.max(distance, 1)), -0.6, 0.6) : 0, 9, dt);

      // --- voice ---
      // One look at the loop every LOOP_REFRESH: start it when it is missing (audio was just unlocked,
      // or the mixer had no voice to spare a moment ago), steer it when it runs.
      s.loopLeft -= dt;
      if (s.loopLeft <= 0) {
        s.loopLeft = LOOP_REFRESH;
        if (!hoverLoop.active && ctx.audio.unlocked) {
          loopOptions.position = actor.aimPoint;
          loopOptions.owner = actor.id;
          hoverLoop = ctx.audio.loop('riveterHover', loopOptions);
        }
        if (hoverLoop.active) {
          const thrust = clamp(achieved / Math.max(actor.speed, 1), 0, 1);
          hoverLoop.setPosition(actor.aimPoint);
          hoverLoop.setVolume(0.45 + thrust * 0.35, LOOP_REFRESH);
          hoverLoop.setPitch(0.92 + thrust * 0.18);
        }
      }
      if (attack.state === 'idle') {
        s.idleLeft -= dt;
        if (s.idleLeft <= 0) {
          s.idleLeft = 4 + ctx.cosmeticRng.next() * 5;
          sayOwned(ctx, 'riveterIdle', actor.aimPoint, actor.id, 0.8, 1, 0);
        }
      }
      if (actor.hp < actor.maxHp * SMOKE_HEALTH && smoke.due(dt)) {
        const o = fxOptions();
        o.velocity.copy(actor.velocity);
        puff(ctx, 'enemySmoke', actor.aimPoint);
      }

      // --- the gun ---
      switch (attack.state) {
        case 'idle':
          s.flare = damp(s.flare, 0, 10, dt);
          if (
            s.cooldown <= 0 &&
            !stunned &&
            sees &&
            distance <= def.rangeMax + 2 &&
            distance >= 2.5 &&
            facingError(actor.yaw, dx, dz) <= AIM_TOLERANCE &&
            ctx.enemies.canAttack &&
            ctx.enemies.tryAcquireAttackToken(actor.id)
          ) {
            attack.go('telegraph');
            charge.reset();
            sayOwned(ctx, 'riveterTelegraph', actor.aimPoint, actor.id, 1, 1, 2);
          }
          break;

        case 'telegraph': {
          // Eye flare + chirp: the player gets this long to break the line or get moving.
          const progress = clamp(attack.time / telegraph, 0, 1);
          s.flare = damp(s.flare, 0.35 + progress * 0.65, 20, dt);
          if (stunned || !ctx.enemies.canAttack || s.unseen > CHARGE_SIGHT_PATIENCE) {
            endAttack(0.8);
            break;
          }
          if (charge.due(dt)) {
            const o = fxOptions();
            o.charge = progress;
            o.velocity.copy(actor.velocity);
            puff(ctx, 'riveterCharge', eyeSphere.center);
          }
          if (attack.time >= telegraph) {
            attack.go('burst');
            s.shotsLeft = burstCount;
            s.shotLeft = 0;
          }
          break;
        }

        case 'burst':
          s.flare = damp(s.flare, 1, 20, dt);
          if (stunned || !ctx.enemies.canAttack) {
            endAttack(def.attackCooldown * 0.5);
            break;
          }
          s.shotLeft -= dt;
          if (s.shotLeft <= 0) {
            fire(distance);
            s.shotsLeft--;
            s.shotLeft += burstInterval;
            if (s.shotsLeft <= 0) {
              ctx.enemies.releaseAttackToken(actor.id);
              s.cooldown = def.attackCooldown * (0.85 + ctx.rng.next() * 0.4);
              attack.go('recover');
            }
          }
          break;

        case 'recover':
          s.flare = damp(s.flare, 0, 7, dt);
          if (attack.time >= RECOVER_SECONDS) attack.go('idle');
          break;
      }
      pose(dt);
    },

    animate(dt: number): void {
      s.clock += dt;
      // Standing down: the charge is gone (the manager freed the token and cut the chirp).
      if (attack.state !== 'idle') {
        attack.go('idle');
        s.shotsLeft = 0;
        s.cooldown = Math.max(s.cooldown, 0.8);
      }
      hoverLoop = NO_LOOP;
      drive.set(0, 0, 0);
      actor.velocity.set(0, 0, 0);
      s.flare = damp(s.flare, 0, 8, dt);
      s.gunPitch = damp(s.gunPitch, 0, 6, dt);
      pose(dt);
    },

    onDamaged(): void {
      flash.hit(1);
      s.flinch = 1;
      if (s.hurtGap <= 0) {
        s.hurtGap = HURT_SOUND_GAP;
        sayOwned(ctx, 'riveterHurt', actor.aimPoint, actor.id, 0.9, 1, 1);
      }
    },

    onKilled(_info: Readonly<DamageInfo>): void {
      burst(ctx, 'deathRiveter', actor.aimPoint);
      // No owner: the despawn that follows in this call stack cuts everything the actor owns.
      say(ctx, 'riveterDeath', actor.aimPoint, 1, 1, 2);
    },

    onDespawn(): void {
      move.reset('approach');
      attack.reset('idle');
      flash.reset();
      drive.set(0, 0, 0);
      s.shotsLeft = 0;
      hoverLoop = NO_LOOP;
      s.bank = s.lean = s.gunPitch = s.recoil = s.flare = s.flinch = 0;
    },
  };
  return behavior;
}

export const riveterKind: EnemyKind = {
  type: 'riveter',
  create: createRiveter,
};
