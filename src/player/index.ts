/**
 * The player: first-person controller, camera feel, vitals, dash and Overclock.
 *
 * This file wires the parts together and is the only place that talks to the event bus:
 *   motor.ts     movement on CollisionWorld.moveAndSlide
 *   camera.ts    the camera rig (the one writer of ctx.camera while playing / paused)
 *   vitals.ts    health, shield, last stand, invulnerability
 *   overclock.ts charge meter, activation, countdown, the 'overclock' time-scale request
 *   feedback.ts  every fx, sound, loop, post level, muffle and rumble the player owns
 *   assist.ts    aim-assist look friction
 * Everything runs on the player clock (unscaled dt), so nothing moves while paused or perk-frozen.
 */
import * as THREE from 'three';
import { PLAYER } from '../core/constants';
import { makeDamageInfo, makeHitSphere, makeLookDelta } from '../core/make';
import { clamp, clamp01, dirToYaw, lerp, wrapAngle } from '../core/math';
import { ENEMIES } from '../data/enemies';
import type {
  DamageInfo,
  DamageResult,
  DashState,
  EventMap,
  GameContext,
  GameMode,
  HitTarget,
  OverclockState,
  PlayerSystem,
  Unsubscribe,
  Vec3Like,
} from '../core/types';
import { createAimAssist } from './assist';
import { createCameraRig } from './camera';
import { createFeedback } from './feedback';
import { createMotor, makeMotorInput } from './motor';
import { createOverclock } from './overclock';
import { MOVE, VITALS } from './tuning';
import { createVitals } from './vitals';

/** Radius of the three body hit spheres stacked from the feet to the head. */
const BODY_RADIUS = 0.4;
/** Share of the collision height at which the body centre sits (contract: position + height * 0.55). */
const CENTER_SHARE = 0.55;
/** Overclock points per point of damage dealt to the boss (it gives none on death). */
const BOSS_CHARGE_PER_DAMAGE = 1 / 150;

export function createPlayerSystem(ctx: GameContext): PlayerSystem {
  const motor = createMotor(ctx);
  const rig = createCameraRig(ctx, motor);
  const vitals = createVitals(ctx);
  const overclock = createOverclock(ctx);
  const feedback = createFeedback(ctx, motor, rig, vitals, overclock.state);
  const assist = createAimAssist(ctx);

  const look = makeLookDelta();
  const motorInput = makeMotorInput();
  const scratch = new THREE.Vector3();
  const spheres = [makeHitSphere(BODY_RADIUS), makeHitSphere(BODY_RADIUS), makeHitSphere(BODY_RADIUS)];
  const center = new THREE.Vector3();
  const speedMuls = new Map<string, number>();
  const subscriptions: Unsubscribe[] = [];
  const targetId = ctx.nextId();

  // Reused event payloads (listeners copy what they keep).
  const NONE: Record<string, never> = {};
  const damagedPayload: EventMap['player:damaged'] = {
    amount: 0,
    shieldDamage: 0,
    healthDamage: 0,
    info: makeDamageInfo(),
    dirX: 0,
    dirZ: 0,
    angle: 0,
  };
  const healedPayload: EventMap['player:healed'] = { amount: 0, kind: 'health' };
  const infoPayload: { info: Readonly<DamageInfo> } = { info: damagedPayload.info };
  const lowPayload: EventMap['player:lowHealth'] = { active: false };
  const jumpedPayload: EventMap['player:jumped'] = { double: false };
  const landedPayload: EventMap['player:landed'] = { impactSpeed: 0 };
  const dashedPayload: EventMap['player:dashed'] = { chargesLeft: 0 };
  const startPayload: EventMap['overclock:start'] = { seconds: 0 };

  /** Product of the named external multipliers and the ADS slow-down. */
  let externalMul = 1;
  let adsMoveMul = 1;

  const target: HitTarget = {
    id: targetId,
    faction: 'player',
    alive: true,
    center,
    boundRadius: PLAYER.HEIGHT * CENTER_SHARE,
    spheres,
    takeDamage: (info) => takeDamage(info),
    enemy: null,
  };

  /** Body centre and hit spheres follow the feet and the current collision height. */
  const syncBody = (): void => {
    const p = motor.position;
    const h = motor.height;
    center.set(p.x, p.y + h * CENTER_SHARE, p.z);
    const span = Math.max(0, h - BODY_RADIUS * 2);
    for (let i = 0; i < spheres.length; i++) {
      const sphere = spheres[i];
      if (sphere) sphere.center.set(p.x, p.y + BODY_RADIUS + (span * i) / (spheres.length - 1), p.z);
    }
    target.boundRadius = Math.max(BODY_RADIUS, h * CENTER_SHARE);
  };

  const emitLowHealth = (change: number): void => {
    if (change === 0) return;
    lowPayload.active = change > 0;
    if (lowPayload.active) feedback.lowHealthEntered();
    ctx.events.emit('player:lowHealth', lowPayload);
  };

  const emitHealed = (amount: number, kind: 'health' | 'shield'): void => {
    healedPayload.amount = amount;
    healedPayload.kind = kind;
    ctx.events.emit('player:healed', healedPayload);
  };

  const addOverclockCharge = (points: number): void => {
    if (!vitals.alive) return;
    if (!overclock.addCharge(points)) return;
    feedback.overclockReady();
    ctx.events.emit('overclock:ready', NONE);
  };

  const activateOverclock = (): boolean => {
    if (!vitals.alive || ctx.game.mode !== 'playing') return false;
    if (!overclock.activate()) return false;
    feedback.overclockStarted();
    startPayload.seconds = overclock.state.duration;
    ctx.events.emit('overclock:start', startPayload);
    return true;
  };

  const knockback = (info: Readonly<DamageInfo>): void => {
    if (!(info.knockback !== 0) || !Number.isFinite(info.knockback)) return;
    scratch.copy(info.dir).multiplyScalar(info.knockback / PLAYER.MASS);
    motor.addImpulse(scratch);
  };

  const takeDamage = (info: DamageInfo): DamageResult => {
    const result = vitals.resolve(info);
    const outcome = vitals.outcome;
    if (!outcome.applied) {
      // A pure shove (no damage) still pushes, unless the hit was absorbed outright.
      if (!result.absorbed) knockback(info);
      return result;
    }
    // Everything below may run listeners that damage the player again: keep this hit's numbers.
    const shieldDamage = outcome.shieldDamage;
    const healthDamage = outcome.healthDamage;
    const amount = shieldDamage + healthDamage;
    const died = outcome.died;
    const shieldBroken = outcome.shieldBroken;
    const absorbed = result.absorbed;
    const part = result.part;

    knockback(info);

    // Direction toward the source, flattened; relative to the view for the damage indicator.
    const len = Math.sqrt(info.dir.x * info.dir.x + info.dir.z * info.dir.z);
    const known = len > 1e-6 && Number.isFinite(len);
    const dirX = known ? -info.dir.x / len : 0;
    const dirZ = known ? -info.dir.z / len : 0;
    const angle = known ? wrapAngle(dirToYaw(dirX, dirZ) - rig.yaw) : 0;

    if (!info.silent) {
      rig.punch(angle, amount, known);
      const trauma = Math.min(VITALS.HIT_TRAUMA_MAX, VITALS.HIT_TRAUMA + amount * VITALS.HIT_TRAUMA_PER_DAMAGE);
      rig.addShake(info.splash ? trauma * VITALS.SPLASH_TRAUMA_SHARE : trauma);
    }
    feedback.hit(info, outcome);
    target.alive = !died;

    damagedPayload.amount = amount;
    damagedPayload.shieldDamage = shieldDamage;
    damagedPayload.healthDamage = healthDamage;
    damagedPayload.info = info;
    damagedPayload.dirX = dirX;
    damagedPayload.dirZ = dirZ;
    damagedPayload.angle = angle;
    ctx.events.emit('player:damaged', damagedPayload);
    if (shieldBroken) {
      infoPayload.info = info;
      ctx.events.emit('player:shieldBroken', infoPayload);
    }
    emitLowHealth(vitals.checkLow());
    if (died) {
      if (overclock.end()) {
        feedback.overclockEnded();
        ctx.events.emit('overclock:end', NONE);
      }
      feedback.died();
      infoPayload.info = info;
      ctx.events.emit('player:died', infoPayload);
    }

    result.dealt = amount;
    result.shieldDamage = shieldDamage;
    result.healthDamage = healthDamage;
    result.killed = died;
    result.crit = false;
    result.absorbed = absorbed;
    result.part = part;
    return result;
  };

  const player: PlayerSystem = {
    position: motor.position,
    eye: rig.eye,
    center,
    velocity: motor.velocity,
    forward: rig.forward,
    halfWidth: PLAYER.HALF_WIDTH,
    targetId,
    get yaw(): number {
      return rig.yaw;
    },
    get pitch(): number {
      return rig.pitch;
    },
    get grounded(): boolean {
      return motor.grounded;
    },
    get crouching(): boolean {
      return motor.crouching;
    },
    get sliding(): boolean {
      return motor.sliding;
    },
    get sprinting(): boolean {
      return motor.sprinting;
    },
    get speed(): number {
      return motor.speed;
    },
    get height(): number {
      return motor.height;
    },
    get hp(): number {
      return vitals.hp;
    },
    get maxHp(): number {
      return vitals.maxHp;
    },
    get shield(): number {
      return vitals.shield;
    },
    get maxShield(): number {
      return vitals.maxShield;
    },
    get alive(): boolean {
      return vitals.alive;
    },
    get invulnerable(): boolean {
      return vitals.invulnerable;
    },
    get fov(): number {
      return rig.fov;
    },
    get dash(): DashState {
      return motor.dash;
    },
    get overclock(): OverclockState {
      return overclock.state;
    },
    get lastStandCharges(): number {
      return vitals.lastStandCharges;
    },

    takeDamage,

    heal(amount: number): number {
      const gain = vitals.heal(amount);
      if (gain > 0) {
        feedback.healed();
        emitHealed(gain, 'health');
        emitLowHealth(vitals.checkLow());
      }
      return gain;
    },

    addShield(amount: number): number {
      const gain = vitals.addShield(amount);
      if (gain > 0) emitHealed(gain, 'shield');
      return gain;
    },

    launch(velocity: Vec3Like): void {
      if (!vitals.alive) return;
      motor.launch(velocity);
    },

    addImpulse(velocity: Vec3Like): void {
      motor.addImpulse(velocity);
    },

    teleport(position: Vec3Like, yaw?: number, pitch?: number): void {
      motor.teleport(position);
      if (yaw !== undefined || pitch !== undefined) rig.setLook(yaw ?? rig.yaw, pitch ?? rig.pitch);
      rig.snap();
      syncBody();
    },

    setLook(yaw: number, pitch: number): void {
      rig.setLook(yaw, pitch);
    },

    getAimRay(origin: THREE.Vector3, dir: THREE.Vector3): void {
      origin.copy(rig.eye);
      dir.copy(rig.forward);
    },

    addRecoil(pitch: number, yaw: number): void {
      rig.addRecoil(pitch, yaw);
    },

    addShake(trauma: number): void {
      rig.addShake(trauma);
    },

    addShakeAt(position: Vec3Like, trauma: number, radius: number): void {
      if (!(radius > 0)) return;
      const dx = position.x - rig.eye.x;
      const dy = position.y - rig.eye.y;
      const dz = position.z - rig.eye.z;
      rig.addShake(trauma * clamp01(1 - Math.sqrt(dx * dx + dy * dy + dz * dz) / radius));
    },

    setAds(amount: number, zoom: number, moveMul: number): void {
      rig.setAds(amount, zoom);
      const a = Number.isFinite(amount) ? clamp01(amount) : 0;
      adsMoveMul = Number.isFinite(moveMul) ? lerp(1, clamp(moveMul, 0, 2), a) : 1;
    },

    setSpeedMultiplier(source: string, multiplier: number): void {
      const next = Number.isFinite(multiplier) ? clamp(multiplier, 0, 4) : 1;
      // Callers repeat their value every frame: only a change rebuilds the product.
      if ((speedMuls.get(source) ?? 1) === next) return;
      if (next === 1) speedMuls.delete(source);
      else speedMuls.set(source, next);
      externalMul = 1;
      for (const value of speedMuls.values()) externalMul *= value;
    },

    addOverclockCharge,
    activateOverclock,

    init(): void {
      syncBody();
      ctx.combat.register(target);
      // Subscribed before the director (init order): the combo multiplier read here is the one BEFORE this kill.
      subscriptions.push(
        ctx.events.on('enemy:killed', (e) => {
          if (!e.byPlayer || !vitals.alive) return;
          if (!overclock.state.active) {
            const base = ENEMIES[e.type]?.overclockCharge ?? 0;
            addOverclockCharge(base * (e.crit ? 1.5 : 1) * (1 + 0.1 * (ctx.director.combo.multiplier - 1)));
          }
          const life = ctx.mods.lifeOnKill;
          if (life > 0) {
            const gain = vitals.heal(life);
            if (gain > 0) {
              feedback.lifeStolen();
              emitHealed(gain, 'health');
              emitLowHealth(vitals.checkLow());
            }
          }
        }),
        // The boss gives no charge on death: damage dealt to it charges instead.
        ctx.events.on('hit:confirmed', (e) => {
          if (overclock.state.active || !(e.amount > 0)) return;
          const boss = ctx.enemies.boss;
          if (boss && boss.id === e.targetId) addOverclockCharge(e.amount * BOSS_CHARGE_PER_DAMAGE);
        }),
        // The fight is won: nothing can hurt the victor until the next reset().
        ctx.events.on('boss:defeated', () => {
          vitals.setUntouchable();
        }),
        // The FOV slider is live while paused.
        ctx.events.on('settings:changed', (e) => {
          if (e.key === 'fov' && (ctx.game.mode === 'playing' || ctx.game.mode === 'paused')) rig.compose();
        }),
      );
    },

    reset(): void {
      speedMuls.clear();
      externalMul = 1;
      adsMoveMul = 1;
      vitals.reset();
      overclock.reset();
      assist.reset();
      const start = ctx.world.playerStart;
      motor.reset(start.position);
      rig.reset(start.yaw);
      feedback.restore(false);
      target.alive = true;
      syncBody();
    },

    update(dt: number): void {
      const input = ctx.input;
      const alive = vitals.alive;

      // Look is consumed exactly once per update, dead or alive, so nothing piles up.
      input.consumeLook(look);
      if (alive) {
        const scale = rig.lookScale * assist.update(dt, rig.eye, rig.forward);
        rig.look(look.yaw * scale, look.pitch * scale);
      }

      motorInput.moveX = input.moveX;
      motorInput.moveY = input.moveY;
      motorInput.jumpPressed = input.justPressed('jump');
      motorInput.crouchHeld = input.isDown('crouch');
      motorInput.crouchPressed = input.justPressed('crouch');
      motorInput.sprintHeld = input.isDown('sprint');
      motorInput.sprintPressed = input.justPressed('sprint');
      motorInput.dashPressed = input.justPressed('dash');
      motorInput.aiming = input.isDown('fire') || input.isDown('ads');
      motor.update(dt, motorInput, rig.moveYaw, externalMul * adsMoveMul, alive);

      const moved = motor.events;
      if (moved.dashed) {
        vitals.protect(PLAYER.DASH_IFRAMES);
        const d = motor.dashDir;
        rig.dashKick(d.x * Math.cos(rig.moveYaw) - d.z * Math.sin(rig.moveYaw));
        feedback.dashed();
        dashedPayload.chargesLeft = motor.dash.charges;
        ctx.events.emit('player:dashed', dashedPayload);
      }
      if (moved.dashRecharged > 0) feedback.dashRecharged();
      if (moved.slideStarted) feedback.slideStarted();
      if (moved.slideEnded) feedback.slideEnded();
      if (moved.jumped) {
        rig.jump(moved.doubleJumped);
        feedback.jumped(moved.doubleJumped);
        jumpedPayload.double = moved.doubleJumped;
        ctx.events.emit('player:jumped', jumpedPayload);
      }
      if (moved.landed) {
        rig.land(moved.landSpeed);
        if (moved.landHard) rig.addShake(MOVE.HARD_LANDING_TRAUMA);
        feedback.landed(moved.landSpeed, moved.landHard);
        landedPayload.impactSpeed = moved.landSpeed;
        ctx.events.emit('player:landed', landedPayload);
      }

      vitals.update(dt);
      const vital = vitals.events;
      if (vital.regenStarted) feedback.shieldRegenStarted();
      if (vital.recharged) {
        feedback.shieldRecharged();
        ctx.events.emit('player:shieldRecharged', NONE);
      }
      emitLowHealth(vital.lowChanged);

      if (alive && input.justPressed('overclock') && !activateOverclock() && !overclock.state.active) {
        feedback.overclockDenied();
      }
      if (overclock.update(dt)) {
        feedback.overclockEnded();
        ctx.events.emit('overclock:end', NONE);
      }

      feedback.update(dt);
      rig.update(dt, vitals.alive, feedback.overclockLevel, ctx.mods.moveSpeedMul);
      feedback.footsteps(rig.footfalls);
      syncBody();
    },

    // Recoil, shake and teleports that happened later in the substep reach the rendered camera in the same frame.
    lateUpdate(): void {
      syncBody();
      rig.compose();
    },

    // The update stops outside 'playing': every level, loop and time scale the player owns ends here.
    onModeChange(mode: GameMode): void {
      if (mode === 'playing') {
        rig.compose();
        return;
      }
      if (mode === 'paused') return;
      if (overclock.end()) ctx.events.emit('overclock:end', NONE);
      feedback.restore(true);
    },

    dispose(): void {
      for (const off of subscriptions) off();
      subscriptions.length = 0;
      ctx.combat.unregister(targetId);
      overclock.reset();
      feedback.restore(true);
    },
  };
  return player;
}
