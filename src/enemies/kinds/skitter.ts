/**
 * SKITTER — the swarm crawler. A low wedge of armour on four scythe legs whose knees stand higher than
 * its back. It runs at the player along the flow field, each one curling in from its own side so that a
 * pack ends up around him; from a few metres it crouches for a moment and leaps on a fixed ballistic
 * arc, biting on contact. A leap that misses leaves it skidding and open; up close it rears and bites.
 *
 * 7 draw calls: body, 4 legs, mandibles, eye.
 */
import * as THREE from 'three';
import { clearDamageInfo, makeDamageInfo, makeHitSphere } from '../../core/make';
import { clamp, damp, smoothstep, TAU } from '../../core/math';
import { PALETTE } from '../../core/palette';
import type { DamageInfo, EnemyActor, EnemyBehavior, EnemyKind, GameContext, HitSphere } from '../../core/types';
import { leapHeight, leapVerticalSpeed, makeLeap, solveLeap } from '../shared/ballistics';
import type { Leap } from '../shared/ballistics';
import { MeshBuilder, at, makeChassisMaterial, makeGlowMaterial, setGlow } from '../shared/build';
import { burst, fxOptions, puff, say, sayOwned } from '../shared/feedback';
import { StateMachine } from '../shared/fsm';
import { HitFlash, StreamTicker } from '../shared/pose';
import { FlowFollower, accelerateXZ, facingError, hash01, turnToward } from '../shared/steer';

export type SkitterState = 'chase' | 'crouch' | 'leap' | 'recover' | 'recoil' | 'bite';

/** What tests may look at on a skitter's behaviour object. */
export interface SkitterBehavior extends EnemyBehavior {
  readonly state: SkitterState;
  /** The arc of the leap in progress (or of the last one). */
  readonly leap: Readonly<Leap>;
  /** The leap in progress already bit (or lost its chance to). */
  readonly leapSpent: boolean;
  /** The last leap connected. */
  readonly leapHit: boolean;
}

// --- behaviour ---------------------------------------------------------------------------------
const ACCEL = 38;
const TURN_RATE = 9;
const FACE_RATE = 12;
/** Closest distance worth a leap; nearer than this it walks in and bites. */
const LEAP_MIN_RANGE = 2.6;
/** Height difference to the player beyond which it does not leap / cannot bite. */
const LEAP_MAX_RISE = 2.2;
const BITE_MAX_RISE = 1.3;
/** Flight time limits of a leap in seconds. */
const LEAP_MIN_TIME = 0.3;
const LEAP_MAX_TIME = 0.6;
/** Fraction of the player's movement during the flight that the leap anticipates. */
const LEAP_LEAD = 0.4;
/** Contact reach of the jaws around the head while flying, on top of the player's half width. */
const LEAP_REACH = 0.5;
/** A leap never lasts longer than this (it lands wherever it is). */
const LEAP_TIMEOUT = 1.4;
/** Seconds standing after a leap that hit / skidding after one that missed / settling after a bite. */
const RECOVER_SECONDS = 0.3;
const RECOIL_SECONDS = 0.7;
const BITE_SETTLE_SECONDS = 0.28;
/** The bite still lands if the player backed off by no more than this during the wind-up. */
const BITE_SLACK = 0.45;
/** Distance band in which it curls around the player instead of running straight at him. */
const FLANK_NEAR = 3;
const FLANK_FULL = 7;
const FLANK_FAR = 17;
const HURT_SOUND_GAP = 0.14;
const STEP_SOUND_RANGE = 14;

// --- shape (model space: forward = -Z) ---------------------------------------------------------
const SHOULDER_Y = 0.4;
/** Knee and blade tip of a right leg relative to its shoulder (the leg points along +X). */
const KNEE = new THREE.Vector3(0.3, 0.3, 0);
const BLADE_MID = new THREE.Vector3(0.5, -0.02, 0);
const BLADE_TIP = new THREE.Vector3(0.46, -0.41, 0);
/** Metres of travel per full gait cycle. */
const STRIDE = 1.45;
const SWING = 0.42;
const LIFT = 0.34;

interface LegSpec {
  x: number;
  z: number;
  /** +1 right, -1 left (left legs are the mirrored mesh). */
  side: number;
  /** Rest swing: positive points the leg forward. */
  rest: number;
  /** Gait phase offset: diagonal pairs move together (a trot). */
  phase: number;
  front: boolean;
}

const LEGS: readonly LegSpec[] = [
  { x: 0.24, z: -0.16, side: 1, rest: 0.6, phase: 0, front: true },
  { x: -0.24, z: -0.16, side: -1, rest: 0.6, phase: 0.5, front: true },
  { x: 0.21, z: 0.27, side: 1, rest: -0.62, phase: 0.5, front: false },
  { x: -0.21, z: 0.27, side: -1, rest: -0.62, phase: 0, front: false },
];

// --- look --------------------------------------------------------------------------------------
const CHASSIS_GLOW = 2.2;
const EYE_GLOW = 4;
const EYE_TELEGRAPH = 9;
const FLASH_GLOW = 7;

const STEEL = 0x5d656e;
const PLATE = 0x4b535c;
const BLADE = 0x77808a;
const SHADOW = 0x15181c;

interface SkitterAssets {
  body: THREE.BufferGeometry;
  leg: THREE.BufferGeometry;
  jaw: THREE.BufferGeometry;
  eye: THREE.BufferGeometry;
  chassis: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
}

let assets: SkitterAssets | null = null;

/** Bottom ring then top ring of a hull section: half widths, floor and roof heights at two stations. */
function section(z0: number, w0: number, b0: number, t0: number, z1: number, w1: number, b1: number, t1: number, taper = 0.84): number[] {
  return [
    -w0, b0, z0, w0, b0, z0, w1, b1, z1, -w1, b1, z1,
    -w0 * taper, t0, z0, w0 * taper, t0, z0, w1 * taper, t1, z1, -w1 * taper, t1, z1,
  ];
}

function buildBody(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  // The wedge: a blade of a prow, a broad thorax, a short raised tail.
  b.hexa(section(-0.7, 0.06, 0.3, 0.36, -0.16, 0.3, 0.2, 0.5), PALETTE.gunmetal);
  b.hexa(section(-0.16, 0.3, 0.2, 0.5, 0.3, 0.25, 0.22, 0.57), PALETTE.gunmetal);
  b.hexa(section(0.3, 0.25, 0.22, 0.57, 0.64, 0.1, 0.36, 0.47), PALETTE.gunmetal);
  // Belly keel, darker.
  b.hexa(section(-0.4, 0.1, 0.15, 0.24, 0.42, 0.12, 0.17, 0.26, 1.6), SHADOW);
  // Dorsal armour: three overlapping plates stepping up toward the hump.
  b.hexa(section(-0.5, 0.11, 0.4, 0.44, -0.12, 0.22, 0.5, 0.56, 0.8), PLATE);
  b.hexa(section(-0.16, 0.2, 0.52, 0.6, 0.2, 0.19, 0.57, 0.64, 0.75), PALETTE.gunmetalLight);
  b.hexa(section(0.16, 0.17, 0.57, 0.63, 0.52, 0.09, 0.5, 0.55, 0.7), PLATE);
  // Spine fins.
  b.hexa(section(-0.02, 0.018, 0.6, 0.73, 0.2, 0.018, 0.62, 0.66, 1), STEEL);
  b.hexa(section(0.24, 0.016, 0.6, 0.7, 0.42, 0.016, 0.56, 0.6, 1), STEEL);
  // Lights: a seam along each flank and two tail vents.
  for (const s of [-1, 1]) {
    b.box(0.022, 0.035, 0.4, at(s * 0.262, 0.4, 0.06, 0, s * -0.1, s * 0.3), 0xffffff, { glow: true });
    b.box(0.07, 0.035, 0.03, at(s * 0.09, 0.44, 0.615, -0.25, s * 0.35, 0), 0xffffff, { glow: true });
    // Shoulder blocks the legs hang from.
    b.box(0.12, 0.13, 0.17, at(s * 0.25, SHOULDER_Y, -0.16), STEEL);
    b.box(0.11, 0.12, 0.16, at(s * 0.22, SHOULDER_Y, 0.27), STEEL);
  }
  return b.build();
}

function buildLeg(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const origin = new THREE.Vector3(0.02, 0, 0);
  const out = new THREE.Vector3(1, 0, 0);
  const upward = new THREE.Vector3(0, 1, 0);
  // Femur up to a knee that stands above the back.
  b.strut(origin, KNEE, upward, 0.1, 0.09, 0.075, 0.07, PALETTE.gunmetalLight);
  // Knee joint with its light on the outer face.
  b.add(new THREE.OctahedronGeometry(0.085, 0), at(KNEE.x, KNEE.y, KNEE.z, 0, 0, 0.5), STEEL);
  b.box(0.03, 0.05, 0.05, at(KNEE.x + 0.07, KNEE.y + 0.01, KNEE.z, 0, 0, -0.4), 0xffffff, { glow: true });
  // The scythe: broad in the plane of the leg, thin across it, hooked inward at the tip.
  b.strut(KNEE, BLADE_MID, out, 0.15, 0.05, 0.13, 0.04, BLADE);
  b.strut(BLADE_MID, BLADE_TIP, out, 0.13, 0.04, 0.012, 0.012, BLADE);
  // A back spur at the knee makes the silhouette of a sickle.
  b.strut(KNEE, new THREE.Vector3(KNEE.x + 0.15, KNEE.y + 0.14, 0), out, 0.07, 0.035, 0.008, 0.01, BLADE);
  return b.build();
}

function buildJaw(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const upward = new THREE.Vector3(0, 1, 0);
  for (const s of [-1, 1]) {
    // Two mandibles hooking toward each other in front of the prow (hinge at the origin).
    b.strut(new THREE.Vector3(s * 0.15, 0, 0), new THREE.Vector3(s * 0.17, -0.03, -0.26), upward, 0.035, 0.06, 0.03, 0.045, STEEL);
    b.strut(new THREE.Vector3(s * 0.17, -0.03, -0.26), new THREE.Vector3(s * 0.045, -0.05, -0.47), upward, 0.03, 0.045, 0.008, 0.01, BLADE);
  }
  return b.build();
}

function skitterAssets(accent: number): SkitterAssets {
  if (!assets) {
    assets = {
      body: buildBody(),
      leg: buildLeg(),
      jaw: buildJaw(),
      eye: new THREE.OctahedronGeometry(1, 0),
      chassis: makeChassisMaterial(accent, CHASSIS_GLOW),
      glow: makeGlowMaterial(accent, EYE_GLOW),
    };
  }
  return assets;
}

const hit = makeDamageInfo();
const want = new THREE.Vector3();
const target = new THREE.Vector3();
const head = new THREE.Vector3();
const bitePoint = new THREE.Vector3();

function createSkitter(ctx: GameContext, actor: EnemyActor): SkitterBehavior {
  const def = actor.def;
  const tuning = def.tuning;
  const leapRange = tuning.leapRange ?? 5;
  const leapSpeed = tuning.leapSpeed ?? 15;
  const leapUp = tuning.leapUp ?? 5.5;
  const leapCooldown = tuning.leapCooldown ?? 2.4;
  const biteRange = tuning.biteRange ?? def.rangeMax;
  const windup = Math.max(0.35, def.telegraphSeconds);

  // --- meshes ---
  const shared = skitterAssets(def.accent);
  const chassis = shared.chassis.clone();
  const glow = shared.glow.clone();
  /** Everything that pitches and rolls with the body. */
  const frame = new THREE.Group();
  const body = new THREE.Mesh(shared.body, chassis);
  body.castShadow = true;
  frame.add(body);
  const legs: THREE.Mesh[] = [];
  for (const spec of LEGS) {
    const leg = new THREE.Mesh(shared.leg, chassis);
    leg.castShadow = true;
    leg.position.set(spec.x, SHOULDER_Y, spec.z);
    leg.scale.x = spec.side;
    legs.push(leg);
    frame.add(leg);
  }
  const jaw = new THREE.Mesh(shared.jaw, chassis);
  jaw.position.set(0, 0.29, -0.4);
  frame.add(jaw);
  const eye = new THREE.Mesh(shared.eye, glow);
  eye.position.set(0, 0.455, -0.43);
  eye.rotation.x = 0.27;
  eye.scale.set(0.19, 0.05, 0.15);
  frame.add(eye);
  actor.root.add(frame);

  actor.spheres.push(makeHitSphere(0.5, 'body'), makeHitSphere(0.17, 'weak'));
  const bodySphere = actor.spheres[0] as HitSphere;
  const eyeSphere = actor.spheres[1] as HitSphere;

  // --- state ---
  const fsm = new StateMachine<SkitterState>('chase');
  const follower = new FlowFollower();
  const flash = new HitFlash();
  const sparks = new StreamTicker();
  const drive = new THREE.Vector3();
  const leap = makeLeap();
  let leapTime = 0;
  let leapSpent = false;
  let leapHit = false;
  let leapFloor = 0;
  let leapLeft = 0;
  let biteLeft = 0;
  let bitten = false;
  let idleLeft = 0;
  let hurtGap = 0;
  let flankSide = 1;
  let flankGain = 0.5;
  let pace = 1;
  let clock = 0;
  // pose channels
  let gait = 0;
  let stride = 0;
  let stepped = 0;
  let crouch = 0;
  let rear = 0;
  let air = 0;
  let splay = 0;
  let flinch = 0;
  let pitch = 0;
  let snap = 0;

  /** Aim point, hit spheres and every mesh from position / yaw / the pose channels. */
  const pose = (dt: number): void => {
    const p = actor.position;
    const sin = Math.sin(actor.yaw);
    const cos = Math.cos(actor.yaw);
    // forward = (-sin, 0, -cos)
    actor.aimPoint.set(p.x, p.y + 0.4, p.z);
    bodySphere.center.set(p.x, p.y + 0.42, p.z);
    eyeSphere.center.set(p.x - sin * 0.52, p.y + 0.45 - crouch * 0.1 + rear * 0.12, p.z - cos * 0.52);
    actor.root.position.copy(p);
    actor.root.rotation.y = actor.yaw;

    const speed = Math.hypot(actor.velocity.x, actor.velocity.z);
    const grounded = fsm.state !== 'leap';
    if (grounded) gait += (speed * dt) / STRIDE;
    stride = damp(stride, grounded ? clamp(speed / 3.5, 0, 1) : 0, 14, dt);
    flinch = flinch > 0.004 ? flinch * Math.exp(-10 * dt) : 0;
    snap = snap > 0.004 ? snap * Math.exp(-16 * dt) : 0;
    const flashLevel = flash.update(dt);

    // Body: bob with the trot, sink into the crouch, rear for the bite, follow the arc in the air.
    const bob = Math.abs(Math.sin(gait * TAU)) * 0.035 * stride;
    const breathe = Math.sin(clock * 2.1) * 0.008 * (1 - stride);
    const shiver = crouch * Math.sin(clock * 83) * 0.006;
    frame.position.set(shiver, bob + breathe - crouch * 0.13 + rear * 0.05 - splay * 0.1 - flinch * 0.04, 0);
    frame.rotation.x = pitch - stride * 0.07 - crouch * 0.16 + rear * 0.38 - snap * 0.3;
    frame.rotation.z = flinch * 0.3 * flankSide + splay * Math.sin(clock * 23) * 0.12;

    for (let i = 0; i < LEGS.length; i++) {
      const spec = LEGS[i] as LegSpec;
      const leg = legs[i] as THREE.Mesh;
      const phase = gait + spec.phase;
      const t = phase - Math.floor(phase);
      // Stance: the foot is planted and travels backward. Swing: it lifts and reaches forward.
      let swing: number;
      let lift = 0;
      if (t < 0.5) {
        swing = 1 - t * 4;
      } else {
        const u = (t - 0.5) * 2;
        swing = -Math.cos(u * Math.PI);
        lift = Math.sin(u * Math.PI);
      }
      let yaw = spec.rest + swing * SWING * stride;
      let roll = lift * LIFT * stride + Math.sin(clock * 1.7 + i * 1.9) * 0.02 * (1 - stride);
      // Crouch: the body sinks between the knees. Splay (after a miss): legs flat and wide.
      roll += crouch * 0.26 + splay * 0.42;
      if (spec.front) {
        // Bite: the front scythes go up, then slam down. Leap: they reach for the prey.
        yaw += rear * 0.25 + air * 0.35 - snap * 0.3;
        roll += rear * 0.85 + air * 0.5 - snap * 0.5;
      } else {
        yaw -= air * 0.45 + crouch * 0.12;
        roll += air * 0.2 - rear * 0.1;
      }
      leg.rotation.set(0, yaw * spec.side, roll * spec.side);
    }
    // Mandibles: open wide before an attack, clap shut on the bite.
    const open = clamp(crouch * 0.6 + rear + air * 0.8 - snap * 2, -0.15, 1);
    jaw.scale.x = 1 + open * 0.75;
    jaw.rotation.x = open * 0.22 - snap * 0.25;

    const alert = Math.max(crouch, rear, air * 0.6);
    chassis.emissiveIntensity = CHASSIS_GLOW * (1 + alert * 1.2) + flashLevel * FLASH_GLOW;
    setGlow(glow, def.accent, EYE_GLOW + alert * (EYE_TELEGRAPH - EYE_GLOW) + flashLevel * FLASH_GLOW);
    eye.scale.set(0.19 + alert * 0.05, 0.05 + alert * 0.025, 0.15);
  };

  /** Ease the pose channels toward what the state asks for. */
  const blend = (dt: number, wantCrouch: number, wantRear: number, wantAir: number, wantSplay: number, wantPitch: number): void => {
    crouch = damp(crouch, wantCrouch, 18, dt);
    rear = damp(rear, wantRear, 16, dt);
    air = damp(air, wantAir, 14, dt);
    splay = damp(splay, wantSplay, 12, dt);
    pitch = damp(pitch, wantPitch, 12, dt);
  };

  const bite = (knockback: number): void => {
    const player = ctx.player;
    clearDamageInfo(hit);
    hit.amount = def.damage;
    hit.type = 'contact';
    hit.faction = 'enemy';
    hit.sourceId = actor.id;
    hit.weapon = 'enemy';
    hit.knockback = knockback;
    hit.dir.set(player.center.x - actor.aimPoint.x, 0, player.center.z - actor.aimPoint.z);
    if (hit.dir.lengthSq() > 1e-8) hit.dir.normalize();
    else hit.dir.set(-Math.sin(actor.yaw), 0, -Math.cos(actor.yaw));
    bitePoint.copy(player.center).addScaledVector(hit.dir, -player.halfWidth);
    hit.point.copy(bitePoint);
    ctx.combat.applyDamage(player.targetId, hit);
    const o = fxOptions();
    o.dir.copy(hit.dir);
    o.normal.copy(hit.dir).negate();
    puff(ctx, 'skitterBite', bitePoint);
    snap = 1;
  };

  /** Advance the ballistic arc by dt. Returns true when it touched down. */
  const fly = (dt: number, mayBite: boolean): boolean => {
    leapTime += dt;
    const p = actor.position;
    const nx = p.x + leap.vx * dt;
    const nz = p.z + leap.vz * dt;
    const y = leapHeight(leap, leapTime);
    // Walls and ledges that rise above the arc stop the horizontal flight; it drops where it is.
    const ahead = ctx.nav.heightAt(nx, nz, Number.NaN);
    if (Number.isNaN(ahead) || ahead > y + 0.35) {
      leap.vx = 0;
      leap.vz = 0;
    } else {
      p.x = nx;
      p.z = nz;
      leapFloor = ahead;
    }
    const vy = leapVerticalSpeed(leap, leapTime);
    actor.velocity.set(leap.vx, vy, leap.vz);
    if ((vy <= 0 && y <= leapFloor) || leapTime >= LEAP_TIMEOUT) {
      p.y = leapFloor;
      actor.velocity.y = 0;
      return true;
    }
    p.y = y;

    if (mayBite && !leapSpent && actor.stun <= 0 && ctx.enemies.canAttack) {
      // Jaws against the player's body: the closest point of his vertical axis to the head.
      const player = ctx.player;
      head.set(p.x - Math.sin(actor.yaw) * 0.35, p.y + 0.4, p.z - Math.cos(actor.yaw) * 0.35);
      const bodyY = clamp(head.y, player.position.y + 0.2, player.position.y + player.height - 0.15);
      const dx = player.position.x - head.x;
      const dz = player.position.z - head.z;
      const dy = bodyY - head.y;
      const reach = LEAP_REACH + player.halfWidth;
      if (dx * dx + dy * dy + dz * dz <= reach * reach && ctx.enemies.hasLineOfSight(actor.id)) {
        leapSpent = true;
        leapHit = true;
        bite(4);
        // It bounces off its prey instead of sailing through it.
        leap.vx *= 0.2;
        leap.vz *= 0.2;
      }
    }
    return false;
  };

  const startLeap = (): void => {
    const player = ctx.player;
    const from = actor.position;
    const distance = Math.hypot(player.position.x - from.x, player.position.z - from.z);
    const flight = clamp(distance / leapSpeed, LEAP_MIN_TIME, LEAP_MAX_TIME);
    // Where he will be if he keeps going, a little short of his centre so that it lands in front of him.
    target.set(
      player.position.x + player.velocity.x * flight * LEAP_LEAD,
      0,
      player.position.z + player.velocity.z * flight * LEAP_LEAD,
    );
    want.set(target.x - from.x, 0, target.z - from.z);
    const reach = want.length();
    if (reach > 1e-3) {
      const range = Math.min(Math.max(reach - 0.25, 0.5), leapRange + 2);
      want.multiplyScalar(range / reach);
      actor.yaw = Math.atan2(-want.x, -want.z);
    } else {
      want.set(-Math.sin(actor.yaw), 0, -Math.cos(actor.yaw));
    }
    // Through the lower body of a player who is standing, jumping or one level up.
    const aimY = clamp(player.position.y + 0.25, from.y - 3, from.y + LEAP_MAX_RISE);
    target.set(from.x + want.x, aimY, from.z + want.z);
    solveLeap(from, target, leapSpeed, leapUp, LEAP_MIN_TIME, LEAP_MAX_TIME, leap);
    leapTime = 0;
    leapSpent = false;
    leapHit = false;
    leapFloor = from.y;
    fsm.go('leap');
    sayOwned(ctx, 'skitterAttack', actor.aimPoint, actor.id, 1, 1, 2);
    const o = fxOptions();
    o.dir.set(-want.x, 0.4, -want.z).normalize();
    puff(ctx, 'skitterLeap', actor.position);
  };

  const behavior: SkitterBehavior = {
    get state(): SkitterState {
      return fsm.state;
    },
    get leap(): Readonly<Leap> {
      return leap;
    },
    get leapSpent(): boolean {
      return leapSpent;
    },
    get leapHit(): boolean {
      return leapHit;
    },

    onSpawn(): void {
      fsm.reset('chase');
      follower.reset();
      flash.reset();
      sparks.reset();
      drive.set(0, 0, 0);
      leapTime = 0;
      leapSpent = false;
      leapHit = false;
      bitten = false;
      hurtGap = 0;
      // Every skitter has its own side, its own pace and its own moment to pounce.
      flankSide = hash01(actor.id, 1) < 0.5 ? -1 : 1;
      flankGain = 0.3 + hash01(actor.id, 2) * 0.65;
      pace = 0.92 + hash01(actor.id, 3) * 0.16;
      leapLeft = 0.25 + hash01(actor.id, 4) * 1.3;
      biteLeft = 0;
      idleLeft = 0.6 + hash01(actor.id, 5) * 3;
      clock = hash01(actor.id, 6) * 20;
      gait = hash01(actor.id, 7);
      stepped = Math.floor(gait);
      stride = 0;
      crouch = rear = air = splay = flinch = pitch = snap = 0;
      pose(0);
    },

    update(dt: number): void {
      fsm.tick(dt);
      clock += dt;
      if (hurtGap > 0) hurtGap -= dt;
      if (leapLeft > 0) leapLeft -= dt;
      if (biteLeft > 0) biteLeft -= dt;
      const player = ctx.player;
      const dx = player.position.x - actor.position.x;
      const dz = player.position.z - actor.position.z;
      const distance = Math.hypot(dx, dz);
      const rise = player.position.y - actor.position.y;
      const stunned = actor.stun > 0;

      switch (fsm.state) {
        case 'chase': {
          if (stunned) {
            accelerateXZ(drive, 0, 0, ACCEL, dt);
            ctx.enemies.moveGround(actor, drive, dt);
            blend(dt, 0, 0, 0, 0.5, 0);
            break;
          }
          const heading = follower.sample(ctx.nav, actor.position, player.position, TURN_RATE, dt);
          want.copy(heading);
          const sees = ctx.enemies.hasLineOfSight(actor.id);
          if (sees && distance > FLANK_NEAR && distance < FLANK_FAR) {
            // Curl in from this one's own side: strongest a few metres out, gone at arm's length.
            const curl = flankGain * smoothstep(FLANK_NEAR, FLANK_FULL, distance) * (1 - smoothstep(FLANK_FULL + 4, FLANK_FAR, distance));
            want.x += (-dz / distance) * flankSide * curl;
            want.z += (dx / distance) * flankSide * curl;
            want.normalize();
          }
          // Inside biting distance it stops shoving and stands its ground.
          const close = distance <= biteRange * 0.8;
          const speed = close ? 0 : actor.speed * pace;
          accelerateXZ(drive, want.x * speed, want.z * speed, ACCEL, dt);
          ctx.enemies.moveGround(actor, drive, dt);
          if (distance < 3.2 && sees) actor.yaw = turnToward(actor.yaw, dx, dz, FACE_RATE, dt);
          else actor.yaw = turnToward(actor.yaw, actor.velocity.x, actor.velocity.z, TURN_RATE, dt);
          blend(dt, 0, 0, 0, 0, 0);

          // Footfalls, only where the player can tell them apart.
          const cycle = Math.floor(gait * 2);
          if (cycle !== stepped) {
            stepped = cycle;
            if (distance < STEP_SOUND_RANGE && (cycle & 1) === 0) sayOwned(ctx, 'skitterStep', actor.position, actor.id, 0.5, 0.9 + pace * 0.15, 0);
          }
          idleLeft -= dt;
          if (idleLeft <= 0) {
            idleLeft = 2.5 + ctx.cosmeticRng.next() * 4;
            sayOwned(ctx, 'skitterIdle', actor.aimPoint, actor.id, 0.8, 1, 0);
          }

          // Decisions. canAttack can have turned false earlier in this very substep.
          if (!ctx.enemies.canAttack || !sees) break;
          if (distance <= biteRange && Math.abs(rise) <= BITE_MAX_RISE) {
            if (biteLeft <= 0) {
              bitten = false;
              fsm.go('bite');
              sayOwned(ctx, 'skitterTelegraph', actor.aimPoint, actor.id, 0.8, 1.25, 1);
            }
          } else if (
            leapLeft <= 0 &&
            distance <= leapRange &&
            distance >= LEAP_MIN_RANGE &&
            rise <= LEAP_MAX_RISE &&
            rise >= -3 &&
            facingError(actor.yaw, dx, dz) < 0.9
          ) {
            fsm.go('crouch');
            sayOwned(ctx, 'skitterTelegraph', actor.aimPoint, actor.id, 1, 1, 2);
          }
          break;
        }

        case 'crouch': {
          // The telegraph: it digs in, opens its jaws and its eye flares. Then it is committed.
          accelerateXZ(drive, 0, 0, ACCEL * 1.5, dt);
          ctx.enemies.moveGround(actor, drive, dt);
          actor.yaw = turnToward(actor.yaw, dx, dz, FACE_RATE, dt);
          blend(dt, 1, 0, 0, 0, 0);
          if (stunned) {
            leapLeft = 0.6;
            fsm.go('chase');
          } else if (fsm.time >= windup) {
            if (ctx.enemies.canAttack) {
              startLeap();
            } else {
              fsm.go('chase');
            }
          }
          break;
        }

        case 'leap': {
          const landed = fly(dt, true);
          blend(dt, 0, 0, 1, 0, clamp(Math.atan2(actor.velocity.y, leapSpeed) * 0.7, -0.5, 0.6));
          if (landed) {
            leapLeft = leapCooldown * (0.85 + hash01(actor.id, 8 + (fsm.transitions & 7)) * 0.4);
            biteLeft = Math.max(biteLeft, def.attackCooldown * 0.5);
            // Carry what is left of the flight into the skid.
            drive.set(leap.vx * 0.5, 0, leap.vz * 0.5);
            sparks.reset();
            fsm.go(leapHit ? 'recover' : 'recoil');
          }
          break;
        }

        case 'recoil': {
          // Missed: it skids on its blades, legs splayed — the moment to shoot it.
          accelerateXZ(drive, 0, 0, 9, dt);
          ctx.enemies.moveGround(actor, drive, dt);
          blend(dt, 0, 0, 0, fsm.time < RECOIL_SECONDS * 0.7 ? 1 : 0, 0);
          if (fsm.time < 0.3 && sparks.due(dt)) burst(ctx, 'enemySparks', actor.position, 0.7);
          if (fsm.time >= RECOIL_SECONDS) fsm.go('chase');
          break;
        }

        case 'recover': {
          accelerateXZ(drive, 0, 0, ACCEL, dt);
          ctx.enemies.moveGround(actor, drive, dt);
          actor.yaw = turnToward(actor.yaw, dx, dz, FACE_RATE * 0.6, dt);
          blend(dt, 0, 0, 0, 0, 0);
          if (fsm.time >= (fsm.previous === 'bite' ? BITE_SETTLE_SECONDS : RECOVER_SECONDS)) fsm.go('chase');
          break;
        }

        case 'bite': {
          // Close quarters: it rears (the wind-up is the telegraph), then the scythes come down.
          accelerateXZ(drive, 0, 0, ACCEL, dt);
          ctx.enemies.moveGround(actor, drive, dt);
          actor.yaw = turnToward(actor.yaw, dx, dz, FACE_RATE, dt);
          blend(dt, 0, bitten ? 0 : 1, 0, 0, 0);
          if (stunned) {
            biteLeft = 0.4;
            fsm.go('chase');
          } else if (!bitten && fsm.time >= windup) {
            bitten = true;
            biteLeft = def.attackCooldown;
            snap = 1;
            sayOwned(ctx, 'skitterAttack', actor.aimPoint, actor.id, 0.9, 1.15, 2);
            if (
              ctx.enemies.canAttack &&
              distance <= biteRange + BITE_SLACK &&
              Math.abs(rise) <= BITE_MAX_RISE &&
              ctx.enemies.hasLineOfSight(actor.id)
            ) {
              bite(2);
            }
            fsm.go('recover');
          }
          break;
        }
      }
      pose(dt);
    },

    animate(dt: number): void {
      clock += dt;
      if (fsm.state === 'leap') {
        // Gravity is not a decision: a skitter caught in the air comes down, harmlessly.
        if (fly(dt, false)) fsm.go('chase');
        blend(dt, 0, 0, 1, 0, 0);
      } else {
        if (fsm.state !== 'chase') fsm.go('chase');
        drive.set(0, 0, 0);
        actor.velocity.set(0, 0, 0);
        blend(dt, 0, 0, 0, 0, 0);
      }
      pose(dt);
    },

    onDamaged(): void {
      flash.hit(1);
      flinch = 1;
      if (hurtGap <= 0) {
        hurtGap = HURT_SOUND_GAP;
        sayOwned(ctx, 'skitterHurt', actor.aimPoint, actor.id, 0.9, 1, 1);
      }
    },

    onKilled(_info: Readonly<DamageInfo>): void {
      burst(ctx, 'deathSkitter', actor.aimPoint);
      // No owner: the despawn that follows in this call stack cuts everything the actor owns.
      say(ctx, 'skitterDeath', actor.aimPoint, 1, 1, 1);
    },

    onDespawn(): void {
      fsm.reset('chase');
      flash.reset();
      drive.set(0, 0, 0);
      crouch = rear = air = splay = flinch = pitch = snap = 0;
    },
  };

  return behavior;
}

export const skitterKind: EnemyKind = {
  type: 'skitter',
  create: createSkitter,
};
