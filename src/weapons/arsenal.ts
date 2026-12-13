/**
 * The arsenal: everything the four guns DO. Reads the player's input, runs the switch / aim / reload /
 * trigger state machines, releases shots through the ballistics and plays the weapons' half of every
 * moment (sound, world-space muzzle effects, recoil, shake, events). It never touches a mesh: what the
 * viewmodel needs is published in the ViewFeed after every update.
 */
import * as THREE from 'three';
import { FX_STREAM_INTERVAL, WEAPON_IDS } from '../core/constants';
import { clearFxOptions, makeFxOptions, makeSoundOptions } from '../core/make';
import { clamp01 } from '../core/math';
import { PALETTE } from '../core/palette';
import type { DamageInfo, DamageSource, GameContext, InputAction, LoopHandle, LoopOptions, WeaponDef, WeaponId, WeaponsSoundId } from '../core/types';
import { WEAPONS } from '../data/weapons';
import { ShotLedger } from './accounting';
import { basisFor } from './aim';
import { createBallistics } from './ballistics';
import type { Ballistics } from './ballistics';
import { SuitExtras } from './extras';
import { makeViewFeed } from './feed';
import type { ViewAnchors, ViewFeed } from './feed';
import { createWeaponProcs } from './procs';
import type { WeaponProcs } from './procs';
import { RecoilPattern } from './recoil';
import type { RecoilKick } from './recoil';
import { WeaponSlot } from './slots';
import type { ReloadCue } from './slots';
import { SpreadModel } from './spread';
import type { Stance } from './spread';
import { Trigger } from './trigger';
import type { TriggerFrame, TriggerHost } from './trigger';
import {
  ADS_VIGNETTE,
  CASING_ADS_SHIFT,
  INPUT_BUFFER_SECONDS,
  LOOP_RETRY_SECONDS,
  LOW_AMMO,
  RECOIL,
  RELOAD,
  RELOAD_SOUNDS,
  SHOT_FEEL,
  SWITCH,
} from './tuning';

const SLOT_ACTIONS: readonly InputAction[] = ['weapon1', 'weapon2', 'weapon3', 'weapon4'];
/** Phases of a weapon swap. */
const Swap = { Idle: 0, Lowering: 1, Raising: 2 } as const;
type SwapPhase = (typeof Swap)[keyof typeof Swap];

function isProjectileGun(weapon: DamageSource | null): weapon is WeaponId {
  return weapon !== null && weapon in WEAPONS && WEAPONS[weapon as WeaponId].delivery === 'projectile';
}

export class Arsenal {
  readonly slots: Readonly<Record<WeaponId, WeaponSlot>>;
  current: WeaponSlot;
  readonly feed: ViewFeed = makeViewFeed();
  readonly ledger = new ShotLedger();
  readonly extras: SuitExtras;
  /** 0 hip .. 1 aimed, eased. */
  ads = 0;

  private readonly trigger = new Trigger();
  private readonly spreadModel = new SpreadModel();
  private readonly recoil = new RecoilPattern();
  private readonly procs: WeaponProcs;
  private readonly ballistics: Ballistics;
  private readonly bySlot: (WeaponId | null)[] = [null, null, null, null];

  private swap: SwapPhase = Swap.Idle;
  private shown: WeaponId = 'vector';
  private lowered = 0;
  private ready = true;
  private wanted: WeaponId | null = null;
  private switchBuffer = 0;
  private fireBuffer = 0;
  private reloadBuffer = 0;
  private meleeBuffer = 0;
  private grenadeBuffer = 0;
  private dryLatched = false;
  private adsLinear = 0;
  private adsWanted = false;
  /** The weapon whose zoom the current aim uses (kept while the aim blends out after a switch). */
  private adsDef: Readonly<WeaponDef>;
  private sinceShot = 99;
  private cycleTimer = 0;
  private cycleWeapon: WeaponId = 'vector';
  private shellsThisReload = 0;
  private streamTimer = 0;
  private loop: LoopHandle | null = null;
  private loopRetry = 0;
  private clock = 0;
  /** The player died and the stand-down already ran. */
  private down = false;

  private readonly stance: Stance = { ads: 0, speed: 0, airborne: false, crouched: false };
  private readonly kick: RecoilKick = { pitch: 0, yaw: 0 };
  private readonly frame: TriggerFrame = { mode: 'auto', interval: 1, chargeSeconds: 1, held: false, pressed: false, blocked: false };
  private readonly fxOpts = makeFxOptions();
  private readonly soundOpts = makeSoundOptions();
  private readonly loopOpts: LoopOptions = { volume: 0.5, pitch: 0.8, fadeIn: 0.04, priority: 3 };
  private readonly point = new THREE.Vector3();
  private readonly viewPoint = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly host: TriggerHost;
  private readonly onReloadCue: (cue: ReloadCue) => void;

  constructor(
    private readonly ctx: GameContext,
    private readonly anchors: ViewAnchors,
  ) {
    const slots = {} as Record<WeaponId, WeaponSlot>;
    for (const id of WEAPON_IDS) {
      const slot = new WeaponSlot(WEAPONS[id], ctx.mods);
      slots[id] = slot;
      const index = Math.round(slot.def.slot) - 1;
      if (index >= 0 && index < this.bySlot.length) this.bySlot[index] = id;
    }
    this.slots = slots;
    this.current = slots.vector;
    this.adsDef = slots.vector.def;
    this.extras = new SuitExtras(ctx, anchors);
    this.procs = createWeaponProcs(ctx);
    this.ballistics = createBallistics(ctx, anchors, this.ledger, this.procs);
    this.host = {
      hasRound: () => this.current.mag > 0 || this.freeAmmo(),
      shoot: () => this.shoot(),
      dry: () => this.dry(),
      chargeStart: () => {
        this.streamTimer = 0;
      },
      chargeCancel: () => this.chargeCancelled(),
    };
    this.onReloadCue = (cue) => this.reloadCue(cue);
  }

  get switching(): boolean {
    return this.swap !== Swap.Idle;
  }

  get spread(): number {
    return this.spreadModel.halfAngle(this.current.def);
  }

  private freeAmmo(): boolean {
    return this.ctx.debug.infiniteAmmo || this.ctx.player.overclock.active;
  }

  private play(id: WeaponsSoundId, volume = 1, pitch = 1): void {
    const o = this.soundOpts;
    o.volume = volume;
    o.pitch = pitch;
    o.delay = 0;
    o.priority = 3;
    this.ctx.audio.play(id, o);
  }

  // --- lifecycle -------------------------------------------------------------------------------------

  /** Pristine pre-run state: only the rifle, full magazines, start reserves, counters zero. Silent. */
  reset(): void {
    for (const id of WEAPON_IDS) this.slots[id].clear();
    this.slots.vector.grant();
    this.current = this.slots.vector;
    this.adsDef = this.current.def;
    this.shown = 'vector';
    this.swap = Swap.Idle;
    this.lowered = 0;
    this.ready = true;
    this.wanted = null;
    this.switchBuffer = this.fireBuffer = this.reloadBuffer = this.meleeBuffer = this.grenadeBuffer = 0;
    this.dryLatched = false;
    this.ads = this.adsLinear = 0;
    this.adsWanted = false;
    this.sinceShot = 99;
    this.cycleTimer = 0;
    this.shellsThisReload = 0;
    this.streamTimer = 0;
    this.loopRetry = 0;
    this.clock = 0;
    this.down = false;
    this.trigger.reset();
    this.spreadModel.reset();
    this.recoil.reset();
    this.ledger.reset();
    this.extras.reset();
    this.procs.clear();
    this.stopLoop();
    this.ctx.render.post.adsVignette = 0;
    const feed = this.feed;
    feed.shots = feed.cycles = feed.dryFires = 0;
    this.publish();
  }

  /** The weapons stop updating (left the run, or the player died): hand every level back. */
  standDown(): void {
    this.ads = this.adsLinear = 0;
    this.adsWanted = false;
    this.trigger.dropCharge();
    this.current.charge = 0;
    this.stopLoop();
    this.extras.stop();
    this.fireBuffer = this.reloadBuffer = this.meleeBuffer = this.grenadeBuffer = this.switchBuffer = 0;
    this.ctx.player.setAds(0, 1, 1);
    this.ctx.player.setSpeedMultiplier('weapon', 1);
    this.ctx.render.post.adsVignette = 0;
    this.publish();
  }

  /** A run begins: the weapon comes up from below the view. */
  raise(): void {
    this.shown = this.current.id;
    this.lowered = 1;
    this.swap = Swap.Raising;
    this.ready = false;
    this.play(SHOT_FEEL[this.shown].equip, 0.8);
    this.publish();
  }

  // --- public operations -----------------------------------------------------------------------------

  unlock(id: WeaponId, equip: boolean): void {
    const slot = this.slots[id];
    if (!slot) return;
    if (!slot.unlocked) {
      slot.grant();
      this.ctx.events.emit('weapon:unlocked', { weapon: id });
    }
    if (equip) this.switchTo(id);
  }

  switchTo(id: WeaponId): boolean {
    const slot = this.slots[id];
    if (!slot || !slot.unlocked || slot === this.current) return false;
    const prev = this.current;
    this.cancelReload();
    if (this.trigger.dropCharge()) this.chargeCancelled();
    prev.charge = 0;
    this.current = slot;
    this.trigger.reset();
    this.spreadModel.reset();
    this.recoil.reset();
    this.cycleTimer = 0;
    this.dryLatched = false;
    this.fireBuffer = 0;
    this.reloadBuffer = 0;
    this.ready = false;
    if (this.shown === id) {
      // Changed his mind while the old weapon was still going down: bring it back up.
      this.swap = Swap.Raising;
    } else if (this.swap !== Swap.Lowering) {
      this.swap = Swap.Lowering;
      this.play('weaponHolster', 0.7);
    }
    this.ctx.events.emit('weapon:switched', { weapon: id, prev: prev.id });
    return true;
  }

  addAmmo(id: WeaponId | 'all', amount: number, asFraction: boolean): number {
    if (!(amount > 0)) return 0;
    let added = 0;
    for (const wid of WEAPON_IDS) {
      if (id !== 'all' && id !== wid) continue;
      const slot = this.slots[wid];
      added += slot.addReserve(asFraction ? amount * slot.reserveMax : amount);
    }
    return added;
  }

  refill(): void {
    for (const id of WEAPON_IDS) {
      const slot = this.slots[id];
      if (!slot.unlocked) continue;
      const wasReloading = slot.reloading;
      slot.reserve = slot.reserveMax;
      slot.fillMagazine();
      if (wasReloading && slot === this.current) this.shellsThisReload = 0;
    }
    this.extras.grenades = this.extras.grenadeCap;
  }

  // --- events ----------------------------------------------------------------------------------------

  /** Combat confirmed a hit of the player: projectile pulls are settled here. */
  hitConfirmed(weapon: DamageSource | null): void {
    if (isProjectileGun(weapon)) this.ledger.confirm(weapon, this.clock);
  }

  /** An enemy took damage (or died of it): a direct rocket hit that got through may arc. */
  enemyStruck(enemyId: number, at: THREE.Vector3, info: Readonly<DamageInfo>, dealt: number): void {
    if (!(dealt > 0) || info.faction !== 'player' || info.splash || !isProjectileGun(info.weapon)) return;
    this.procs.queueChain(enemyId, at, info.amount);
  }

  /** The player killed an enemy with a weak-point hit. */
  critKill(at: THREE.Vector3, enemyId: number, weapon: DamageSource | null): void {
    if (weapon === 'explosiveCrit') return;
    this.procs.explosiveCrit(at, enemyId);
  }

  // --- update ----------------------------------------------------------------------------------------

  update(dt: number): void {
    const { ctx } = this;
    const { input, player } = ctx;
    if (!player.alive) {
      if (!this.down) {
        this.down = true;
        this.cancelReload();
        this.standDown();
        this.swap = Swap.Idle;
        this.shown = this.current.id;
        this.ready = false;
      }
      // The weapon sinks out of a dead man's view.
      if (this.lowered < 1) {
        this.lowered = Math.min(1, this.lowered + dt / SWITCH.DEATH_LOWER_SECONDS);
        this.publish();
      }
      return;
    }
    if (this.down) {
      // Back on his feet without a new run: the weapon comes up again.
      this.down = false;
      this.swap = Swap.Raising;
    }
    this.clock += dt;
    this.ledger.update(this.clock);
    this.procs.flush();

    // 1. presses are remembered for a moment so none is lost to a busy gun
    this.fireBuffer = input.justPressed('fire') ? INPUT_BUFFER_SECONDS : Math.max(0, this.fireBuffer - dt);
    this.reloadBuffer = input.justPressed('reload') ? INPUT_BUFFER_SECONDS : Math.max(0, this.reloadBuffer - dt);
    this.meleeBuffer = input.justPressed('melee') ? INPUT_BUFFER_SECONDS : Math.max(0, this.meleeBuffer - dt);
    this.grenadeBuffer = input.justPressed('grenade') ? INPUT_BUFFER_SECONDS : Math.max(0, this.grenadeBuffer - dt);
    this.switchBuffer = Math.max(0, this.switchBuffer - dt);
    for (let i = 0; i < SLOT_ACTIONS.length; i++) {
      const id = this.bySlot[i];
      if (id && input.justPressed(SLOT_ACTIONS[i] as InputAction)) this.want(id);
    }
    if (input.justPressed('weaponNext')) this.cycle(1);
    if (input.justPressed('weaponPrev')) this.cycle(-1);
    const held = input.isDown('fire');
    if (!held) this.dryLatched = false;

    // 2. the suit extras
    const extras = this.extras;
    if (this.meleeBuffer > 0 && extras.tryMelee()) {
      this.meleeBuffer = 0;
      this.cancelReload();
      if (this.trigger.dropCharge()) this.chargeCancelled();
    }
    if (this.grenadeBuffer > 0 && extras.tryGrenade()) {
      this.grenadeBuffer = 0;
      if (this.trigger.dropCharge()) this.chargeCancelled();
    }
    extras.update(dt);

    // 3. weapon swap
    if (this.switchBuffer > 0 && this.wanted && !extras.acting) {
      this.switchBuffer = 0;
      this.switchTo(this.wanted);
    }
    this.advanceSwap(dt);
    const slot = this.current;
    const def = slot.def;
    const busy = extras.handsBusy > 0;

    // 4. reload
    if (slot.reloading) {
      if (def.reloadPerRound && this.fireBuffer > 0 && slot.mag > 0) {
        // Shell-by-shell reloads give way to the trigger: what is in the tube is ready to go.
        this.cancelReload();
        this.play(RELOAD_SOUNDS[slot.id].last);
        this.trigger.delay(RELOAD.INTERRUPT_SECONDS);
        this.fireBuffer = RELOAD.INTERRUPT_SECONDS + INPUT_BUFFER_SECONDS;
      } else if (extras.grenadeTime < 0) {
        slot.stepReload(dt, this.onReloadCue);
      }
    } else if (this.ready && !busy && !this.trigger.charging) {
      const feel = SHOT_FEEL[slot.id];
      const empty = slot.mag <= 0 && this.sinceShot >= Math.max(RELOAD.AUTO_DELAY, feel.cycleAt + 0.18);
      const auto = empty && !(held && this.freeAmmo());
      if ((this.reloadBuffer > 0 || auto) && slot.canReload) {
        this.reloadBuffer = 0;
        this.shellsThisReload = 0;
        const seconds = slot.estimateSeconds();
        if (slot.startReload()) ctx.events.emit('weapon:reloadStart', { weapon: slot.id, seconds });
      }
    }

    // 5. aim down sights
    const wantAds = input.isDown('ads') && this.ready && !slot.reloading && !extras.acting;
    if (wantAds !== this.adsWanted) {
      this.adsWanted = wantAds;
      if (wantAds) this.play(def.scope ? 'lanceScopeIn' : 'adsIn', 0.6);
      else if (this.adsLinear > 0.3) this.play(this.adsDef.scope ? 'lanceScopeOut' : 'adsOut', 0.5);
    }
    if (this.adsLinear <= 0) this.adsDef = def;
    const adsRate = dt / Math.max(0.02, this.adsDef.adsSeconds);
    this.adsLinear = clamp01(this.adsLinear + (wantAds && this.adsDef === def ? adsRate : -adsRate));
    this.ads = this.adsLinear * this.adsLinear * (3 - 2 * this.adsLinear);

    // 6. spread and recoil follow the stance, then the trigger releases what the time holds
    const stance = this.stance;
    stance.ads = this.ads;
    stance.speed = player.speed;
    stance.airborne = !player.grounded;
    stance.crouched = player.crouching || player.sliding;
    this.spreadModel.update(dt, def, stance);
    this.recoil.update(dt, RECOIL[slot.id]);
    this.sinceShot += dt;

    const rate = Number.isFinite(ctx.mods.fireRateMul) && ctx.mods.fireRateMul > 0.05 ? ctx.mods.fireRateMul : 1;
    const frame = this.frame;
    frame.mode = def.trigger;
    frame.interval = 60 / (Math.max(1, def.rpm) * rate);
    frame.chargeSeconds = def.chargeSeconds / rate;
    frame.held = held;
    frame.pressed = this.fireBuffer > 0;
    frame.blocked = !this.ready || slot.reloading || busy;
    this.trigger.step(dt, frame, this.host);
    slot.charge = this.trigger.charging ? this.trigger.charge : 0;

    // 7. things that trail a shot or accompany a charge
    if (this.cycleTimer > 0) {
      this.cycleTimer -= dt;
      if (this.cycleTimer <= 0) this.cycleAction();
    }
    this.chargePresence(dt);

    // 8. levels (the weapons are their only writer)
    const aim = this.adsDef;
    player.setAds(this.ads, aim.adsZoom, aim.adsMoveMul);
    player.setSpeedMultiplier('weapon', def.moveMul);
    ctx.render.post.adsVignette = this.ads * (aim.scope ? ADS_VIGNETTE.SCOPE : ADS_VIGNETTE.SIGHTS);
    this.publish();
  }

  private want(id: WeaponId): void {
    if (!this.slots[id].unlocked) return;
    this.wanted = id;
    this.switchBuffer = INPUT_BUFFER_SECONDS;
  }

  private cycle(step: number): void {
    // Relative to where a pending request already points, so two quick wheel notches skip two weapons.
    const from = this.switchBuffer > 0 && this.wanted ? this.wanted : this.current.id;
    const n = WEAPON_IDS.length;
    const at = WEAPON_IDS.indexOf(from);
    for (let i = 1; i < n; i++) {
      const id = WEAPON_IDS[(((at + step * i) % n) + n) % n] as WeaponId;
      if (this.slots[id].unlocked) {
        this.want(id);
        return;
      }
    }
  }

  private advanceSwap(dt: number): void {
    if (this.swap === Swap.Lowering) {
      this.lowered += dt / SWITCH.LOWER_SECONDS;
      if (this.lowered >= 1) {
        this.lowered = 1;
        this.shown = this.current.id;
        this.swap = Swap.Raising;
        this.play('weaponSwitch', 0.7);
        this.play(SHOT_FEEL[this.shown].equip, 0.9);
      }
    } else if (this.swap === Swap.Raising) {
      this.lowered -= dt / Math.max(0.02, this.current.def.equipSeconds);
      if (this.lowered <= 0) {
        this.lowered = 0;
        this.swap = Swap.Idle;
      }
    }
    this.ready = this.swap !== Swap.Lowering && this.shown === this.current.id && this.lowered <= 1 - SWITCH.READY_AT;
  }

  /** Stop the reload of the weapon in the hands; shells that already went in are announced. */
  private cancelReload(): void {
    const slot = this.current;
    if (!slot.stopReload()) return;
    if (this.shellsThisReload > 0) {
      this.shellsThisReload = 0;
      this.ctx.events.emit('weapon:reloaded', { weapon: slot.id, mag: slot.mag, reserve: slot.reserve });
    }
  }

  private reloadCue(cue: ReloadCue): void {
    const slot = this.current;
    const sounds = RELOAD_SOUNDS[slot.id];
    if (cue === 'first') this.play(sounds.first);
    else if (cue === 'middle') this.play(sounds.middle);
    else if (cue === 'last') this.play(sounds.last);
    else if (cue === 'loaded') {
      if (slot.def.reloadPerRound) this.shellsThisReload++;
      else this.ctx.events.emit('weapon:reloaded', { weapon: slot.id, mag: slot.mag, reserve: slot.reserve });
    } else if (this.shellsThisReload > 0) {
      this.shellsThisReload = 0;
      this.ctx.events.emit('weapon:reloaded', { weapon: slot.id, mag: slot.mag, reserve: slot.reserve });
    }
  }

  // --- the shot --------------------------------------------------------------------------------------

  private shoot(): void {
    const { ctx } = this;
    const slot = this.current;
    const def = slot.def;
    const feel = SHOT_FEEL[slot.id];
    const free = this.freeAmmo();
    if (!free && slot.mag > 0) slot.mag--;
    if (def.trigger === 'semi') this.fireBuffer = 0;

    this.ballistics.fire(def, this.spreadModel.halfAngle(def), this.clock);
    const { muzzle, aimDir } = this.ballistics;
    this.spreadModel.kick(def);
    this.recoil.next(def, RECOIL[slot.id], this.ads, ctx.rng, this.kick);
    ctx.player.addRecoil(this.kick.pitch, this.kick.yaw);
    ctx.player.addShake(def.shake);
    ctx.input.rumble(def.shake * 1.5, 0.06);

    // The last rounds of a magazine announce themselves.
    const threshold = Math.min(LOW_AMMO.MAX_ROUNDS, Math.max(LOW_AMMO.MIN_ROUNDS, Math.ceil(slot.magSize * LOW_AMMO.SHARE)));
    const low = !free && slot.mag < threshold ? 1 - slot.mag / threshold : 0;
    this.play(feel.fire, 1, 1 + LOW_AMMO.FIRE_PITCH_RISE * low);
    if (low > 0) this.play('lowAmmoClick', 0.3 + 0.4 * low, 1 + LOW_AMMO.PITCH_RISE * low);

    ctx.render.muzzleFlash(PALETTE.player, feel.viewLight);
    if (feel.worldLight > 0) {
      ctx.fx.lightFlash(muzzle, PALETTE.player, feel.worldLight, feel.worldLightRadius, feel.worldLightSeconds);
    }
    const fx = this.fxOpts;
    clearFxOptions(fx);
    fx.dir.copy(aimDir);
    fx.normal.copy(aimDir);
    fx.scale = feel.muzzleFxScale;
    fx.velocity.copy(ctx.player.velocity);
    fx.clock = 'player';
    ctx.fx.spawn(feel.muzzleFx, muzzle, fx);
    if (slot.id === 'hornet') {
      fx.dir.copy(aimDir).negate();
      fx.normal.copy(fx.dir);
      fx.scale = 1;
      ctx.fx.spawn('hornetBackblast', ctx.render.viewToWorld(this.anchors.rear, this.point), fx);
    }
    if (feel.casingFx && feel.casingAt === 'shot') this.eject(slot.id);
    if (feel.cycleAt > 0) {
      this.cycleTimer = feel.cycleAt;
      this.cycleWeapon = slot.id;
    }
    this.sinceShot = 0;
    this.feed.shots++;
    ctx.events.emit('weapon:fired', { weapon: slot.id, mag: slot.mag, reserve: slot.reserve });
  }

  /** A spent case leaves the ejection port (a world-space effect on the player's clock). */
  private eject(id: WeaponId): void {
    const feel = SHOT_FEEL[id];
    if (!feel.casingFx) return;
    const { ctx } = this;
    basisFor(this.ballistics.aimDir, this.right, this.up);
    const fx = this.fxOpts;
    clearFxOptions(fx);
    fx.dir.copy(this.right).multiplyScalar(0.85).addScaledVector(this.up, 0.5).addScaledVector(this.ballistics.aimDir, -0.15).normalize();
    fx.normal.copy(fx.dir);
    fx.velocity.copy(ctx.player.velocity);
    fx.clock = 'player';
    // Down the sights the port is a hand's width from the eye: the case is let go a little further out.
    const out = this.ads;
    this.viewPoint.copy(this.anchors.eject);
    this.viewPoint.x += CASING_ADS_SHIFT.x * out;
    this.viewPoint.y += CASING_ADS_SHIFT.y * out;
    this.viewPoint.z += CASING_ADS_SHIFT.z * out;
    ctx.fx.spawn(feel.casingFx, ctx.render.viewToWorld(this.viewPoint, this.point), fx);
  }

  /** The action is worked after a shot (pump): its sound, the late shell, the animation cue. */
  private cycleAction(): void {
    this.cycleTimer = 0;
    const id = this.cycleWeapon;
    if (id !== this.current.id || id !== this.shown) return;
    const feel = SHOT_FEEL[id];
    if (feel.cycleSound) this.play(feel.cycleSound, 0.9);
    if (feel.casingAt === 'cycle') {
      this.ballistics.aim();
      this.eject(id);
    }
    this.feed.cycles++;
  }

  private dry(): void {
    const slot = this.current;
    if (slot.reserve > 0) {
      // Rounds are at hand: a pull on an empty magazine asks for them instead of clicking.
      if (slot.def.trigger !== 'auto' || this.fireBuffer > 0) this.reloadBuffer = INPUT_BUFFER_SECONDS;
      this.fireBuffer = 0;
      return;
    }
    if (this.dryLatched) return;
    this.dryLatched = true;
    this.fireBuffer = 0;
    this.play(SHOT_FEEL[slot.id].dry, 0.8);
    this.feed.dryFires++;
    this.ctx.events.emit('weapon:empty', { weapon: slot.id });
  }

  // --- charge ----------------------------------------------------------------------------------------

  private chargeCancelled(): void {
    this.stopLoop();
    this.play('lanceChargeCancel', 0.7);
  }

  private stopLoop(): void {
    if (this.loop && this.loop.active) this.loop.stop(0.05);
    this.loop = null;
  }

  /** The gathering glow at the muzzle and the rising whine while a charge builds. */
  private chargePresence(dt: number): void {
    if (!this.trigger.charging) {
      if (this.loop) this.stopLoop();
      return;
    }
    const { ctx } = this;
    const charge = this.trigger.charge;
    this.streamTimer -= dt;
    if (this.streamTimer <= 0) {
      this.streamTimer += FX_STREAM_INTERVAL;
      if (this.streamTimer <= 0) this.streamTimer = FX_STREAM_INTERVAL;
      this.ballistics.aim();
      const fx = this.fxOpts;
      clearFxOptions(fx);
      fx.dir.copy(this.ballistics.aimDir);
      fx.normal.copy(fx.dir);
      fx.charge = charge;
      fx.scale = 0.5;
      fx.velocity.copy(ctx.player.velocity);
      fx.clock = 'player';
      ctx.fx.spawn('lanceCharge', this.ballistics.muzzle, fx);
    }
    // Loops are acquired lazily and re-acquired when audio dropped them (locked context, stopAll).
    if (!this.loop || !this.loop.active) {
      this.loopRetry -= dt;
      if (this.loopRetry <= 0 && ctx.audio.unlocked) {
        this.loopRetry = LOOP_RETRY_SECONDS;
        this.loopOpts.volume = 0.35 + 0.45 * charge;
        this.loopOpts.pitch = 0.75 + 0.75 * charge;
        this.loop = ctx.audio.loop('lanceChargeLoop', this.loopOpts);
      }
    }
    if (this.loop && this.loop.active) {
      this.loop.setPitch(0.75 + 0.75 * charge);
      this.loop.setVolume(0.35 + 0.45 * charge);
    }
  }

  // --- the view feed -----------------------------------------------------------------------------------

  private publish(): void {
    const feed = this.feed;
    const slot = this.slots[this.shown];
    const mine = this.shown === this.current.id;
    feed.shown = this.shown;
    feed.lowered = this.lowered;
    feed.lowering = this.swap === Swap.Lowering;
    feed.ads = this.ads;
    feed.charge = mine ? slot.charge : 0;
    feed.sinceShot = this.sinceShot;
    feed.reloadPhase = mine ? slot.phase : 'none';
    feed.reloadPhaseProgress = mine ? slot.phaseProgress : 0;
    feed.reloadProgress = mine ? slot.reloadProgress : 0;
    feed.shellsLoaded = mine ? slot.shellsLoaded : 0;
    feed.melee = this.extras.meleeTime;
    feed.meleeHit = this.extras.meleeConnected;
    feed.grenade = this.extras.grenadeTime;
    feed.grenadeReleased = this.extras.grenadeReleased;
    feed.mag = slot.mag;
    feed.magSize = slot.magSize;
    feed.reserve = slot.reserve;
  }
}
