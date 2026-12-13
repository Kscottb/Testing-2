/**
 * Test support for the enemy suites: a GameContext made of the REAL collision world, nav grid, event
 * bus and rng around the real enemy manager, with recording stand-ins for combat, fx, audio, render,
 * world and player — no DOM, no WebGL. Nothing in the game imports this file.
 */
import * as THREE from 'three';
import { createEventBus } from '../core/events';
import { clearDamageInfo, clearDamageResult, makeDamageInfo, makeDamageResult, makeHitSphere, makeModifiers } from '../core/make';
import { createRng } from '../core/rng';
import type {
  Aabb,
  BeamHandle,
  BoxDesc,
  CollisionWorld,
  DamageInfo,
  DamageResult,
  EnemyActor,
  EnemyBehavior,
  EnemyKind,
  EnemySpawnOptions,
  EnemySystem,
  EnemyType,
  ExplosionOptions,
  Faction,
  GameContext,
  GameMode,
  HitTarget,
  LoopHandle,
  Modifiers,
  NavGrid,
  ProjectileOptions,
  TelegraphHandle,
  Vec3Like,
} from '../core/types';
import { createNavGrid } from '../nav';
import { createCollisionWorld } from '../physics';
import type { ManagedActor } from './actor';
import { createEnemySystem } from './index';

export interface RigSound {
  id: string;
  owner: number;
  volume: number;
  pitch: number;
  x: number;
  y: number;
  z: number;
}

export interface RigFx {
  id: string;
  x: number;
  y: number;
  z: number;
  scale: number | undefined;
  charge: number | undefined;
}

export interface RigTelegraph {
  kind: string;
  owner: number;
  radius: number;
  seconds: number;
  x: number;
  y: number;
  z: number;
  active: boolean;
  progress: number;
}

export interface RigLoop {
  id: string;
  owner: number;
  active: boolean;
}

export interface RigBeam {
  kind: string;
  owner: number;
  /** 0 = persistent until stopped. */
  seconds: number;
  color: number | undefined;
  from: THREE.Vector3;
  to: THREE.Vector3;
  intensity: number;
  active: boolean;
}

export interface RigShake {
  x: number;
  y: number;
  z: number;
  trauma: number;
  radius: number;
}

export interface RigDecal {
  kind: string;
  x: number;
  y: number;
  z: number;
  boxId: number;
}

export interface RigExplosion {
  x: number;
  y: number;
  z: number;
  radius: number;
  damage: number;
  faction: Faction;
  ownerId: number;
  friendlyFire: boolean;
  creditPlayer: boolean;
  weapon: string | null;
}

export interface RigProjectile {
  kind: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  faction: Faction;
  ownerId: number;
  damage: number;
  gravity: number;
  splashRadius: number;
  splashDamage: number;
  landingTelegraph: number;
}

export interface RigEvent {
  name: string;
  id: number;
  type?: EnemyType;
  byPlayer?: boolean;
  score?: number;
  crit?: boolean;
  silent?: boolean;
  weapon?: string | null;
  dying?: boolean;
  alive?: boolean;
  phase?: number;
  prev?: number;
  sequenceSeconds?: number;
  dealt?: number;
}

export interface RigOptions {
  /** Extra static boxes on top of the floor (walls, crates). */
  boxes?: BoxDesc[];
  /** Where the nav grid starts flooding from (default: under the player's start, x = z = 0.5). */
  seed?: Vec3Like;
  /** Kinds registered after init(), replacing the real / placeholder kind of their type. */
  kinds?: EnemyKind[];
  /** Queued explosions are resolved against the registered targets at the end of each step (default true). */
  resolveExplosions?: boolean;
  /**
   * false: effects, sounds, bolts and events are swallowed instead of recorded, so that the stand-ins
   * allocate nothing per call (heap measurements of the manager and the kinds). Default true.
   */
  record?: boolean;
}

export interface EnemyRig {
  ctx: GameContext;
  enemies: EnemySystem;
  collision: CollisionWorld;
  nav: NavGrid;
  mods: Modifiers;
  bounds: Aabb;
  world: { killY: number };
  /** `scale` multiplies the world dt of step(), `playerScale` the player-clock dt. */
  time: { dt: number; playerDt: number; unscaledDt: number; elapsed: number; now: number; scale: number; playerScale: number };
  game: { mode: GameMode; errors: { source: string; message: string }[] };
  debug: { freezeAi: boolean };
  player: {
    position: THREE.Vector3;
    center: THREE.Vector3;
    velocity: THREE.Vector3;
    alive: boolean;
    /** Standing on something (ctx.player.grounded). */
    grounded: boolean;
    hp: number;
    targetId: number;
    /** Copies of every hit that reached the player. */
    taken: DamageInfo[];
    /** Called at the end of each hit (lets a test kill the player in the middle of a substep). */
    onHit: ((info: DamageInfo) => void) | null;
    /** Every ctx.player.addShakeAt call. */
    shakes: RigShake[];
  };
  fx: {
    spawns: RigFx[];
    telegraphs: RigTelegraph[];
    bolts: { fromY: number; x: number; y: number; z: number; light: boolean }[];
    /** Every fx.beam call: persistent ones stay `active` until stopped or cancelled by owner. */
    beams: RigBeam[];
    decals: RigDecal[];
    lights: number;
    cancelled: number[];
  };
  audio: { sounds: RigSound[]; loops: RigLoop[]; stopped: number[]; unlocked: boolean };
  render: { flashes: number[]; warmed: number };
  combat: {
    targets: Map<number, HitTarget>;
    explosions: RigExplosion[];
    projectiles: RigProjectile[];
    cleared: (Faction | 'all')[];
  };
  /** 'enemy:*' and 'boss:*' events in the order they were emitted. */
  events: RigEvent[];
  /** Event names plus 'combat:clearProjectiles' in call order (the boss-death order). */
  order: string[];
  /** Spawn through the manager; null when it refused. */
  spawn(type: EnemyType, x: number, z: number, opts?: EnemySpawnOptions, y?: number): ManagedActor | null;
  /** Deal damage through combat.applyDamage (a player bullet unless overridden); returns a copy of the result. */
  hit(id: number, amount: number, over?: Partial<DamageInfo>): DamageResult;
  /** One substep of `seconds` real time: update the manager, then resolve queued explosions. */
  step(seconds?: number): void;
  /** step() repeatedly for `seconds`. */
  run(seconds: number, stepSeconds?: number): void;
  /** step() until `predicate` holds (true) or `seconds` passed (false). */
  until(predicate: () => boolean, seconds: number, stepSeconds?: number): boolean;
  count(name: string, id?: number): number;
  sounds(prefix?: string): string[];
  fxIds(prefix?: string): string[];
}

/** The test world is 'deck' west of this X and 'refinery' east of it (two rectangles, as in the game). */
export const ZONE_SPLIT_X = 24;

/** The floor of the test world: top at y = 0, 80 x 80 m. */
const FLOOR: BoxDesc = { minX: -40, minY: -1, minZ: -40, maxX: 40, maxY: 0, maxZ: 40 };

export function createEnemyRig(options: RigOptions = {}): EnemyRig {
  const collision = createCollisionWorld();
  collision.addBox(FLOOR);
  for (const box of options.boxes ?? []) collision.addBox(box);
  collision.finalize();
  const bounds: Aabb = { minX: -40, minY: -4, minZ: -40, maxX: 40, maxY: 40, maxZ: 40 };
  const nav = createNavGrid();
  nav.build(collision, {
    bounds,
    cellSize: 1,
    zones: [{ id: 'deck', aabb: bounds }],
    blocked: [],
    ignoreTags: [],
    closedRegions: [],
    seeds: [options.seed ?? { x: 0.5, y: 0, z: 0.5 }],
    maxStep: 0.75,
    agentHeight: 1.6,
    agentRadius: 0.4,
  });

  const record = options.record !== false;
  let nextId = 100;
  const time: EnemyRig['time'] = { dt: 0, playerDt: 0, unscaledDt: 0, elapsed: 0, now: 0, scale: 1, playerScale: 1 };
  const game: EnemyRig['game'] = { mode: 'playing', errors: [] };
  const debug = { god: false, infiniteAmmo: false, freezeAi: false, freeCamera: false, hideUi: false, bot: false };
  const mods = makeModifiers();
  const fx: EnemyRig['fx'] = { spawns: [], telegraphs: [], bolts: [], beams: [], decals: [], lights: 0, cancelled: [] };
  const audio: EnemyRig['audio'] = { sounds: [], loops: [], stopped: [], unlocked: true };
  const render: EnemyRig['render'] = { flashes: [], warmed: 0 };
  const combat: EnemyRig['combat'] = { targets: new Map(), explosions: [], projectiles: [], cleared: [] };
  const events: RigEvent[] = [];
  const order: string[] = [];
  const bus = createEventBus();
  const world = { killY: -12 };
  const zones = [
    { id: 'deck', aabb: { ...bounds, maxX: ZONE_SPLIT_X } },
    { id: 'refinery', aabb: { ...bounds, minX: ZONE_SPLIT_X } },
  ];

  const player: EnemyRig['player'] = {
    position: new THREE.Vector3(0.5, 0, 0.5),
    center: new THREE.Vector3(0.5, 0.9, 0.5),
    velocity: new THREE.Vector3(),
    alive: true,
    grounded: true,
    hp: 1000,
    targetId: 1,
    taken: [],
    onHit: null,
    shakes: [],
  };
  const playerResult = makeDamageResult();
  const playerTarget: HitTarget = {
    id: player.targetId,
    faction: 'player',
    alive: true,
    center: player.center,
    boundRadius: 0.9,
    spheres: [makeHitSphere(0.9)],
    enemy: null,
    takeDamage(info: DamageInfo): DamageResult {
      clearDamageResult(playerResult, info.part);
      if (!player.alive || game.mode !== 'playing') {
        playerResult.absorbed = true;
        return playerResult;
      }
      player.hp -= info.amount;
      playerResult.dealt = playerResult.healthDamage = info.amount;
      if (record) {
        const copy = makeDamageInfo();
        Object.assign(copy, info, { point: info.point.clone(), dir: info.dir.clone() });
        player.taken.push(copy);
        player.onHit?.(copy);
      }
      return playerResult;
    },
  };
  combat.targets.set(playerTarget.id, playerTarget);

  const nothing = makeDamageResult();
  const queue: ExplosionOptions[] = [];
  const blastInfo = makeDamageInfo();

  const fakeCombat = {
    register(target: HitTarget): void {
      combat.targets.set(target.id, target);
    },
    unregister(id: number): void {
      combat.targets.delete(id);
    },
    getTarget: (id: number) => combat.targets.get(id),
    applyDamage(target: HitTarget | number, info: DamageInfo): DamageResult {
      const t = typeof target === 'number' ? combat.targets.get(target) : target;
      if (!t || !t.alive || combat.targets.get(t.id) !== t) return clearDamageResult(nothing, info.part);
      return t.takeDamage(info);
    },
    explode(opts: ExplosionOptions): void {
      const copy = { ...opts, position: { x: opts.position.x, y: opts.position.y, z: opts.position.z } };
      queue.push(copy);
      combat.explosions.push({
        x: opts.position.x,
        y: opts.position.y,
        z: opts.position.z,
        radius: opts.radius,
        damage: opts.damage,
        faction: opts.faction,
        ownerId: opts.ownerId ?? 0,
        friendlyFire: opts.friendlyFire === true,
        creditPlayer: opts.creditPlayer === true,
        weapon: opts.weapon ?? null,
      });
    },
    spawnProjectile(opts: ProjectileOptions): number {
      if (record) combat.projectiles.push({
        kind: opts.kind,
        x: opts.position.x,
        y: opts.position.y,
        z: opts.position.z,
        vx: opts.velocity.x,
        vy: opts.velocity.y,
        vz: opts.velocity.z,
        faction: opts.faction,
        ownerId: opts.ownerId,
        damage: opts.damage,
        gravity: opts.gravity ?? 0,
        splashRadius: opts.splashRadius ?? 0,
        splashDamage: opts.splashDamage ?? opts.damage,
        landingTelegraph: opts.landingTelegraph ?? 0,
      });
      return ++nextId;
    },
    clearProjectiles(faction?: Faction): void {
      combat.cleared.push(faction ?? 'all');
      order.push('combat:clearProjectiles');
    },
    removeProjectile: () => false,
    projectileCount: 0,
  };

  /** The damage rule of CombatSystem.explode, applied to whatever is registered (FIFO, chains included). */
  const resolveExplosions = (): void => {
    for (let n = 0; n < queue.length && n < 64; n++) {
      const blast = queue[n] as ExplosionOptions;
      for (const target of [...combat.targets.values()]) {
        if (!target.alive || combat.targets.get(target.id) !== target) continue;
        if (target.id === blast.ownerId && blast.faction === 'enemy') continue;
        if (blast.faction === 'enemy' && target.faction === 'enemy' && !blast.friendlyFire) continue;
        const dx = target.center.x - blast.position.x;
        const dy = target.center.y - blast.position.y;
        const dz = target.center.z - blast.position.z;
        const d = Math.max(0, Math.hypot(dx, dy, dz) - target.boundRadius);
        if (d > blast.radius) continue;
        if (blast.lineOfSight !== false && !collision.lineOfSight(blast.position, target.center)) continue;
        const k = d / blast.radius;
        clearDamageInfo(blastInfo);
        blastInfo.amount = blast.damage * (1 - k * (1 - (blast.edgeFalloff ?? 0.2)));
        blastInfo.type = blast.type ?? 'explosion';
        blastInfo.faction = blast.faction;
        blastInfo.sourceId = blast.ownerId ?? 0;
        blastInfo.weapon = blast.weapon ?? null;
        blastInfo.splash = true;
        blastInfo.creditPlayer = blast.creditPlayer === true;
        blastInfo.knockback = (blast.knockback ?? 6) * (1 - k * 0.8);
        blastInfo.dir.set(dx, dy, dz);
        if (blastInfo.dir.lengthSq() > 0) blastInfo.dir.normalize();
        blastInfo.point.copy(target.center);
        target.takeDamage(blastInfo);
      }
    }
    queue.length = 0;
  };

  const deadLoop: LoopHandle = { active: false, setPosition() {}, setVolume() {}, setPitch() {}, stop() {} };
  const deadTelegraph: TelegraphHandle = { active: false, setPosition() {}, setRadius() {}, setProgress() {}, cancel() {} };
  const deadBeam: BeamHandle = { active: false, set() {}, setIntensity() {}, setColor() {}, stop() {} };

  const fakeFx = {
    spawn(id: string, p: Vec3Like, o?: { scale?: number; charge?: number }): void {
      if (record) fx.spawns.push({ id, x: p.x, y: p.y, z: p.z, scale: o?.scale, charge: o?.charge });
    },
    telegraph(o: { kind: string; position: Vec3Like; radius: number; seconds: number; owner?: number }): TelegraphHandle {
      if (!record) return deadTelegraph;
      const entry: RigTelegraph = {
        kind: o.kind,
        owner: o.owner ?? 0,
        radius: o.radius,
        seconds: o.seconds,
        x: o.position.x,
        y: o.position.y,
        z: o.position.z,
        active: true,
        progress: 0,
      };
      fx.telegraphs.push(entry);
      return {
        get active(): boolean {
          return entry.active;
        },
        setPosition(p: Vec3Like): void {
          if (!entry.active) return;
          entry.x = p.x;
          entry.y = p.y;
          entry.z = p.z;
        },
        setRadius(r: number): void {
          if (entry.active) entry.radius = r;
        },
        setProgress(v: number): void {
          if (entry.active) entry.progress = v;
        },
        cancel(): void {
          entry.active = false;
        },
      };
    },
    lightningBolt(from: Vec3Like, to: Vec3Like, o?: { light?: boolean }): void {
      if (record) fx.bolts.push({ fromY: from.y, x: to.x, y: to.y, z: to.z, light: o?.light !== false });
    },
    lightFlash(): void {
      fx.lights++;
    },
    beam(from: Vec3Like, to: Vec3Like, o: { kind: string; color?: number; seconds?: number; owner?: number }): BeamHandle {
      if (!record) return deadBeam;
      const seconds = o.seconds ?? 0.12;
      const entry: RigBeam = {
        kind: o.kind,
        owner: o.owner ?? 0,
        seconds,
        color: o.color,
        from: new THREE.Vector3(from.x, from.y, from.z),
        to: new THREE.Vector3(to.x, to.y, to.z),
        intensity: 1,
        // A one-shot beam fades by itself: only a persistent one is a live handle.
        active: seconds === 0,
      };
      fx.beams.push(entry);
      return {
        get active(): boolean {
          return entry.active;
        },
        set(a: Vec3Like, b: Vec3Like): void {
          if (!entry.active) return;
          entry.from.set(a.x, a.y, a.z);
          entry.to.set(b.x, b.y, b.z);
        },
        setIntensity(value: number): void {
          if (entry.active) entry.intensity = value;
        },
        setColor(color: number): void {
          if (entry.active) entry.color = color;
        },
        stop(): void {
          entry.active = false;
        },
      };
    },
    cancelOwner(id: number): void {
      if (record) fx.cancelled.push(id);
      for (const t of fx.telegraphs) if (t.owner === id) t.active = false;
      for (const b of fx.beams) if (b.owner === id) b.active = false;
    },
    decal(kind: string, p: Vec3Like, _normal?: Vec3Like, _size?: number, boxId?: number): void {
      if (record) fx.decals.push({ kind, x: p.x, y: p.y, z: p.z, boxId: boxId ?? -1 });
    },
    tracer(): void {},
    damageNumber(): void {},
  };

  const fakeAudio = {
    get unlocked(): boolean {
      return audio.unlocked;
    },
    play(id: string, o?: { owner?: number; volume?: number; pitch?: number }): void {
      if (record) audio.sounds.push({ id, owner: o?.owner ?? 0, volume: o?.volume ?? 1, pitch: o?.pitch ?? 1, x: 0, y: 0, z: 0 });
    },
    playAt(id: string, p: Vec3Like, o?: { owner?: number; volume?: number; pitch?: number }): void {
      if (record) audio.sounds.push({ id, owner: o?.owner ?? 0, volume: o?.volume ?? 1, pitch: o?.pitch ?? 1, x: p.x, y: p.y, z: p.z });
    },
    loop(id: string, o?: { owner?: number }): LoopHandle {
      if (!audio.unlocked || !record) return deadLoop;
      const entry: RigLoop = { id, owner: o?.owner ?? 0, active: true };
      audio.loops.push(entry);
      return {
        get active(): boolean {
          return entry.active;
        },
        setPosition(): void {},
        setVolume(): void {},
        setPitch(): void {},
        stop(): void {
          entry.active = false;
        },
      };
    },
    stopOwner(id: number): void {
      if (record) audio.stopped.push(id);
      for (const l of audio.loops) if (l.owner === id) l.active = false;
    },
  };

  const ctx = {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    events: bus,
    time,
    mods,
    rng: createRng(1234),
    cosmeticRng: createRng(99),
    debug,
    testMode: true,
    nextId: () => ++nextId,
    game: {
      get mode(): GameMode {
        return game.mode;
      },
      reportError(source: string, error: unknown): void {
        game.errors.push({ source, message: error instanceof Error ? error.message : String(error) });
      },
    },
    collision,
    nav,
    world: {
      bounds,
      get killY(): number {
        return world.killY;
      },
      zones,
      zoneAt: (x: number, z: number) =>
        x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ ? null : x < ZONE_SPLIT_X ? 'deck' : 'refinery',
      groundHeightAt: (x: number, z: number, maxY?: number) => collision.groundHeight(x, z, maxY ?? 100, 0xffff),
    },
    render: {
      warm(): void {
        render.warmed++;
      },
      lightningFlash(intensity: number): void {
        if (record) render.flashes.push(intensity);
      },
    },
    player: {
      position: player.position,
      center: player.center,
      eye: player.center,
      velocity: player.velocity,
      halfWidth: 0.35,
      height: 1.8,
      get alive(): boolean {
        return player.alive;
      },
      get grounded(): boolean {
        return player.grounded;
      },
      addShakeAt(p: Vec3Like, trauma: number, radius: number): void {
        if (record) player.shakes.push({ x: p.x, y: p.y, z: p.z, trauma, radius });
      },
      get targetId(): number {
        return player.targetId;
      },
    },
    combat: fakeCombat,
    fx: fakeFx,
    audio: fakeAudio,
  } as unknown as GameContext;

  const enemies = createEnemySystem(ctx);
  ctx.enemies = enemies;

  if (record) {
    bus.on('enemy:spawned', (e) => {
      order.push('enemy:spawned');
      events.push({ name: 'enemy:spawned', id: e.enemy.id, type: e.enemy.type });
    });
    bus.on('enemy:damaged', (e) => {
      order.push('enemy:damaged');
      events.push({ name: 'enemy:damaged', id: e.enemy.id, dealt: e.result.dealt });
    });
    bus.on('enemy:killed', (e) => {
      order.push('enemy:killed');
      events.push({
        name: 'enemy:killed',
        id: e.enemy.id,
        type: e.type,
        byPlayer: e.byPlayer,
        score: e.score,
        crit: e.crit,
        silent: e.info.silent,
        weapon: e.weapon,
        dying: e.enemy.dying,
        alive: e.enemy.alive,
      });
    });
    bus.on('boss:spawned', (e) => {
      order.push('boss:spawned');
      events.push({ name: 'boss:spawned', id: e.boss.id });
    });
    bus.on('boss:phase', (e) => {
      order.push('boss:phase');
      events.push({ name: 'boss:phase', id: e.boss.id, phase: e.phase, prev: e.prev });
    });
    bus.on('boss:defeated', (e) => {
      order.push('boss:defeated');
      events.push({ name: 'boss:defeated', id: e.boss.id, sequenceSeconds: e.sequenceSeconds });
    });
  }

  enemies.init();
  for (const kind of options.kinds ?? []) enemies.registerKind(kind);

  const info = makeDamageInfo();
  const rig: EnemyRig = {
    ctx,
    enemies,
    collision,
    nav,
    mods,
    bounds,
    world,
    time,
    game,
    debug,
    player,
    fx,
    audio,
    render,
    combat,
    events,
    order,
    spawn(type, x, z, opts, y = 0) {
      return enemies.spawn(type, { x, y, z }, opts) as ManagedActor | null;
    },
    hit(id, amount, over) {
      clearDamageInfo(info);
      info.amount = amount;
      info.type = 'bullet';
      info.faction = 'player';
      info.sourceId = player.targetId;
      info.weapon = 'vector';
      if (over) {
        const { point, dir, ...rest } = over;
        Object.assign(info, rest);
        if (point) info.point.copy(point);
        if (dir) info.dir.copy(dir);
      }
      return { ...fakeCombat.applyDamage(id, info) };
    },
    step(seconds = 1 / 60) {
      time.unscaledDt = seconds;
      time.dt = seconds * time.scale;
      time.playerDt = seconds * time.playerScale;
      time.elapsed += seconds;
      time.now += time.dt;
      player.center.set(player.position.x, player.position.y + 0.9, player.position.z);
      playerTarget.alive = player.alive;
      enemies.update(time.dt);
      if (options.resolveExplosions !== false) resolveExplosions();
    },
    run(seconds, stepSeconds = 1 / 60) {
      for (let t = 0; t < seconds - 1e-9; t += stepSeconds) rig.step(stepSeconds);
    },
    until(predicate, seconds, stepSeconds = 1 / 60) {
      for (let t = 0; t < seconds; t += stepSeconds) {
        if (predicate()) return true;
        rig.step(stepSeconds);
      }
      return predicate();
    },
    count(name, id) {
      return events.filter((e) => e.name === name && (id === undefined || e.id === id)).length;
    },
    sounds(prefix = '') {
      return audio.sounds.map((s) => s.id).filter((id) => id.startsWith(prefix));
    },
    fxIds(prefix = '') {
      return fx.spawns.map((s) => s.id).filter((id) => id.startsWith(prefix));
    },
  };
  return rig;
}

export interface ScriptedKind extends EnemyKind {
  /** Behaviour method calls of every actor of this kind, in order: "<method>:<actor id>". */
  calls: string[];
  /** The live actors' kind-side views, by id (filled at onSpawn). */
  actors: Map<number, EnemyActor>;
}

/**
 * A minimal kind for manager tests: one hit sphere, no AI. `hooks` replace or extend single behaviour
 * methods (they run after the recording); `corpse` is what onKilled returns.
 */
export function scriptedKind(
  type: EnemyType,
  hooks: Partial<EnemyBehavior> & { corpse?: number; spheres?: 'body+weak+armor+shield'; onCreate?(actor: EnemyActor): void } = {},
): ScriptedKind {
  const kind: ScriptedKind = {
    type,
    calls: [],
    actors: new Map(),
    create(_ctx: GameContext, actor: EnemyActor): EnemyBehavior {
      hooks.onCreate?.(actor);
      actor.root.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial()));
      actor.spheres.push(makeHitSphere(0.5, 'body'));
      if (hooks.spheres) actor.spheres.push(makeHitSphere(0.2, 'weak'), makeHitSphere(0.2, 'armor'), makeHitSphere(0.2, 'shield'));
      const place = (): void => {
        actor.aimPoint.set(actor.position.x, actor.position.y + 0.5, actor.position.z);
        for (const sphere of actor.spheres) sphere.center.copy(actor.aimPoint);
        actor.root.position.copy(actor.position);
      };
      const note = (method: string): void => {
        kind.calls.push(`${method}:${actor.id}`);
      };
      const behavior: EnemyBehavior = {
        onSpawn(opts): void {
          note('onSpawn');
          kind.actors.set(actor.id, actor);
          place();
          hooks.onSpawn?.(opts);
        },
        update(dt): void {
          note('update');
          hooks.update?.(dt);
          place();
        },
        animate(dt): void {
          note('animate');
          hooks.animate?.(dt);
          place();
        },
        onKilled(killInfo): number | void {
          note('onKilled');
          const own = hooks.onKilled?.(killInfo);
          return typeof own === 'number' ? own : hooks.corpse;
        },
        updateDying(dt, playerDt): void {
          note('updateDying');
          hooks.updateDying?.(dt, playerDt);
        },
        onDespawn(): void {
          note('onDespawn');
          hooks.onDespawn?.();
        },
      };
      if (hooks.filterDamage) {
        const filter = hooks.filterDamage;
        behavior.filterDamage = (i, base, result) => {
          note('filterDamage');
          return filter(i, base, result);
        };
      }
      behavior.onDamaged = (i, result) => {
        note('onDamaged');
        hooks.onDamaged?.(i, result);
      };
      return behavior;
    },
  };
  return kind;
}
