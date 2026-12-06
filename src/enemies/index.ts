/**
 * ENEMIES — the manager (EnemySystem, core/types.ts §18). It owns everything the plug-in contract gives
 * it: pooled actors per kind, the lightning arrival, hit-target registration, hp arithmetic, knockback,
 * stun, death / corpse time / despawn, the 'enemy:*' and 'boss:*' events, attack tokens, cached line of
 * sight, separation and the two integrators, culling, and the boss-death order. What a machine looks
 * like and does lives in kinds/<type>.ts and reaches this file only through EnemyKind / EnemyBehavior.
 *
 *   actor.ts      the pooled slot (ManagedActor) and its HitTarget
 *   damage.ts     victim-side arithmetic of a hit (pure)
 *   tokens.ts     the attack-token bank with fair rotation (pure)
 *   spatial.ts    spatial hash + separation maths (pure)
 *   movement.ts   moveGround / moveFlying
 *   shared/**     helpers for kinds (state machine, steering, aiming, materials, geometry ...)
 *   kinds/**      one file per EnemyType + the registration list + the gray-box placeholder
 *   boss/**       reserved for the conductor's helpers
 *
 * Every call into a kind is wrapped: a kind that throws is reported as 'enemy:<type>' and that one
 * actor is removed (see removeBroken), never the frame.
 */
import * as THREE from 'three';
import { COL, ENEMY_ARRIVAL_SECONDS, ENEMY_TYPES, MAX_ENEMIES } from '../core/constants';
import { clearDamageInfo, clearDamageResult, makeDamageInfo, makeDamageResult, makeFxOptions, makeSoundOptions } from '../core/make';
import { clamp, dirToYaw, isFiniteVec3, safeNormalize } from '../core/math';
import type {
  Aabb,
  BossHandle,
  DamageInfo,
  DamageResult,
  EnemyActor,
  EnemyHandle,
  EnemyKillOptions,
  EnemyKind,
  EnemyManagerSoundId,
  EnemySpawnOptions,
  EnemySystem,
  EnemyType,
  EventMap,
  GameContext,
  LightningOptions,
  TelegraphOptions,
  Vec3Like,
  ZoneId,
  ZoneInfo,
} from '../core/types';
import { ENEMIES } from '../data/enemies';
import { EnemyTarget, makeActor } from './actor';
import type { ManagedActor } from './actor';
import { addKnockback, baseDamage, clampDamage, isWeakHit, stunSeconds } from './damage';
import { ENEMY_KINDS } from './kinds';
import { placeholderKind } from './kinds/placeholder';
import { createIntegrators } from './movement';
import { createSpatialHash } from './spatial';
import { createTokenBank } from './tokens';

/** A token held longer than this is freed by the manager (seconds of world time). */
export const TOKEN_TIMEOUT_SECONDS = 8;
/** Line of sight to the player is re-tested at most this often per enemy (seconds of world time). */
export const LOS_INTERVAL_SECONDS = 0.15;
/** After a boss died every other enemy is removed within this long (seconds of ctx.time.playerDt). */
export const BOSS_CLEANUP_SECONDS = 0.6;
/** Arrival strikes flash the sky at most this often (real seconds) and never brighter than this. */
export const ARRIVAL_FLASH_INTERVAL = 0.5;
export const ARRIVAL_FLASH_MAX = 0.15;
/** Knockback velocity decays with this sharpness (1/s): about 0.12 s to halve. */
const KNOCK_DECAY = 6;
/** The arrival bolt comes down from this far above the machine. */
const BOLT_HEIGHT = 70;
/** A corpse never stays longer than this, whatever a kind returns from onKilled. */
const MAX_CORPSE_SECONDS = 30;
/** Bad spawn requests are reported at most this often (a caller bug must not end the run). */
const MAX_SPAWN_REPORTS = 3;

/** Slots built per type in init(), so a wave never allocates meshes in the middle of a fight. */
const PREWARM: Readonly<Record<EnemyType, number>> = {
  skitter: 12,
  riveter: 6,
  wasp: 6,
  tick: 6,
  lancer: 3,
  bulwark: 2,
  conductor: 1,
};

const SPAWN_SOUND: Readonly<Record<EnemyType, EnemyManagerSoundId>> = {
  skitter: 'skitterSpawn',
  riveter: 'riveterSpawn',
  wasp: 'waspSpawn',
  tick: 'tickSpawn',
  lancer: 'lancerSpawn',
  bulwark: 'bulwarkSpawn',
  conductor: 'conductorSpawn',
};

const NO_SPAWN_OPTIONS: Readonly<EnemySpawnOptions> = Object.freeze({});
const NO_KILL_OPTIONS: Readonly<EnemyKillOptions> = Object.freeze({});

function makeKilledPayload(): EventMap['enemy:killed'] {
  return {
    enemy: null as unknown as EnemyHandle,
    type: 'skitter',
    position: new THREE.Vector3(),
    info: null as unknown as DamageInfo,
    weapon: null,
    crit: false,
    byPlayer: false,
    score: 0,
  };
}

/** Free the GPU side of everything below `object` (geometries, materials and their textures). */
function disposeObject(object: THREE.Object3D): void {
  object.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) {
      for (const value of Object.values(m)) {
        if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
      }
      m.dispose();
    }
  });
}

export function createEnemySystem(ctx: GameContext): EnemySystem {
  const kinds = new Map<EnemyType, EnemyKind>();
  const pools = new Map<EnemyType, ManagedActor[]>();
  /** Every actor in the scene (arriving, alive, dying), in spawn order. Exposed as `list`. */
  const live: ManagedActor[] = [];
  const byId = new Map<number, ManagedActor>();
  const tokens = createTokenBank();
  const spatial = createSpatialHash();
  const integrators = createIntegrators(ctx, spatial);
  const root = new THREE.Group();
  root.name = 'enemies';

  // Counters behind aliveCount / waveCount / countOf.
  let aliveTotal = 0;
  let aliveWave = 0;
  const aliveByType = {} as Record<EnemyType, number>;
  for (const type of ENEMY_TYPES) aliveByType[type] = 0;

  let initialised = false;
  let bossActor: ManagedActor | null = null;
  /** Bumped by reset(): a loop that is still running knows its actors are gone. */
  let epoch = 0;
  /** update() was being called for the actors when canAttack was last looked at. */
  let attacking = false;
  let spatialDirty = true;
  let spawnReports = 0;
  /**
   * The manager's fractional numbers, as fields of one object: a captured `let` that holds a fraction
   * costs a heap allocation on every write.
   */
  const timers = {
    /** The manager's own world clock (sum of dt since the last reset): tokens and line of sight. */
    clock: 0,
    /** ctx.time.elapsed of the last arrival flash of the sky. */
    lastFlashAt: -Infinity,
    /** Seconds of ctx.time.playerDt left of the clean-up after a boss died (0 = none running). */
    cleanupLeft: 0,
  };

  // Boss-death cleanup: how many of the `cleanupTotal` enemies that stood when the boss fell are gone.
  let cleanupTotal = 0;
  let cleanupDone = 0;

  // Snapshot of `live` for the update loop (actors die and spawn while it runs). The arrays are never
  // shortened: emptying and refilling a JS array every substep would allocate its storage every substep.
  const order: ManagedActor[] = [];
  const orderIds: number[] = [];
  let orderCount = 0;
  // The same for killAll(), which a listener may call from inside the update loop.
  const sweep: ManagedActor[] = [];
  const sweepIds: number[] = [];
  let sweepCount = 0;

  // Re-entrancy: a death can damage or kill another enemy from inside a listener. Results, world-kill
  // infos and event payloads are therefore taken from small stacks, one entry per nesting level.
  const results: DamageResult[] = [makeDamageResult()];
  let damageDepth = 0;
  const killInfos: DamageInfo[] = [makeDamageInfo()];
  let killDepth = 0;
  const killedPayloads: EventMap['enemy:killed'][] = [makeKilledPayload()];
  let deathDepth = 0;
  const nothing = makeDamageResult();

  const spawnedPayload: EventMap['enemy:spawned'] = { enemy: null as unknown as EnemyHandle };
  const damagedPayload: EventMap['enemy:damaged'] = {
    enemy: null as unknown as EnemyHandle,
    info: null as unknown as DamageInfo,
    result: null as unknown as DamageResult,
  };
  const defeatedPosition = new THREE.Vector3();

  const telegraphOpts: TelegraphOptions = { kind: 'spawn', position: new THREE.Vector3(), radius: 1, seconds: 0, owner: 0 };
  const boltOpts: LightningOptions = { width: 0.25, branches: 3, light: false };
  const soundOpts = makeSoundOptions();
  const fxOpts = makeFxOptions();
  const ring = new THREE.Vector3();
  const sky = new THREE.Vector3();
  const strikeAt = new THREE.Vector3();
  const flashDir = new THREE.Vector3();
  const pushOut = new THREE.Vector3();

  const report = (actor: ManagedActor, error: unknown): void => {
    ctx.game.reportError(`enemy:${actor.type}`, error);
  };

  const canAttackNow = (): boolean => ctx.player.alive && ctx.game.mode === 'playing' && !ctx.debug.freezeAi;

  // -------------------------------------------------------------------------------------------------
  // Pool
  // -------------------------------------------------------------------------------------------------

  /** Build one slot of `kind`. Returns null (after reporting) when the kind's create() throws. */
  const createSlot = (kind: EnemyKind): ManagedActor | null => {
    const actor = makeActor(kind.type, ENEMIES[kind.type], kind);
    root.add(actor.root);
    try {
      actor.behavior = kind.create(ctx, actor);
    } catch (error) {
      report(actor, error);
      root.remove(actor.root);
      return null;
    }
    actor.root.visible = false;
    return actor;
  };

  /** A slot that will not be used again leaves the scene graph (its geometry may be shared: not disposed). */
  const discard = (actor: ManagedActor): void => {
    root.remove(actor.root);
  };

  const setAlive = (actor: ManagedActor, alive: boolean): void => {
    if (actor.alive === alive) return;
    actor.alive = alive;
    const step = alive ? 1 : -1;
    aliveTotal += step;
    aliveByType[actor.type] += step;
    if (!actor.summoned) aliveWave += step;
  };

  // -------------------------------------------------------------------------------------------------
  // Leaving the scene
  // -------------------------------------------------------------------------------------------------

  /** Step 6 of the plug-in contract: free the slot, for any reason. Silent. */
  const despawn = (actor: ManagedActor): void => {
    if (!actor.inScene) return;
    const id = actor.id;
    setAlive(actor, false);
    actor.inScene = false;
    actor.spawning = false;
    actor.dying = false;
    const at = live.indexOf(actor);
    if (at >= 0) {
      for (let i = at; i < live.length - 1; i++) live[i] = live[i + 1] as ManagedActor;
      live.length -= 1;
    }
    byId.delete(id);
    tokens.release(id);
    if (actor.target) {
      actor.target.alive = false;
      actor.target = null;
    }
    ctx.combat.unregister(id);
    ctx.fx.cancelOwner(id);
    ctx.audio.stopOwner(id);
    try {
      actor.behavior.onDespawn();
    } catch (error) {
      actor.broken = true;
      report(actor, error);
    }
    actor.root.visible = false;
    spatialDirty = true;
    if (bossActor === actor) {
      bossActor = null;
      for (let i = live.length - 1; i >= 0; i--) {
        const other = live[i] as ManagedActor;
        if (other.isBoss) {
          bossActor = other;
          break;
        }
      }
    }
    if (!actor.broken && kinds.get(actor.type) === actor.kind) (pools.get(actor.type) as ManagedActor[]).push(actor);
    else discard(actor);
  };

  /** Step 5 of the plug-in contract: the one death path (lethal hit, kill(), killAll(), culling). */
  const die = (actor: ManagedActor, info: DamageInfo, crit: boolean): void => {
    const id = actor.id;
    const silent = info.silent;
    const arriving = actor.spawning;
    setAlive(actor, false);
    actor.spawning = false;
    actor.hp = 0;
    if (actor.target) actor.target.alive = false;
    ctx.combat.unregister(id);
    tokens.release(id);
    ctx.fx.cancelOwner(id);
    ctx.audio.stopOwner(id);
    spatialDirty = true;

    // No death staging for silent kills, for a machine nobody ever saw, or from a kind that is broken.
    let corpse = 0;
    if (!silent && !arriving && !actor.broken) {
      try {
        const seconds = actor.behavior.onKilled(info);
        if (typeof seconds === 'number' && seconds > 0 && Number.isFinite(seconds)) {
          corpse = Math.min(seconds, MAX_CORPSE_SECONDS);
        }
      } catch (error) {
        actor.broken = true;
        report(actor, error);
        corpse = 0;
      }
    }
    // onKilled may have ended the scene for this actor (a reset from inside a listener of its sounds...).
    if (!actor.inScene || actor.id !== id) return;
    actor.corpse = corpse;
    actor.dying = corpse > 0;
    if (!actor.dying) actor.root.visible = false;

    const depth = deathDepth++;
    if (depth >= killedPayloads.length) killedPayloads.push(makeKilledPayload());
    const payload = killedPayloads[depth] as EventMap['enemy:killed'];
    const byPlayer = (info.faction === 'player' || info.creditPlayer) && info.weapon !== 'world';
    payload.enemy = actor;
    payload.type = actor.type;
    payload.position.copy(actor.aimPoint);
    payload.info = info;
    payload.weapon = info.weapon;
    payload.crit = crit;
    payload.byPlayer = byPlayer;
    payload.score = byPlayer && !silent ? actor.def.score : 0;
    const startedIn = epoch;
    try {
      ctx.events.emit('enemy:killed', payload);
      if (actor.isBoss && !silent && epoch === startedIn) {
        // The fight is decided. Order of the contract: enemy shots vanish, the defeat goes out (from here
        // on the player absorbs everything), and only then the other machines are taken down.
        ctx.combat.clearProjectiles('enemy');
        defeatedPosition.copy(payload.position);
        ctx.events.emit('boss:defeated', { boss: actor as BossHandle, position: defeatedPosition, sequenceSeconds: corpse });
        if (epoch === startedIn) {
          timers.cleanupLeft = BOSS_CLEANUP_SECONDS;
          cleanupDone = 0;
          cleanupTotal = 0;
          for (let i = 0; i < live.length; i++) if ((live[i] as ManagedActor).alive) cleanupTotal++;
        }
      }
    } finally {
      deathDepth--;
    }
    if (actor.inScene && actor.id === id && !actor.dying) despawn(actor);
  };

  /** The reusable world-kill info of the current nesting level (EnemySystem.kill, culling, cleanup). */
  const worldKill = (actor: ManagedActor, silent: boolean): void => {
    const depth = killDepth++;
    if (depth >= killInfos.length) killInfos.push(makeDamageInfo());
    const info = clearDamageInfo(killInfos[depth] as DamageInfo);
    info.amount = actor.hp;
    info.type = 'hazard';
    info.faction = 'neutral';
    info.sourceId = 0;
    info.weapon = 'world';
    info.creditPlayer = false;
    info.silent = silent;
    if (isFiniteVec3(actor.aimPoint)) info.point.copy(actor.aimPoint);
    try {
      die(actor, info, false);
    } finally {
      killDepth--;
    }
  };

  /**
   * A behaviour call threw: report it and take that one actor out without any staging. A live actor
   * still gets its (silent, unrewarded) 'enemy:killed' so that whoever follows spawn / kill pairs stays
   * in step; a corpse is simply freed.
   */
  const removeBroken = (actor: ManagedActor, error: unknown): void => {
    actor.broken = true;
    report(actor, error);
    if (!actor.inScene) return;
    if (actor.alive) worldKill(actor, true);
    else despawn(actor);
  };

  // -------------------------------------------------------------------------------------------------
  // Damage (step 4)
  // -------------------------------------------------------------------------------------------------

  const resolveDamage = (actor: ManagedActor, target: EnemyTarget, info: DamageInfo): DamageResult => {
    // A target of an earlier life of this slot, an arriving or a dying actor: nothing happens.
    if (actor.target !== target || !actor.inScene || !actor.alive || actor.spawning || actor.dying) {
      return clearDamageResult(nothing, info.part);
    }
    const depth = damageDepth++;
    if (depth >= results.length) results.push(makeDamageResult());
    const result = clearDamageResult(results[depth] as DamageResult, info.part);
    try {
      if (actor.invulnerable) {
        result.absorbed = true;
        return result;
      }
      const def = actor.def;
      const id = actor.id;
      const weak = isWeakHit(info);
      const base = baseDamage(def, info);
      let amount = base;
      const behavior = actor.behavior;
      if (behavior.filterDamage) {
        try {
          amount = behavior.filterDamage(info, base, result);
        } catch (error) {
          removeBroken(actor, error);
          return clearDamageResult(result, info.part);
        }
        if (!actor.inScene || actor.id !== id || !actor.alive) return clearDamageResult(result, info.part);
      }
      amount = clampDamage(amount, actor.hp);
      const soaked = result.shieldDamage > 0 && Number.isFinite(result.shieldDamage) ? result.shieldDamage : 0;
      result.shieldDamage = soaked;
      result.healthDamage = amount;
      result.dealt = amount + soaked;
      result.absorbed = amount <= 0;
      result.crit = weak && amount > 0 && result.part === 'weak';
      result.killed = false;

      addKnockback(actor.knock, info, def.mass);
      const stun = stunSeconds(def, info.type);
      if (stun > 0) {
        if (stun > actor.stun) actor.stun = stun;
        tokens.release(id);
      }

      actor.hp -= amount;
      if (actor.hp > 0) {
        if (result.dealt > 0) {
          if (behavior.onDamaged) {
            try {
              behavior.onDamaged(info, result);
            } catch (error) {
              removeBroken(actor, error);
              return result;
            }
          }
          if (actor.inScene && actor.id === id && actor.alive) {
            damagedPayload.enemy = actor;
            damagedPayload.info = info;
            damagedPayload.result = result;
            ctx.events.emit('enemy:damaged', damagedPayload);
          }
        }
        return result;
      }
      result.killed = true;
      const crit = result.crit;
      die(actor, info, crit);
      // Listeners may have dealt damage of their own meanwhile: this level's answer is still intact.
      return result;
    } finally {
      damageDepth--;
    }
  };

  // -------------------------------------------------------------------------------------------------
  // Arrival (step 2)
  // -------------------------------------------------------------------------------------------------

  /** The machine is there: visible, a target, and it announces itself. */
  const land = (actor: ManagedActor): void => {
    actor.spawning = false;
    actor.arrival = 0;
    actor.age = 0;
    actor.root.visible = true;
    const target = actor.target;
    if (target) {
      target.measure();
      ctx.combat.register(target);
    }
    spatialDirty = true;
    soundOpts.volume = 1;
    soundOpts.pitch = 1;
    soundOpts.delay = 0;
    soundOpts.priority = actor.isBoss ? 3 : 1;
    soundOpts.owner = actor.id;
    ctx.audio.playAt(SPAWN_SOUND[actor.type], actor.aimPoint, soundOpts);
  };

  /** Ring on the floor (under the hover point for an air spawn) + the warning sound. */
  const beginArrival = (actor: ManagedActor): void => {
    const p = actor.position;
    ring.copy(p);
    if (actor.def.flying) {
      const ground = ctx.world.groundHeightAt(p.x, p.z, p.y);
      ring.y = Number.isFinite(ground) ? ground : ctx.nav.heightAt(p.x, p.z, p.y);
    }
    (telegraphOpts.position as THREE.Vector3).copy(ring);
    telegraphOpts.radius = Math.max(1.2, actor.def.radius * 1.6 + 0.4);
    telegraphOpts.seconds = ENEMY_ARRIVAL_SECONDS;
    telegraphOpts.owner = actor.id;
    ctx.fx.telegraph(telegraphOpts);
    soundOpts.volume = 1;
    soundOpts.pitch = 1;
    soundOpts.delay = 0;
    soundOpts.priority = 1;
    soundOpts.owner = actor.id;
    ctx.audio.playAt('spawnTelegraph', ring, soundOpts);
  };

  /** The bolt lands: flash, thunder crack, and the machine stands where it struck. */
  const strike = (actor: ManagedActor): void => {
    const def = actor.def;
    const heavy = def.spawnKind === 'heavy';
    strikeAt.copy(def.flying ? actor.aimPoint : actor.position);
    if (!isFiniteVec3(strikeAt)) strikeAt.copy(actor.position);
    const rng = ctx.cosmeticRng;
    sky.set(strikeAt.x + rng.range(-7, 7), strikeAt.y + BOLT_HEIGHT, strikeAt.z + rng.range(-7, 7));
    boltOpts.light = heavy;
    boltOpts.width = heavy ? 0.42 : 0.25;
    boltOpts.branches = heavy ? 4 : 2;
    ctx.fx.lightningBolt(sky, strikeAt, boltOpts);
    const o = fxOpts;
    o.normal.set(0, 1, 0);
    o.dir.set(0, 1, 0);
    o.velocity.set(0, 0, 0);
    o.scale = clamp(def.radius / 0.6, 0.85, 2.4);
    o.radius = undefined;
    o.charge = undefined;
    o.color = undefined;
    o.clock = 'world';
    ctx.fx.spawn('spawnFlash', strikeAt, o);
    soundOpts.volume = heavy ? 1 : 0.85;
    soundOpts.pitch = 1;
    soundOpts.delay = 0;
    soundOpts.priority = heavy ? 2 : 1;
    // The crack of the bolt rings out even if the machine dies the same instant.
    soundOpts.owner = 0;
    ctx.audio.playAt('spawnStrike', strikeAt, soundOpts);
    // A pack arriving together lights the sky once, not once per machine.
    const now = ctx.time.elapsed;
    if (now - timers.lastFlashAt >= ARRIVAL_FLASH_INTERVAL) {
      timers.lastFlashAt = now;
      const eye = ctx.camera.position;
      flashDir.set(sky.x - eye.x, sky.y - eye.y, sky.z - eye.z);
      const eyeX = strikeAt.x - eye.x;
      const eyeZ = strikeAt.z - eye.z;
      const distance = Math.sqrt(eyeX * eyeX + eyeZ * eyeZ);
      safeNormalize(flashDir, 0, 1, 0);
      const intensity = ARRIVAL_FLASH_MAX * clamp(1.15 - distance / 90, 0.35, 1) * (heavy ? 1 : 0.8);
      ctx.render.lightningFlash(Math.min(ARRIVAL_FLASH_MAX, intensity), flashDir);
    }
    land(actor);
  };

  // -------------------------------------------------------------------------------------------------
  // Per-substep helpers
  // -------------------------------------------------------------------------------------------------

  /** canAttack just turned false: whatever the machines were telegraphing or firing is called off. */
  const standDown = (): void => {
    for (let i = 0; i < live.length; i++) {
      const actor = live[i] as ManagedActor;
      // Arrivals and staged deaths are not attacks: their rings, loops and beams run on.
      if (!actor.alive || actor.spawning) continue;
      ctx.fx.cancelOwner(actor.id);
      ctx.audio.stopOwner(actor.id);
    }
    tokens.releaseAll();
  };

  /** Outside the world or below the kill height -> world kill; a broken position -> silent removal. */
  const zoneBoxOf = (zone: ZoneId): Readonly<Aabb> | null => {
    const zones = ctx.world.zones;
    for (let i = 0; i < zones.length; i++) {
      const info = zones[i] as ZoneInfo;
      if (info.id === zone) return info.aabb;
    }
    return null;
  };

  /**
   * actor.zone from its position. The zone rectangles never move and never overlap, so an actor that is
   * still strictly inside the rectangle of its zone needs no lookup at all (which also keeps its
   * coordinates out of a call: a fractional argument to a function the optimiser did not inline costs
   * a heap number every time).
   */
  const refreshZone = (actor: ManagedActor): void => {
    const p = actor.position;
    const box = actor.zoneBox;
    if (box !== null && p.x > box.minX && p.x < box.maxX && p.z > box.minZ && p.z < box.maxZ) return;
    const zone = ctx.world.zoneAt(p.x, p.z);
    actor.zone = zone;
    actor.zoneBox = zone === null ? null : zoneBoxOf(zone);
  };

  const cull = (actor: ManagedActor): void => {
    const p = actor.position;
    if (!isFiniteVec3(p) || !isFiniteVec3(actor.aimPoint)) {
      worldKill(actor, true);
      return;
    }
    const b = ctx.world.bounds;
    if (p.x < b.minX || p.x > b.maxX || p.z < b.minZ || p.z > b.maxZ || p.y < b.minY || p.y > b.maxY || p.y < ctx.world.killY) {
      worldKill(actor, false);
    }
  };

  /** Take down the machines that outlived the boss, spread over BOSS_CLEANUP_SECONDS. */
  const runCleanup = (playerDt: number): void => {
    timers.cleanupLeft -= playerDt;
    const elapsed = BOSS_CLEANUP_SECONDS - timers.cleanupLeft;
    const due = timers.cleanupLeft <= 0 ? Infinity : Math.ceil((cleanupTotal * elapsed) / BOSS_CLEANUP_SECONDS);
    for (let i = 0; i < live.length && cleanupDone < due; ) {
      const actor = live[i] as ManagedActor;
      if (actor.alive && !actor.isBoss) {
        const before = live.length;
        worldKill(actor, false);
        cleanupDone++;
        // Removed at once (no corpse): the next actor moved into this index.
        if (live.length < before) continue;
      }
      i++;
    }
    if (timers.cleanupLeft <= 0) timers.cleanupLeft = 0;
  };

  // -------------------------------------------------------------------------------------------------
  // The system
  // -------------------------------------------------------------------------------------------------

  const system: EnemySystem = {
    registerKind(kind: EnemyKind): void {
      const previous = kinds.get(kind.type);
      kinds.set(kind.type, kind);
      const pool = pools.get(kind.type);
      if (pool && previous !== kind) {
        // Slots of the factory that was replaced are of no use any more; actors of it that are still in
        // the scene finish their life and are discarded at despawn.
        for (const stale of pool) {
          root.remove(stale.root);
          disposeObject(stale.root);
        }
        pool.length = 0;
      } else if (!pool) {
        pools.set(kind.type, []);
      }
    },

    spawn(type: EnemyType, position: Vec3Like, opts: EnemySpawnOptions = NO_SPAWN_OPTIONS): EnemyHandle | null {
      const kind = kinds.get(type);
      if (!kind || live.length >= MAX_ENEMIES) return null;
      if (!isFiniteVec3(position)) {
        if (spawnReports++ < MAX_SPAWN_REPORTS) {
          ctx.game.reportError(`enemy:${type}`, new Error('spawn at a non-finite position was ignored'));
        }
        return null;
      }
      const actor = (pools.get(type) as ManagedActor[]).pop() ?? createSlot(kind);
      if (!actor) return null;

      const def = actor.def;
      const mods = ctx.mods;
      const instant = actor.isBoss || opts.instant === true;
      const id = ctx.nextId();
      actor.id = id;
      actor.position.set(position.x, position.y, position.z);
      actor.aimPoint.copy(actor.position);
      actor.velocity.set(0, 0, 0);
      actor.knock.set(0, 0, 0);
      const extra = opts.hpMul !== undefined && opts.hpMul > 0 && Number.isFinite(opts.hpMul) ? opts.hpMul : 1;
      const scale = (actor.isBoss ? mods.bossHealthMul : mods.enemyHealthMul) * extra;
      actor.hp = actor.maxHp = def.hp * (scale > 0 && Number.isFinite(scale) ? scale : 1);
      const speedMul = mods.enemySpeedMul;
      actor.speed = def.speed * (speedMul > 0 && Number.isFinite(speedMul) ? speedMul : 1);
      actor.radius = def.radius;
      actor.height = def.height;
      const player = ctx.player.position;
      actor.yaw = dirToYaw(player.x - position.x, player.z - position.z);
      actor.summoned = opts.summoned === true;
      actor.spawning = !instant;
      actor.dying = false;
      actor.stun = 0;
      actor.age = 0;
      actor.name = def.name;
      actor.phase = 1;
      actor.phaseCount = 1;
      actor.invulnerable = false;
      actor.zoneBox = null;
      refreshZone(actor);
      actor.arrival = instant ? 0 : ENEMY_ARRIVAL_SECONDS;
      actor.corpse = 0;
      actor.losValid = false;
      actor.los = false;
      actor.losNext = 0;
      actor.floorY = def.flying ? ctx.nav.heightAt(position.x, position.z, position.y - def.hoverMin) : position.y;
      actor.hashed = false;
      actor.broken = false;
      actor.root.visible = false;
      actor.target = new EnemyTarget(actor, resolveDamage);
      actor.inScene = true;
      live.push(actor);
      byId.set(id, actor);
      setAlive(actor, true);
      spatialDirty = true;

      try {
        // The kind sees the request as the manager resolved it (a boss is always instant).
        actor.behavior.onSpawn({ instant, hpMul: extra, summoned: actor.summoned });
      } catch (error) {
        // Nothing of it was ever seen: the slot goes without a death and without events.
        actor.broken = true;
        report(actor, error);
        despawn(actor);
        return null;
      }
      if (!actor.inScene || actor.id !== id) return null;

      if (instant) land(actor);
      else beginArrival(actor);

      if (actor.isBoss) bossActor = actor;
      spawnedPayload.enemy = actor;
      ctx.events.emit('enemy:spawned', spawnedPayload);
      if (actor.isBoss && actor.inScene && actor.id === id) {
        ctx.events.emit('boss:spawned', { boss: actor as BossHandle });
      }
      return actor;
    },

    list: live,
    get aliveCount(): number {
      return aliveTotal;
    },
    get waveCount(): number {
      return aliveWave;
    },
    countOf(type: EnemyType): number {
      return aliveByType[type] ?? 0;
    },
    get(id: number): EnemyHandle | undefined {
      return byId.get(id);
    },

    nearest(pos: Vec3Like, maxDist: number): EnemyHandle | null {
      let best: ManagedActor | null = null;
      let bestSq = maxDist * maxDist;
      for (let i = 0; i < live.length; i++) {
        const actor = live[i] as ManagedActor;
        if (!actor.alive || actor.spawning) continue;
        const a = actor.aimPoint;
        const dx = a.x - pos.x;
        const dy = a.y - pos.y;
        const dz = a.z - pos.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d <= bestSq) {
          bestSq = d;
          best = actor;
        }
      }
      return best;
    },

    queryRadius(center: Vec3Like, radius: number, out: EnemyHandle[]): number {
      // Written by index and cut to size afterwards: a caller's reused array keeps its storage.
      let count = 0;
      const r2 = radius * radius;
      for (let i = 0; i < live.length; i++) {
        const actor = live[i] as ManagedActor;
        if (!actor.alive || actor.spawning) continue;
        const a = actor.aimPoint;
        const dx = a.x - center.x;
        const dy = a.y - center.y;
        const dz = a.z - center.z;
        if (dx * dx + dy * dy + dz * dz <= r2) out[count++] = actor;
      }
      if (out.length !== count) out.length = count;
      return count;
    },

    kill(enemyId: number, opts: EnemyKillOptions = NO_KILL_OPTIONS): boolean {
      const actor = byId.get(enemyId);
      if (!actor || !actor.alive || actor.dying) return false;
      worldKill(actor, opts.silent === true);
      return true;
    },

    killAll(silent = false): number {
      let count = 0;
      // Over a snapshot with ids: deaths remove entries, and listeners may kill or spawn others.
      sweepCount = 0;
      for (let i = 0; i < live.length; i++) {
        const actor = live[i] as ManagedActor;
        sweep[sweepCount] = actor;
        sweepIds[sweepCount] = actor.id;
        sweepCount++;
      }
      for (let i = 0; i < sweepCount; i++) {
        const actor = sweep[i] as ManagedActor;
        if (!actor.inScene || actor.id !== sweepIds[i] || !actor.alive) continue;
        worldKill(actor, silent);
        count++;
      }
      if (silent) {
        // Corpses (also those of earlier, staged deaths) are freed at once.
        for (let i = live.length - 1; i >= 0; i--) {
          const actor = live[i] as ManagedActor | undefined;
          if (actor && !actor.alive) despawn(actor);
        }
        if (live.length === 0) timers.cleanupLeft = 0;
      }
      sweepCount = 0;
      return count;
    },

    get boss(): BossHandle | null {
      return bossActor as BossHandle | null;
    },

    setBossPhase(enemyId: number, phase: number): void {
      const actor = byId.get(enemyId);
      if (!actor || !actor.isBoss || !Number.isFinite(phase)) return;
      const next = clamp(Math.round(phase), 1, Math.max(1, actor.phaseCount));
      if (next === actor.phase) return;
      const prev = actor.phase;
      actor.phase = next;
      ctx.events.emit('boss:phase', { boss: actor as BossHandle, phase: next, prev });
    },

    get canAttack(): boolean {
      return canAttackNow();
    },

    hasLineOfSight(enemyId: number): boolean {
      const actor = byId.get(enemyId);
      if (!actor || !actor.alive || actor.spawning) return false;
      if (!actor.losValid || timers.clock >= actor.losNext) {
        // The first answer is immediate; refreshes of enemies that arrived together drift apart.
        actor.losNext = timers.clock + LOS_INTERVAL_SECONDS * (actor.losValid ? 1 : 1 + ((actor.id * 7) % 10) / 10);
        actor.losValid = true;
        actor.los = ctx.collision.lineOfSight(actor.aimPoint, ctx.player.center, COL.SIGHT);
      }
      return actor.los;
    },

    tryAcquireAttackToken(enemyId: number, weight?: number): boolean {
      const actor = byId.get(enemyId);
      if (!actor || !actor.alive || actor.spawning) return false;
      if (tokens.holds(enemyId)) return true;
      const cost = weight ?? actor.def.tokenCost;
      if (!(cost > 0)) return true;
      if (actor.stun > 0 || !canAttackNow()) return false;
      const budget = ctx.mods.attackTokens;
      return tokens.tryAcquire(enemyId, cost, budget >= 1 ? budget : 1, timers.clock);
    },

    releaseAttackToken(enemyId: number): void {
      tokens.release(enemyId);
    },

    get tokensInUse(): number {
      return tokens.inUse;
    },

    separation(enemy: EnemyHandle, radius: number, out: THREE.Vector3): THREE.Vector3 {
      out.set(0, 0, 0);
      const actor = byId.get(enemy.id);
      if (!actor || !(radius > 0)) return out;
      if (spatialDirty) {
        spatial.rebuild(live, live.length);
        spatialDirty = false;
      }
      spatial.push(actor, radius, pushOut);
      return out.set(pushOut.x, 0, pushOut.z);
    },

    moveGround(actor: EnemyActor, desiredVelocity: Vec3Like, dt: number): void {
      if (spatialDirty) {
        spatial.rebuild(live, live.length);
        spatialDirty = false;
      }
      integrators.moveGround(actor as ManagedActor, desiredVelocity, dt);
    },

    moveFlying(actor: EnemyActor, desiredVelocity: Vec3Like, dt: number, minAltitude: number): void {
      if (spatialDirty) {
        spatial.rebuild(live, live.length);
        spatialDirty = false;
      }
      integrators.moveFlying(actor as ManagedActor, desiredVelocity, dt, minAltitude);
    },

    init(): void {
      if (initialised) return;
      initialised = true;
      ctx.scene.add(root);
      for (const kind of ENEMY_KINDS) system.registerKind(kind);
      // Every type stays spawnable while its real kind is not written yet.
      for (const type of ENEMY_TYPES) if (!kinds.has(type)) system.registerKind(placeholderKind(type));
      for (const type of ENEMY_TYPES) {
        const pool = pools.get(type) as ManagedActor[];
        let first = createSlot(kinds.get(type) as EnemyKind);
        if (!first) {
          // A kind that cannot even be built must not take its waves with it: the gray box stands in.
          system.registerKind(placeholderKind(type));
          first = createSlot(kinds.get(type) as EnemyKind);
        }
        if (!first) continue;
        pool.push(first);
        // One hidden actor per kind is compiled against the scene's lights and fog before the first fight.
        ctx.render.warm(first.root);
        for (let i = 1; i < PREWARM[type]; i++) {
          const slot = createSlot(kinds.get(type) as EnemyKind);
          if (!slot) break;
          pool.push(slot);
        }
      }
    },

    reset(): void {
      epoch++;
      for (let i = live.length - 1; i >= 0; i--) {
        const actor = live[i] as ManagedActor | undefined;
        if (actor) despawn(actor);
      }
      live.length = 0;
      byId.clear();
      tokens.releaseAll();
      orderCount = 0;
      sweepCount = 0;
      bossActor = null;
      aliveTotal = 0;
      aliveWave = 0;
      for (const type of ENEMY_TYPES) aliveByType[type] = 0;
      timers.clock = 0;
      attacking = false;
      spatialDirty = true;
      timers.lastFlashAt = -Infinity;
      timers.cleanupLeft = 0;
      cleanupTotal = 0;
      cleanupDone = 0;
    },

    update(dt: number): void {
      const startedIn = epoch;
      const step = dt > 0 && Number.isFinite(dt) ? dt : 0;
      const playerDt = ctx.time.playerDt > 0 ? ctx.time.playerDt : 0;
      timers.clock += step;

      // The shared flow field follows the player (the grid only recomputes when his cell changed).
      if (ctx.game.mode === 'playing' && ctx.player.alive) ctx.nav.updateFlowField(ctx.player.position);

      let can = canAttackNow();
      if (attacking && !can) standDown();
      attacking = can;

      spatial.rebuild(live, live.length);
      spatialDirty = false;

      orderCount = 0;
      for (let i = 0; i < live.length; i++) {
        const actor = live[i] as ManagedActor;
        order[orderCount] = actor;
        orderIds[orderCount] = actor.id;
        orderCount++;
      }
      const decay = Math.exp(-KNOCK_DECAY * step);

      for (let i = 0; i < orderCount; i++) {
        const actor = order[i] as ManagedActor;
        const id = orderIds[i] as number;
        // Gone (or gone and already reused for another spawn) since the snapshot was taken.
        if (!actor.inScene || actor.id !== id) continue;

        if (actor.dying) {
          // Corpse time runs on the player clock: slow motion staged by the kind does not stretch it.
          actor.corpse -= playerDt;
          if (actor.behavior.updateDying && !actor.broken) {
            try {
              actor.behavior.updateDying(step, playerDt);
            } catch (error) {
              removeBroken(actor, error);
            }
          }
          if (epoch !== startedIn) return;
          if (actor.inScene && actor.id === id && (actor.corpse <= 0 || !isFiniteVec3(actor.position))) despawn(actor);
          continue;
        }
        if (!actor.alive) {
          despawn(actor);
          continue;
        }
        if (actor.spawning) {
          actor.arrival -= step;
          if (actor.arrival <= 0) strike(actor);
          continue;
        }

        actor.age += step;
        if (actor.stun > 0) actor.stun = actor.stun > step ? actor.stun - step : 0;
        const knock = actor.knock;
        knock.x *= decay;
        knock.y *= decay;
        knock.z *= decay;
        refreshZone(actor);

        // Another machine may have killed the player a moment ago, in this very substep.
        can = canAttackNow();
        if (attacking && !can) standDown();
        attacking = can;
        try {
          if (can) actor.behavior.update(step);
          else actor.behavior.animate(step);
        } catch (error) {
          removeBroken(actor, error);
        }
        if (epoch !== startedIn) return;
        if (actor.inScene && actor.id === id && actor.alive) cull(actor);
        if (epoch !== startedIn) return;
      }
      orderCount = 0;

      if (timers.cleanupLeft > 0) runCleanup(playerDt);
      tokens.expire(timers.clock, TOKEN_TIMEOUT_SECONDS);
    },

    dispose(): void {
      system.reset();
      ctx.scene.remove(root);
      for (const pool of pools.values()) {
        for (const actor of pool) {
          root.remove(actor.root);
          disposeObject(actor.root);
        }
        pool.length = 0;
      }
      root.clear();
      pools.clear();
      kinds.clear();
      initialised = false;
    },
  };
  return system;
}
