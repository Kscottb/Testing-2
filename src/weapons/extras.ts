/**
 * The suit extras that are not magazine weapons: the frag grenade and the melee strike. Both are short
 * hand actions with one decisive moment (the release, the contact) a fraction of a second after the
 * press; the arsenal keeps the gun out of the way while they run.
 */
import * as THREE from 'three';
import { COL } from '../core/constants';
import { clearDamageInfo, clearFxOptions, makeDamageInfo, makeFxOptions, makeRayHit, makeShotHit, makeSoundOptions } from '../core/make';
import { safeNormalize } from '../core/math';
import type { DamageInfo, GameContext, HitTarget, ProjectileOptions, TraceOptions } from '../core/types';
import { GRENADE, MELEE } from '../data/weapons';
import { basisFor, deflect, sphereInCone } from './aim';
import type { ViewAnchors } from './feed';
import { GRENADE_THROW, MELEE_STRIKE, PROJECTILE_SPAWN_AHEAD, SURFACE_IMPACT } from './tuning';

export class SuitExtras {
  grenades = 0;
  /** Seconds until the next melee / grenade is possible. */
  meleeCooldown = 0;
  grenadeCooldown = 0;
  /** Seconds since the strike / throw started; -1 while none runs. */
  meleeTime = -1;
  grenadeTime = -1;
  meleeConnected = false;
  grenadeReleased = false;
  /** Seconds for which the gun may not fire or reload (the hands are busy). */
  handsBusy = 0;

  private meleeResolved = false;
  private readonly eye = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly flat = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly toward = new THREE.Vector3();
  private readonly targets: HitTarget[] = [];
  private readonly picked: HitTarget[] = [];
  private readonly info: DamageInfo = makeDamageInfo();
  private readonly hit = makeShotHit();
  private readonly rayHit = makeRayHit();
  private readonly fxOpts = makeFxOptions();
  private readonly soundOpts = makeSoundOptions();
  private readonly traceOpts: TraceOptions = { faction: 'player', ignoreId: 0, worldMask: COL.PROJECTILE, radius: 0 };
  private readonly grenade: ProjectileOptions = {
    kind: 'grenade',
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    faction: 'player',
    ownerId: 0,
    damage: 0,
    weapon: 'grenade',
    splashRadius: 0,
    splashDamage: 0,
    selfDamageMul: GRENADE.selfDamageMul,
    gravity: GRENADE.gravity,
    bounce: GRENADE.bounce,
    fuse: GRENADE.fuseSeconds,
    visualOrigin: new THREE.Vector3(),
  };

  constructor(
    private readonly ctx: GameContext,
    private readonly anchors: ViewAnchors,
  ) {}

  get grenadeCap(): number {
    const bonus = this.ctx.mods.grenadeCapBonus;
    return Math.max(0, GRENADE.cap + (Number.isFinite(bonus) ? Math.floor(bonus) : 0));
  }

  /** A strike or a throw is under way. */
  get acting(): boolean {
    return this.meleeTime >= 0 || this.grenadeTime >= 0;
  }

  reset(): void {
    this.grenades = Math.min(GRENADE.startCount, this.grenadeCap);
    this.stop();
    this.meleeCooldown = 0;
    this.grenadeCooldown = 0;
  }

  /** Abandon whatever the hands are doing (death, leaving the run). An unreleased grenade stays on the belt. */
  stop(): void {
    this.meleeTime = -1;
    this.grenadeTime = -1;
    this.meleeConnected = false;
    this.meleeResolved = false;
    this.grenadeReleased = false;
    this.handsBusy = 0;
    this.targets.length = 0;
    this.picked.length = 0;
  }

  addGrenades(count: number): number {
    if (!(count > 0)) return 0;
    const gain = Math.max(0, Math.min(Math.floor(count), this.grenadeCap - this.grenades));
    this.grenades += gain;
    return gain;
  }

  private play(id: 'meleeSwing' | 'meleeHit' | 'meleeHitWorld' | 'grenadePin' | 'grenadeThrow', volume = 1): void {
    const o = this.soundOpts;
    o.volume = volume;
    o.pitch = 1;
    o.delay = 0;
    o.priority = 3;
    this.ctx.audio.play(id, o);
  }

  /** Start a strike; false while one cannot start. */
  tryMelee(): boolean {
    if (this.meleeCooldown > 0 || this.acting) return false;
    const { ctx } = this;
    this.meleeCooldown = MELEE.cooldownSeconds;
    this.meleeTime = 0;
    this.meleeConnected = false;
    this.meleeResolved = false;
    this.handsBusy = Math.max(this.handsBusy, MELEE_STRIKE.LOCK);
    ctx.player.getAimRay(this.eye, this.aim);
    this.play('meleeSwing');
    clearFxOptions(this.fxOpts);
    this.fxOpts.dir.copy(this.aim);
    this.fxOpts.normal.copy(this.aim);
    this.fxOpts.clock = 'player';
    ctx.fx.spawn('meleeSwing', ctx.render.viewToWorld(this.anchors.strike, this.point), this.fxOpts);
    // The lunge closes the gap to something worth hitting; into thin air it is only a step.
    const reach = MELEE.range * MELEE_STRIKE.LUNGE_REACH;
    let worthIt = false;
    const count = ctx.combat.queryRadius(this.eye, reach, 'enemy', this.targets);
    for (let i = 0; i < count && !worthIt; i++) {
      const t = this.targets[i] as HitTarget;
      if (!t.alive || !t.enemy) continue;
      const c = t.center;
      worthIt = sphereInCone(c.x - this.eye.x, c.y - this.eye.y, c.z - this.eye.z, t.boundRadius, this.aim, MELEE.coneAngle, reach);
    }
    this.targets.length = 0;
    this.flat.set(this.aim.x, 0, this.aim.z);
    if (safeNormalize(this.flat, 0, 0, 0) > 0) {
      this.flat.multiplyScalar(MELEE.lunge * (worthIt ? 1 : MELEE_STRIKE.AIR_LUNGE));
      ctx.player.addImpulse(this.flat);
    }
    return true;
  }

  /** Start a throw; false while one cannot start (cooldown, none left, hands busy). */
  tryGrenade(): boolean {
    if (this.grenadeCooldown > 0 || this.acting) return false;
    if (this.grenades <= 0 && !this.ctx.debug.infiniteAmmo) return false;
    this.grenadeCooldown = GRENADE.cooldownSeconds;
    this.grenadeTime = 0;
    this.grenadeReleased = false;
    this.handsBusy = Math.max(this.handsBusy, GRENADE_THROW.FIRE_LOCK);
    this.play('grenadePin', 0.8);
    return true;
  }

  /** Advance on the player's clock. Safe for dt = 0. */
  update(dt: number): void {
    if (this.meleeCooldown > 0) this.meleeCooldown = Math.max(0, this.meleeCooldown - dt);
    if (this.grenadeCooldown > 0) this.grenadeCooldown = Math.max(0, this.grenadeCooldown - dt);
    if (this.handsBusy > 0) this.handsBusy = Math.max(0, this.handsBusy - dt);
    if (this.meleeTime >= 0) {
      this.meleeTime += dt;
      if (!this.meleeResolved && this.meleeTime >= MELEE_STRIKE.CONTACT) this.contact();
      if (this.meleeTime >= MELEE_STRIKE.SECONDS) this.meleeTime = -1;
    }
    if (this.grenadeTime >= 0) {
      this.grenadeTime += dt;
      if (!this.grenadeReleased && this.grenadeTime >= GRENADE_THROW.RELEASE) this.release();
      if (this.grenadeTime >= GRENADE_THROW.SECONDS) this.grenadeTime = -1;
    }
  }

  private release(): void {
    const { ctx } = this;
    this.grenadeReleased = true;
    if (this.grenades <= 0 && !ctx.debug.infiniteAmmo) return;
    if (!ctx.debug.infiniteAmmo) this.grenades--;
    ctx.player.getAimRay(this.eye, this.aim);
    basisFor(this.aim, this.right, this.up);
    // Thrown a little above the line of sight so it arcs onto what the crosshair is on at mid range.
    deflect(this.aim, this.right, this.up, GRENADE_THROW.LOFT, Math.PI / 2, this.toward);
    const g = this.grenade;
    const velocity = ctx.player.velocity;
    (g.position as THREE.Vector3).copy(this.eye).addScaledVector(this.aim, PROJECTILE_SPAWN_AHEAD);
    (g.velocity as THREE.Vector3)
      .copy(this.toward)
      .multiplyScalar(GRENADE.throwSpeed)
      .add(this.flat.set(velocity.x, 0, velocity.z).multiplyScalar(GRENADE_THROW.INHERIT));
    ctx.render.viewToWorld(this.anchors.hand, g.visualOrigin as THREE.Vector3);
    g.ownerId = ctx.player.targetId;
    const power = ctx.mods.grenadePowerMul;
    // No direct-hit damage: whatever it strikes takes the full blast instead (combat's rule for damage 0).
    g.splashRadius = GRENADE.radius * power;
    g.splashDamage = GRENADE.damage * power * ctx.mods.damageMul;
    ctx.combat.spawnProjectile(g);
    this.play('grenadeThrow');
    ctx.events.emit('weapon:grenade', { left: this.grenades });
  }

  private contact(): void {
    const { ctx, eye, aim, info } = this;
    this.meleeResolved = true;
    ctx.player.getAimRay(eye, aim);
    this.traceOpts.ignoreId = ctx.player.targetId;
    const count = ctx.combat.queryRadius(eye, MELEE.range, 'enemy', this.targets);
    // Nearest first, at most MAX_TARGETS.
    this.picked.length = 0;
    for (let n = 0; n < MELEE_STRIKE.MAX_TARGETS; n++) {
      let best: HitTarget | null = null;
      let bestDistSq = Infinity;
      for (let i = 0; i < count; i++) {
        const t = this.targets[i] as HitTarget;
        if (!t.alive || this.picked.indexOf(t) >= 0) continue;
        const c = t.center;
        const dx = c.x - eye.x;
        const dy = c.y - eye.y;
        const dz = c.z - eye.z;
        if (!sphereInCone(dx, dy, dz, t.boundRadius, aim, MELEE.coneAngle, MELEE.range)) continue;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bestDistSq) {
          bestDistSq = d;
          best = t;
        }
      }
      if (!best) break;
      this.picked.push(best);
    }
    let connected = false;
    for (let i = 0; i < this.picked.length; i++) {
      const t = this.picked[i] as HitTarget;
      this.toward.subVectors(t.center, eye);
      const dist = safeNormalize(this.toward, aim.x, aim.y, aim.z);
      ctx.combat.traceShot(eye, this.toward, dist + t.boundRadius, this.traceOpts, this.hit);
      // A wall between the fist and the target: no hit.
      if (this.hit.kind === 'world') continue;
      const direct = this.hit.kind === 'target' && this.hit.target === t;
      clearDamageInfo(info);
      info.amount = MELEE.damage * ctx.mods.damageMul;
      info.type = 'melee';
      info.faction = 'player';
      info.sourceId = ctx.player.targetId;
      info.weapon = 'melee';
      info.part = direct ? this.hit.part : 'body';
      info.sphereIndex = direct ? this.hit.sphereIndex : -1;
      info.critScale = ctx.mods.critDamageMul;
      info.knockback = MELEE.knockback;
      if (direct) info.point.copy(this.hit.point);
      else info.point.copy(t.center).addScaledVector(this.toward, -t.boundRadius * 0.6);
      info.dir.copy(this.toward);
      this.point.copy(info.point);
      const result = ctx.combat.applyDamage(t, info);
      if (!(result.dealt > 0) && !result.absorbed) continue;
      connected = true;
      clearFxOptions(this.fxOpts);
      this.fxOpts.normal.copy(this.toward).negate();
      this.fxOpts.dir.copy(this.toward);
      ctx.fx.spawn('meleeHit', this.point, this.fxOpts);
    }
    this.targets.length = 0;
    this.picked.length = 0;
    this.meleeConnected = connected;
    if (connected) {
      this.play('meleeHit');
      ctx.time.hitstop(MELEE_STRIKE.HITSTOP);
      ctx.player.addShake(MELEE_STRIKE.SHAKE_HIT);
      ctx.input.rumble(0.6, 0.1);
    } else if (ctx.collision.raycast(eye, aim, MELEE.range, COL.PROJECTILE, this.rayHit)) {
      // Punching the station: sparks, a dent and a duller thud.
      const h = this.rayHit;
      const impact = SURFACE_IMPACT[h.surface];
      clearFxOptions(this.fxOpts);
      this.fxOpts.normal.copy(h.normal);
      this.fxOpts.dir.copy(h.normal);
      this.fxOpts.scale = 0.7;
      ctx.fx.spawn('meleeHit', h.point, this.fxOpts);
      ctx.fx.spawn(impact.fx, h.point, this.fxOpts);
      ctx.fx.decal('crack', h.point, h.normal, 0.45, h.boxId);
      this.play('meleeHitWorld');
      const o = this.soundOpts;
      o.volume = 0.8;
      o.pitch = 0.9;
      o.delay = 0;
      o.priority = 1;
      ctx.audio.playAt(impact.sound, h.point, o);
      ctx.player.addShake(MELEE_STRIKE.SHAKE_WORLD);
      ctx.input.rumble(0.35, 0.08);
    }
    ctx.events.emit('weapon:melee', { hit: connected });
  }
}
