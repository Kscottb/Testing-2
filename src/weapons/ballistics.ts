/**
 * What leaves the barrel: one call delivers one pull of a weapon — a ray, a pellet pattern, a piercing
 * beam or a projectile — applies its damage through combat, settles the shot accounting and plays the
 * weapons' half of the impact (tracers, the rail beam, sparks, sounds and marks on WORLD surfaces; the
 * feedback of a hit on an enemy is combat's).
 */
import * as THREE from 'three';
import { COL } from '../core/constants';
import { clearDamageInfo, clearFxOptions, makeDamageInfo, makeFxOptions, makePierceResult, makeShotHit, makeSoundOptions } from '../core/make';
import { falloff } from '../core/math';
import type {
  BeamOptions,
  DamageInfo,
  DamageType,
  GameContext,
  ProjectileOptions,
  ShotHit,
  TraceOptions,
  TracerOptions,
  WeaponDef,
} from '../core/types';
import type { ShotLedger } from './accounting';
import { basisFor, deflect, pelletOffset, sampleCone } from './aim';
import type { PelletOffset } from './aim';
import type { ViewAnchors } from './feed';
import type { WeaponProcs } from './procs';
import { IMPACT, MAGNETISM, PROJECTILE_SPAWN_AHEAD, RAIL_KILL_HITSTOP, SHOT_FEEL, SURFACE_IMPACT } from './tuning';
import type { ShotFeel } from './tuning';

/** Primary targets one pull can remember for chain lightning. */
const PRIMARY_CAPACITY = 12;

export interface Ballistics {
  /** Eye position, unit aim direction and world-space muzzle point of the latest `aim()` / `fire()`. */
  readonly eye: THREE.Vector3;
  readonly aimDir: THREE.Vector3;
  readonly muzzle: THREE.Vector3;
  /** Refresh eye, aim and muzzle from the player and the viewmodel as they are now. */
  aim(): void;
  /** Deliver one pull of `def` scattered within `halfAngle` radians. `now` = seconds of the weapons clock. */
  fire(def: Readonly<WeaponDef>, halfAngle: number, now: number): void;
}

export function createBallistics(ctx: GameContext, anchors: ViewAnchors, ledger: ShotLedger, procs: WeaponProcs): Ballistics {
  const eye = new THREE.Vector3();
  const aimDir = new THREE.Vector3(0, 0, -1);
  const muzzle = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const shot = new THREE.Vector3();
  const reflect = new THREE.Vector3();
  const hit: ShotHit = makeShotHit();
  const pierce = makePierceResult();
  const info: DamageInfo = makeDamageInfo();
  const pellet: PelletOffset = { radius: 0, phi: 0 };
  const fxOpts = makeFxOptions();
  const soundOpts = makeSoundOptions();
  const traceOpts: TraceOptions = { faction: 'player', ignoreId: 0, worldMask: COL.PROJECTILE, radius: 0 };
  const tracerOpts: TracerOptions = { faction: 'player', speed: 320, width: 0.03, clock: 'player' };
  const beamOpts: BeamOptions = { kind: 'rail', clock: 'player' };
  const rocket: ProjectileOptions = {
    kind: 'rocket',
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    faction: 'player',
    ownerId: 0,
    damage: 0,
    weapon: null,
    splashRadius: 0,
    splashDamage: 0,
    selfDamageMul: 0,
    knockback: 0,
    critScale: 1,
    visualOrigin: new THREE.Vector3(),
  };
  // Chain-lightning bookkeeping of the pull in progress: primary targets and what the pull put into each.
  const primaryId = new Int32Array(PRIMARY_CAPACITY);
  const primaryAmount = new Float64Array(PRIMARY_CAPACITY);
  const primaryPoint: THREE.Vector3[] = [];
  for (let i = 0; i < PRIMARY_CAPACITY; i++) primaryPoint.push(new THREE.Vector3());
  let primaries = 0;
  let impactSounds = 0;

  const notePrimary = (id: number, amount: number, centre: THREE.Vector3): void => {
    for (let i = 0; i < primaries; i++) {
      if (primaryId[i] === id) {
        primaryAmount[i] = (primaryAmount[i] as number) + amount;
        return;
      }
    }
    if (primaries >= PRIMARY_CAPACITY) return;
    primaryId[primaries] = id;
    primaryAmount[primaries] = amount;
    (primaryPoint[primaries] as THREE.Vector3).copy(centre);
    primaries++;
  };

  /** Damage one traced target hit; returns whether it counts as a hit of the pull. */
  const strike = (def: Readonly<WeaponDef>, h: ShotHit, type: DamageType, dir: THREE.Vector3): boolean => {
    const target = h.target;
    if (!target) return false;
    clearDamageInfo(info);
    info.amount = def.damage * ctx.mods.damageMul * falloff(h.distance, def.falloffStart, def.falloffEnd, def.falloffMin);
    info.type = type;
    info.faction = 'player';
    info.sourceId = ctx.player.targetId;
    info.weapon = def.id;
    info.part = h.part;
    info.sphereIndex = h.sphereIndex;
    info.critScale = def.critScale * ctx.mods.critDamageMul;
    info.knockback = def.knockback;
    info.point.copy(h.point);
    info.dir.copy(dir);
    const amount = info.amount;
    const enemy = target.enemy;
    const result = ctx.combat.applyDamage(target, info);
    const dealt = result.dealt > 0;
    if (type === 'rail' && result.killed) ctx.time.hitstop(RAIL_KILL_HITSTOP);
    if (dealt && enemy) notePrimary(target.id, amount, target.center);
    return dealt || result.absorbed;
  };

  /** Sparks, sound and mark where a ray met the world. `light` = the cheap pellet spark only. */
  const worldImpact = (feel: ShotFeel, h: ShotHit, dir: THREE.Vector3, light: boolean): void => {
    const impact = SURFACE_IMPACT[h.surface];
    const dot = dir.dot(h.normal);
    reflect.copy(dir).addScaledVector(h.normal, -2 * dot);
    clearFxOptions(fxOpts);
    fxOpts.normal.copy(h.normal);
    fxOpts.dir.copy(reflect);
    fxOpts.scale = feel.impactScale;
    ctx.fx.spawn(light ? 'impactPellet' : impact.fx, h.point, fxOpts);
    ctx.fx.decal(impact.decal, h.point, h.normal, feel.decalSize, h.boxId);
    if (impactSounds >= feel.impactSounds) return;
    impactSounds++;
    soundOpts.volume = 1;
    soundOpts.pitch = 1;
    soundOpts.delay = 0;
    soundOpts.priority = 1;
    ctx.audio.playAt(impact.sound, h.point, soundOpts);
    if (Math.abs(dot) < IMPACT.GLANCE_COS && ctx.cosmeticRng.chance(IMPACT.RICOCHET_CHANCE)) {
      ctx.audio.playAt('ricochet', h.point, soundOpts);
    }
  };

  /** One bullet or pellet along `dir`; returns whether it counts as a hit. */
  const ray = (def: Readonly<WeaponDef>, feel: ShotFeel, dir: THREE.Vector3, type: DamageType, light: boolean): boolean => {
    ctx.combat.traceShot(eye, dir, def.range, traceOpts, hit);
    if (hit.distance > IMPACT.MIN_TRACER) ctx.fx.tracer(muzzle, hit.point, tracerOpts);
    if (hit.kind === 'target') return strike(def, hit, type, dir);
    if (hit.kind === 'world') worldImpact(feel, hit, dir, light);
    return false;
  };

  const aim = (): void => {
    ctx.player.getAimRay(eye, aimDir);
    ctx.render.viewToWorld(anchors.muzzle, muzzle);
  };

  return {
    eye,
    aimDir,
    muzzle,
    aim,
    fire(def: Readonly<WeaponDef>, halfAngle: number, now: number): void {
      aim();
      basisFor(aimDir, right, up);
      const feel = SHOT_FEEL[def.id];
      const assist = ctx.input.aimAssist;
      traceOpts.ignoreId = ctx.player.targetId;
      tracerOpts.width = feel.tracerWidth;
      tracerOpts.speed = feel.tracerSpeed;
      primaries = 0;
      impactSounds = 0;

      if (def.delivery === 'projectile') {
        sampleCone(aimDir, right, up, halfAngle, ctx.rng, shot);
        (rocket.position as THREE.Vector3).copy(eye).addScaledVector(shot, PROJECTILE_SPAWN_AHEAD);
        (rocket.velocity as THREE.Vector3).copy(shot).multiplyScalar(def.projectileSpeed);
        (rocket.visualOrigin as THREE.Vector3).copy(muzzle);
        rocket.ownerId = ctx.player.targetId;
        rocket.damage = def.damage * ctx.mods.damageMul;
        rocket.weapon = def.id;
        rocket.splashRadius = def.splashRadius;
        rocket.splashDamage = def.splashDamage * ctx.mods.damageMul;
        rocket.selfDamageMul = def.selfDamageMul;
        rocket.knockback = def.knockback;
        rocket.critScale = def.critScale * ctx.mods.critDamageMul;
        ctx.combat.spawnProjectile(rocket);
        // Settled later, when combat confirms what the rocket did.
        ledger.openPull(def.id, now);
        return;
      }

      let any = false;
      if (def.delivery === 'beam') {
        traceOpts.radius = assist ? MAGNETISM.beam : 0;
        sampleCone(aimDir, right, up, halfAngle, ctx.rng, shot);
        const count = ctx.combat.tracePierce(eye, shot, def.range, traceOpts, pierce);
        for (let i = 0; i < count; i++) any = strike(def, pierce.hits[i] as ShotHit, 'rail', shot) || any;
        ctx.fx.beam(muzzle, pierce.end, beamOpts);
        clearFxOptions(fxOpts);
        fxOpts.dir.copy(shot);
        fxOpts.normal.copy(shot);
        fxOpts.clock = 'player';
        ctx.fx.spawn('lanceDischarge', muzzle, fxOpts);
        if (pierce.hitWorld) {
          clearFxOptions(fxOpts);
          fxOpts.normal.copy(pierce.endNormal);
          fxOpts.dir.copy(pierce.endNormal);
          fxOpts.scale = feel.impactScale;
          ctx.fx.spawn('impactRail', pierce.end, fxOpts);
          ctx.fx.decal('railBurn', pierce.end, pierce.endNormal, feel.decalSize, pierce.boxId);
          soundOpts.volume = 1;
          soundOpts.pitch = 1;
          soundOpts.delay = 0;
          soundOpts.priority = 2;
          ctx.audio.playAt(SURFACE_IMPACT[pierce.surface].sound, pierce.end, soundOpts);
        }
      } else if (def.delivery === 'pellets') {
        traceOpts.radius = assist ? MAGNETISM.pellets : 0;
        // The whole pattern is thrown off by the weapon's spread; the pellets keep their places inside it.
        sampleCone(aimDir, right, up, halfAngle, ctx.rng, reflect);
        const centreX = reflect.x;
        const centreY = reflect.y;
        const centreZ = reflect.z;
        const count = Math.max(1, Math.round(def.pellets));
        for (let i = 0; i < count; i++) {
          pelletOffset(i, count, ctx.rng, pellet);
          reflect.set(centreX, centreY, centreZ);
          deflect(reflect, right, up, pellet.radius * def.pelletSpread, pellet.phi, shot);
          any = ray(def, feel, shot, 'pellet', i >= IMPACT.FULL_PELLET_BURSTS) || any;
        }
      } else {
        traceOpts.radius = assist ? MAGNETISM.hitscan : 0;
        sampleCone(aimDir, right, up, halfAngle, ctx.rng, shot);
        any = ray(def, feel, shot, 'bullet', false);
      }
      ledger.settle(any);
      // One proc per pull per primary target, for the damage the whole pull put into it.
      for (let i = 0; i < primaries; i++) {
        procs.chain(primaryId[i] as number, primaryPoint[i] as THREE.Vector3, primaryAmount[i] as number);
      }
      primaries = 0;
    },
  };
}
