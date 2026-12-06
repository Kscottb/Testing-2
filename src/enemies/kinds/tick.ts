/**
 * TICK — the rolling bomb. A faceted armour ball studded with spikes around a reactor core that shows
 * through the gaps between its plates. It rolls at the player along the flow field, beeping faster and
 * faster, arms inside its trigger range and blows up after a short fuse; shot dead it blows up at once.
 * Other machines are hurt by the blast too — a tick in a pack is a present.
 *
 * 2 draw calls: shell (plates + studs + spikes, one geometry) and core.
 */
import * as THREE from 'three';
import { makeHitSphere } from '../../core/make';
import { clamp, lerp } from '../../core/math';
import { PALETTE } from '../../core/palette';
import type {
  DamageInfo,
  EnemyActor,
  EnemyBehavior,
  EnemyKind,
  ExplosionOptions,
  GameContext,
  HitSphere,
  LoopHandle,
  LoopOptions,
  TelegraphHandle,
  TelegraphOptions,
} from '../../core/types';
import { MeshBuilder, makeChassisMaterial, makeGlowMaterial, setGlowMix } from '../shared/build';
import { NO_LOOP, NO_TELEGRAPH, burst, fxOptions, puff, say, sayOwned } from '../shared/feedback';
import { StateMachine } from '../shared/fsm';
import { HitFlash, StreamTicker } from '../shared/pose';
import { FlowFollower, accelerateXZ, hash01 } from '../shared/steer';

export type TickState = 'roll' | 'armed';

/** What tests may look at on a tick's behaviour object. */
export interface TickBehavior extends EnemyBehavior {
  readonly state: TickState;
  /** Seconds of fuse burnt (0 while not armed). */
  readonly fuse: number;
}

// --- shape -------------------------------------------------------------------------------------
/** Radius of the plate shell; the spikes reach out to SPIKE_TIP. The ball rests on def.radius. */
const SHELL_RADIUS = 0.4;
const CORE_RADIUS = 0.325;
const SPIKE_TIP = 0.63;
const PLATE_INSET = 0.2;
const PLATE_DEPTH = 0.8;

// --- behaviour ---------------------------------------------------------------------------------
/** Acceleration of the rolling ball in m/s^2: it needs a moment to get going and to turn around. */
const ACCEL = 15;
/** How fast the smoothed flow heading may turn, rad/s. */
const TURN_RATE = 6.5;
/** Speed factor while the fuse burns: it still closes in, but the player can back out of the blast. */
const ARMED_SPEED = 0.5;
/**
 * It arms for a player whose centre is at most this far above or below its own: someone standing on a
 * cargo container (2.3 m) is still caught by the blast from underneath, someone on a walkway is not.
 */
const ARM_HEIGHT = 3;
/** Loop volume / pitch are refreshed this often, not every substep. */
const LOOP_REFRESH = 0.1;
const HURT_SOUND_GAP = 0.15;

// --- look --------------------------------------------------------------------------------------
const CORE_GLOW = 2.4;
const CORE_PULSE = 4.5;
const CORE_ARMED = 9;
const STUD_GLOW = 1.3;
const STUD_PULSE = 5;
const FLASH_GLOW = 7;

interface TickAssets {
  shell: THREE.BufferGeometry;
  core: THREE.BufferGeometry;
  chassis: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
}

let assets: TickAssets | null = null;

function buildShell(): THREE.BufferGeometry {
  const builder = new MeshBuilder();
  const ico = new THREE.IcosahedronGeometry(SHELL_RADIUS, 0);
  const source = ico.index ? ico.toNonIndexed() : ico;
  const pos = source.getAttribute('position');
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const outer = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const inner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const centroid = new THREE.Vector3();
  const mid = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const identity = new THREE.Matrix4();
  const directions: THREE.Vector3[] = [];

  /** One triangle wound so that it faces along `facing`. */
  const tri = (out: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, facing: THREE.Vector3): void => {
    normal.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
    if (normal.dot(facing) >= 0) out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    else out.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
  };

  for (let face = 0; face * 3 < pos.count; face++) {
    centroid.set(0, 0, 0);
    for (let k = 0; k < 3; k++) {
      corner[k].fromBufferAttribute(pos, face * 3 + k);
      centroid.add(corner[k]);
      if (!directions.some((d) => d.distanceToSquared(corner[k]) < 1e-6)) directions.push(corner[k].clone());
    }
    centroid.multiplyScalar(1 / 3);
    // A plate: the face pulled in from its edges (the gaps show the core) and given thickness.
    for (let k = 0; k < 3; k++) {
      outer[k].copy(corner[k]).lerp(centroid, PLATE_INSET);
      inner[k].copy(outer[k]).multiplyScalar(PLATE_DEPTH);
    }
    const top: number[] = [];
    const walls: number[] = [];
    tri(top, outer[0], outer[1], outer[2], centroid);
    for (let k = 0; k < 3; k++) {
      const a = outer[k];
      const b = outer[(k + 1) % 3] as THREE.Vector3;
      const ia = inner[k];
      const ib = inner[(k + 1) % 3] as THREE.Vector3;
      mid.addVectors(a, b).multiplyScalar(0.5).sub(centroid);
      tri(walls, a, b, ib, mid);
      tri(walls, a, ib, ia, mid);
    }
    const plate = new THREE.BufferGeometry();
    plate.setAttribute('position', new THREE.Float32BufferAttribute(top, 3));
    // Three tones of plate, spread so that no two neighbours match: the ball reads as panelled armour.
    const tone = face % 3 === 0 ? PALETTE.gunmetalLight : face % 3 === 1 ? PALETTE.gunmetal : 0x2d333a;
    builder.add(plate, identity, tone);
    const rim = new THREE.BufferGeometry();
    rim.setAttribute('position', new THREE.Float32BufferAttribute(walls, 3));
    builder.add(rim, identity, 0x14171b);
  }
  if (source !== ico) source.dispose();
  ico.dispose();

  // A stud where five plates meet, with a warning light around the foot of its spike.
  const up = new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  for (const direction of directions) {
    const d = direction.clone().normalize();
    q.setFromUnitVectors(up, d);
    m.compose(p.copy(d).multiplyScalar(SHELL_RADIUS - 0.025), q, one);
    builder.add(new THREE.CylinderGeometry(0.105, 0.135, 0.07, 6), m, PALETTE.gunmetalLight);
    m.compose(p.copy(d).multiplyScalar(SHELL_RADIUS + 0.022), q, one);
    builder.add(new THREE.CylinderGeometry(0.082, 0.1, 0.03, 6), m, 0xffffff, { glow: true });
    const length = SPIKE_TIP - SHELL_RADIUS - 0.02;
    m.compose(p.copy(d).multiplyScalar(SHELL_RADIUS + 0.02 + length * 0.5), q, one);
    builder.add(new THREE.ConeGeometry(0.06, length, 5), m, 0x6b747e);
  }
  return builder.build();
}

function tickAssets(accent: number): TickAssets {
  if (!assets) {
    assets = {
      shell: buildShell(),
      core: new THREE.IcosahedronGeometry(CORE_RADIUS, 1),
      chassis: makeChassisMaterial(accent, STUD_GLOW),
      glow: makeGlowMaterial(accent, CORE_GLOW),
    };
  }
  return assets;
}

// Shared scratch (one thread, read and copied by the callee during the call).
const explosion: ExplosionOptions & { position: THREE.Vector3 } = {
  position: new THREE.Vector3(),
  radius: 0,
  damage: 0,
  faction: 'enemy',
  ownerId: 0,
  friendlyFire: true,
  creditPlayer: false,
  weapon: 'enemy',
};
const ringOptions: TelegraphOptions & { position: THREE.Vector3 } = {
  kind: 'circle',
  position: new THREE.Vector3(),
  radius: 1,
  seconds: 0,
  owner: 0,
};
const loopOptions: LoopOptions = { volume: 0, pitch: 1, fadeIn: 0.15, priority: 0, owner: 0 };
const spin = new THREE.Quaternion();
const axis = new THREE.Vector3();
const rest = new THREE.Euler();

function createTick(ctx: GameContext, actor: EnemyActor): TickBehavior {
  const def = actor.def;
  const tuning = def.tuning;
  const triggerRange = tuning.triggerRange ?? def.rangeMax;
  const fuseSeconds = Math.max(0.05, tuning.fuse ?? def.telegraphSeconds);
  const blastRadius = tuning.blastRadius ?? 5;
  const beepFast = Math.max(0.03, tuning.beepFast ?? 0.09);
  const beepSlow = Math.max(beepFast * 2, tuning.beepSlow ?? 0.6);
  const beepRange = Math.max(triggerRange + 1, tuning.beepRange ?? 18);

  const shared = tickAssets(def.accent);
  const chassis = shared.chassis.clone();
  const glow = shared.glow.clone();
  const shell = new THREE.Mesh(shared.shell, chassis);
  shell.castShadow = true;
  const core = new THREE.Mesh(shared.core, glow);
  actor.root.add(shell, core);
  actor.spheres.push(makeHitSphere(def.radius, 'body'));
  const body = actor.spheres[0] as HitSphere;

  const fsm = new StateMachine<TickState>('roll');
  const follower = new FlowFollower();
  const flash = new HitFlash();
  const stream = new StreamTicker();
  /** The velocity the tick is trying to roll at (acceleration-limited intent, XZ). */
  const drive = new THREE.Vector3();
  /**
   * Every number that changes per substep lives in this one object: a captured `let` that holds a
   * fraction costs a heap allocation on every write, a field of an object does not.
   */
  const s = {
    fuse: 0,
    /** Fills from 0 to 1 between two beeps, at a rate set by the distance to the player. */
    beepPhase: 0,
    pulse: 0,
    idleLeft: 0,
    hurtGap: 0,
    loopLeft: 0,
    clock: 0,
  };
  let ring: TelegraphHandle = NO_TELEGRAPH;
  let rollLoop: LoopHandle = NO_LOOP;

  /** Aim point, hit sphere and meshes from position (the ball rests on the floor). */
  const pose = (dt: number): void => {
    const p = actor.position;
    const heat = fsm.state === 'armed' ? clamp(s.fuse / fuseSeconds, 0, 1) : 0;
    actor.aimPoint.set(p.x, p.y + def.radius, p.z);
    body.center.copy(actor.aimPoint);
    actor.root.position.copy(p);
    actor.root.rotation.y = 0;

    s.pulse = s.pulse > 0.004 ? s.pulse * Math.exp(-9 * dt) : 0;
    const hit = flash.update(dt);
    // The fuse makes it shiver and swell.
    const shake = heat * 0.022;
    const sx = Math.sin(s.clock * 91) * shake;
    const sz = Math.cos(s.clock * 77) * shake;
    const swell = 1 + heat * heat * 0.12 + s.pulse * 0.025;
    shell.position.set(sx, def.radius, sz);
    shell.scale.setScalar(swell);
    core.position.set(sx, def.radius, sz);
    core.scale.setScalar(1 + s.pulse * 0.07 + heat * 0.16);

    chassis.emissiveIntensity = STUD_GLOW + s.pulse * STUD_PULSE + heat * 3 + hit * FLASH_GLOW;
    setGlowMix(glow, def.accent, PALETTE.hazard, heat * 0.75, lerp(CORE_GLOW, CORE_ARMED, heat) + s.pulse * CORE_PULSE + hit * FLASH_GLOW);
  };

  /** Turn the shell as the ball rolls over the floor by the distance it actually covered. */
  const roll = (dt: number): void => {
    const v = actor.velocity;
    const speed = Math.sqrt(v.x * v.x + v.z * v.z);
    if (speed < 0.02 || dt <= 0) return;
    // omega = up x v / r: the contact point stands still.
    axis.set(v.z / speed, 0, -v.x / speed);
    spin.setFromAxisAngle(axis, (speed * dt) / def.radius);
    shell.quaternion.premultiply(spin).normalize();
  };

  const disarm = (): void => {
    if (fsm.state !== 'roll') fsm.go('roll');
    s.fuse = 0;
    ring.cancel();
    ring = NO_TELEGRAPH;
  };

  const arm = (): void => {
    fsm.go('armed');
    s.fuse = 0;
    // Arming is heard at once.
    s.beepPhase = 1;
    stream.reset();
    sayOwned(ctx, 'tickTelegraph', actor.aimPoint, actor.id, 1, 1, 2);
    ringOptions.position.copy(actor.position);
    ringOptions.radius = blastRadius;
    ringOptions.owner = actor.id;
    ring = ctx.fx.telegraph(ringOptions);
  };

  const blast = (creditPlayer: boolean): void => {
    explosion.position.copy(actor.aimPoint);
    explosion.radius = blastRadius;
    explosion.damage = def.damage;
    explosion.ownerId = actor.id;
    explosion.creditPlayer = creditPlayer;
    ctx.combat.explode(explosion);
  };

  const behavior: TickBehavior = {
    get state(): TickState {
      return fsm.state;
    },
    get fuse(): number {
      return s.fuse;
    },

    onSpawn(): void {
      fsm.reset('roll');
      follower.reset();
      flash.reset();
      stream.reset();
      drive.set(0, 0, 0);
      s.fuse = 0;
      s.pulse = 0;
      s.hurtGap = 0;
      s.loopLeft = 0;
      s.clock = hash01(actor.id, 1) * 10;
      s.beepPhase = hash01(actor.id, 2) * 0.8;
      s.idleLeft = 1 + hash01(actor.id, 3) * 3;
      ring = NO_TELEGRAPH;
      rollLoop = NO_LOOP;
      // A resting pose that shows plates, studs and spikes from every side.
      shell.quaternion.setFromEuler(rest.set(0.4 + hash01(actor.id, 4), hash01(actor.id, 5) * 6.28, 0.2));
      pose(0);
    },

    update(dt: number): void {
      fsm.tick(dt);
      s.clock += dt;
      if (s.hurtGap > 0) s.hurtGap -= dt;
      const player = ctx.player;
      const dx = player.position.x - actor.position.x;
      const dz = player.position.z - actor.position.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      const stunned = actor.stun > 0;
      const armed = fsm.state === 'armed';

      // --- rolling ---
      if (stunned) {
        accelerateXZ(drive, 0, 0, ACCEL * 2, dt);
      } else {
        const heading = follower.sample(ctx.nav, actor.position, player.position, TURN_RATE, dt);
        const speed = actor.speed * (armed ? ARMED_SPEED : 1);
        accelerateXZ(drive, heading.x * speed, heading.z * speed, ACCEL, dt);
      }
      ctx.enemies.moveGround(actor, drive, dt);
      // Against a wall the intent must not wind up beyond what the floor allowed.
      const achieved = Math.sqrt(actor.velocity.x * actor.velocity.x + actor.velocity.z * actor.velocity.z);
      const wanted = Math.sqrt(drive.x * drive.x + drive.z * drive.z);
      if (wanted > achieved + 3 && wanted > 0) drive.multiplyScalar((achieved + 3) / wanted);
      roll(dt);

      // --- voice: beeps and core pulses that speed up as it closes in ---
      // The phase fills by dt / interval, so the rhythm follows the distance at once, not one beep late.
      const closeness = 1 - clamp((distance - triggerRange) / (beepRange - triggerRange), 0, 1);
      s.beepPhase += dt / (armed ? beepFast : lerp(beepSlow, beepFast * 2, closeness));
      if (s.beepPhase >= 1) {
        s.beepPhase = s.beepPhase < 2 ? s.beepPhase - 1 : 0;
        s.pulse = 1;
        if (closeness > 0 || armed) {
          sayOwned(ctx, 'tickBeep', actor.aimPoint, actor.id, 0.45 + 0.55 * closeness, armed ? 1.5 : 0.9 + 0.4 * closeness, armed ? 2 : 0);
        }
      }
      if (closeness <= 0) {
        s.idleLeft -= dt;
        if (s.idleLeft <= 0) {
          s.idleLeft = 3.5 + ctx.cosmeticRng.next() * 3.5;
          sayOwned(ctx, 'tickIdle', actor.aimPoint, actor.id, 0.7, 1, 0);
        }
      }
      // One look at the loop every LOOP_REFRESH: start it when it is missing (audio was just unlocked,
      // or the mixer had no voice to spare a moment ago), steer it when it runs.
      s.loopLeft -= dt;
      if (s.loopLeft <= 0) {
        s.loopLeft = LOOP_REFRESH;
        if (!rollLoop.active && ctx.audio.unlocked) {
          loopOptions.position = actor.aimPoint;
          loopOptions.owner = actor.id;
          rollLoop = ctx.audio.loop('tickRoll', loopOptions);
        }
        if (rollLoop.active) {
          const rolling = clamp(achieved / Math.max(actor.speed, 1), 0, 1);
          rollLoop.setPosition(actor.aimPoint);
          rollLoop.setVolume(0.15 + rolling * 0.75, LOOP_REFRESH);
          rollLoop.setPitch(0.75 + rolling * 0.5);
        }
      }

      // --- the bomb ---
      if (!armed) {
        const level = Math.abs(player.center.y - actor.aimPoint.y) <= ARM_HEIGHT;
        if (!stunned && level && distance <= triggerRange && ctx.enemies.canAttack && ctx.enemies.hasLineOfSight(actor.id)) arm();
      } else {
        // A stunned tick holds its breath: the fuse only burns while it is in control of itself.
        if (!stunned) s.fuse += dt;
        ring.setPosition(actor.position);
        ring.setProgress(clamp(s.fuse / fuseSeconds, 0, 1));
        if (stream.due(dt)) {
          fxOptions().scale = 1 + (s.fuse / fuseSeconds) * 0.6;
          puff(ctx, 'tickArm', actor.aimPoint);
        }
        if (s.fuse >= fuseSeconds) {
          // The player may have died a moment ago in this very substep: then nothing goes off.
          if (!ctx.enemies.canAttack) {
            disarm();
          } else {
            const id = actor.id;
            pose(dt);
            // Blast first, then the self-removal (a world kill: onKilled deals no second blast).
            blast(false);
            say(ctx, 'tickAttack', actor.aimPoint, 1, 1, 2);
            ctx.enemies.kill(id);
            return;
          }
        }
      }
      pose(dt);
    },

    animate(dt: number): void {
      // Standing down: the fuse is off (the manager already removed the ring and cut the sounds).
      if (fsm.state === 'armed') disarm();
      s.clock += dt;
      drive.set(0, 0, 0);
      actor.velocity.set(0, 0, 0);
      rollLoop = NO_LOOP;
      // A slow heartbeat instead of the beeps.
      s.beepPhase += dt / (beepSlow * 1.6);
      if (s.beepPhase >= 1) {
        s.beepPhase = 0;
        s.pulse = 0.6;
      }
      pose(dt);
    },

    onDamaged(): void {
      flash.hit(1);
      if (s.hurtGap <= 0) {
        s.hurtGap = HURT_SOUND_GAP;
        sayOwned(ctx, 'tickHurt', actor.aimPoint, actor.id, 0.9, 1, 1);
      }
    },

    onKilled(info: Readonly<DamageInfo>): void {
      burst(ctx, 'deathTick', actor.aimPoint);
      // No owner: this call stack ends in the despawn that cuts everything the actor owns.
      say(ctx, 'tickDeath', actor.aimPoint, 1, 1, 2);
      // Shot (or blown up) it goes off at once, and whoever started the chain keeps the credit. A world
      // kill only removes it: the proximity blast was requested before kill(), a cull deals nothing.
      if (info.weapon !== 'world') blast(info.faction === 'player' || info.creditPlayer);
    },

    onDespawn(): void {
      fsm.reset('roll');
      s.fuse = 0;
      s.pulse = 0;
      flash.reset();
      drive.set(0, 0, 0);
      ring = NO_TELEGRAPH;
      rollLoop = NO_LOOP;
      shell.scale.setScalar(1);
      core.scale.setScalar(1);
    },
  };
  return behavior;
}

export const tickKind: EnemyKind = {
  type: 'tick',
  create: createTick,
};
