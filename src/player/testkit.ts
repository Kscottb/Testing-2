/**
 * Test rig for the player (vitest, node): the real player system on a real CollisionWorld, event bus and
 * clock, with recording stand-ins for input, fx, audio, render, combat, enemies and the director.
 */
import * as THREE from 'three';
import { createEventBus } from '../core/events';
import { makeDamageInfo, makeDamageResult, makeModifiers } from '../core/make';
import { createRng } from '../core/rng';
import { createTime } from '../core/time';
import type { TimeCore } from '../core/time';
import type {
  BoxDesc,
  CollisionWorld,
  DamageInfo,
  DamageResult,
  EnemyHandle,
  EventMap,
  EventName,
  GameContext,
  GameMode,
  HitTarget,
  InputAction,
  LookDelta,
  LoopHandle,
  Modifiers,
  PlayerSystem,
  PostFxParams,
  SettingsData,
  Vec3Like,
} from '../core/types';
import { createCollisionWorld } from '../physics';
import { createPlayerSystem } from './index';

export interface FxRecord {
  id: string;
  x: number;
  y: number;
  z: number;
  clock: string;
  scale: number;
}

export interface SoundRecord {
  id: string;
  volume: number;
  priority: number;
}

export interface LoopRecord {
  id: string;
  active: boolean;
  volume: number;
}

export interface EventRecord {
  name: EventName;
  payload: Record<string, unknown>;
}

export interface PlayerRig {
  ctx: GameContext;
  player: PlayerSystem;
  collision: CollisionWorld;
  time: TimeCore;
  mods: Modifiers;
  post: PostFxParams;
  settings: SettingsData;
  game: { mode: GameMode };
  debug: GameContext['debug'];
  start: { position: THREE.Vector3; yaw: number };
  input: {
    moveX: number;
    moveY: number;
    aimAssist: boolean;
    /** Held actions. */
    down: Set<InputAction>;
    rumbles: { strength: number; seconds: number }[];
    lookCalls: number;
  };
  fx: FxRecord[];
  sounds: SoundRecord[];
  loops: LoopRecord[];
  audio: { unlocked: boolean; muffle: number; muffleWrites: number[] };
  events: EventRecord[];
  enemies: { list: EnemyHandle[]; boss: EnemyHandle | null };
  combo: { multiplier: number };
  targets: Map<number, HitTarget>;
  /** Press an action for the next step only (an edge + held during that step). */
  press(action: InputAction): void;
  hold(action: InputAction, down?: boolean): void;
  move(x: number, y: number): void;
  /** Queue a look delta (radians) for the next step. */
  look(yaw: number, pitch: number): void;
  /** One substep of `dt` real seconds through the frame pipeline of core (player.update + lateUpdate). */
  step(dt?: number): void;
  /** step() for `seconds`. */
  run(seconds: number, dt?: number): void;
  /** Core's reset order for what matters here: time, mods, then the player. */
  reset(): void;
  setMode(mode: GameMode): void;
  /** A damage info aimed at the player (enemy bullet from the front by default). */
  info(amount: number, over?: Partial<DamageInfo>): DamageInfo;
  /** Damage through combat.applyDamage, like every real attack. Returns a copy of the result. */
  damage(amount: number, over?: Partial<DamageInfo>): DamageResult;
  soundIds(): string[];
  fxIds(): string[];
  eventNames(): EventName[];
  clearLog(): void;
}

/** Shorthand for a box description. */
export function box(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  extra: Partial<BoxDesc> = {},
): BoxDesc {
  return { minX, minY, minZ, maxX, maxY, maxZ, ...extra };
}

const FLOOR: BoxDesc = { minX: -200, minY: -1, minZ: -200, maxX: 200, maxY: 0, maxZ: 200 };

const RECORDED: EventName[] = [
  'player:damaged',
  'player:healed',
  'player:shieldBroken',
  'player:shieldRecharged',
  'player:lowHealth',
  'player:died',
  'player:jumped',
  'player:landed',
  'player:dashed',
  'overclock:ready',
  'overclock:start',
  'overclock:end',
];

/**
 * A rig over a 400 m floor (top at y = 0) plus any extra boxes; the player starts at the origin looking
 * down -Z, the mode is 'playing' and the player was reset once, like after boot.
 */
export function createPlayerRig(boxes: BoxDesc[] = [], withFloor = true): PlayerRig {
  const collision = createCollisionWorld();
  if (withFloor) collision.addBox(FLOOR);
  for (const b of boxes) collision.addBox(b);
  collision.finalize();

  const time = createTime();
  const events = createEventBus();
  const mods = makeModifiers();
  const game = { mode: 'playing' as GameMode };
  const debug = { god: false, infiniteAmmo: false, freezeAi: false, freeCamera: false, hideUi: false, bot: false };
  const settings: SettingsData = {
    sensitivity: 1,
    invertY: false,
    fov: 78,
    masterVolume: 1,
    musicVolume: 1,
    sfxVolume: 1,
    quality: 'high',
    dynamicResolution: false,
    screenShake: 1,
    reduceFlashes: false,
    showFps: false,
    aimAssist: true,
    damageNumbers: true,
    difficulty: 'veteran',
  };
  const post: PostFxParams = {
    damageFlash: 0,
    shieldFlash: 0,
    flash: 0,
    flashColor: 0xffffff,
    chromaticBoost: 0,
    lowHealth: 0,
    overclock: 0,
    dashBlur: 0,
    adsVignette: 0,
    saturation: 1,
    exposure: 1,
  };
  const start = { position: new THREE.Vector3(0, 0, 0), yaw: 0 };

  const pressed = new Set<InputAction>();
  const pendingLook = { yaw: 0, pitch: 0 };
  const input: PlayerRig['input'] = { moveX: 0, moveY: 0, aimAssist: false, down: new Set(), rumbles: [], lookCalls: 0 };
  const fakeInput = {
    get moveX(): number {
      return input.moveX;
    },
    get moveY(): number {
      return input.moveY;
    },
    get aimAssist(): boolean {
      return input.aimAssist;
    },
    isDown: (action: InputAction): boolean => input.down.has(action) || pressed.has(action),
    justPressed: (action: InputAction): boolean => pressed.has(action),
    justReleased: (): boolean => false,
    consumeLook(out: LookDelta): LookDelta {
      input.lookCalls++;
      out.yaw = pendingLook.yaw;
      out.pitch = pendingLook.pitch;
      pendingLook.yaw = 0;
      pendingLook.pitch = 0;
      return out;
    },
    rumble(strength: number, seconds: number): void {
      input.rumbles.push({ strength, seconds });
    },
  };

  const fx: FxRecord[] = [];
  const sounds: SoundRecord[] = [];
  const loops: LoopRecord[] = [];
  const audio: PlayerRig['audio'] = { unlocked: true, muffle: 0, muffleWrites: [] };
  const fakeFx = {
    spawn(id: string, p: Vec3Like, o?: { clock?: string; scale?: number }): void {
      fx.push({ id, x: p.x, y: p.y, z: p.z, clock: o?.clock ?? 'world', scale: o?.scale ?? 1 });
    },
  };
  const fakeAudio = {
    get unlocked(): boolean {
      return audio.unlocked;
    },
    play(id: string, o?: { volume?: number; priority?: number }): void {
      sounds.push({ id, volume: o?.volume ?? 1, priority: o?.priority ?? 1 });
    },
    loop(id: string, o?: { volume?: number }): LoopHandle {
      const record: LoopRecord = { id, active: true, volume: o?.volume ?? 1 };
      loops.push(record);
      return {
        get active(): boolean {
          return record.active;
        },
        setPosition(): void {},
        setVolume(volume: number): void {
          record.volume = volume;
        },
        setPitch(): void {},
        stop(): void {
          record.active = false;
        },
      };
    },
    setMuffle(amount: number): void {
      audio.muffle = amount;
      audio.muffleWrites.push(amount);
    },
    /** What audio.reset() does to loops: every handle dies. */
    stopAll(): void {
      for (const l of loops) l.active = false;
    },
  };

  const targets = new Map<number, HitTarget>();
  const noResult = makeDamageResult();
  const fakeCombat = {
    register(target: HitTarget): void {
      targets.set(target.id, target);
    },
    unregister(id: number): void {
      targets.delete(id);
    },
    getTarget: (id: number): HitTarget | undefined => targets.get(id),
    applyDamage(target: HitTarget | number, info: DamageInfo): DamageResult {
      const t = typeof target === 'number' ? targets.get(target) : target;
      return t ? t.takeDamage(info) : noResult;
    },
  };

  const enemies: PlayerRig['enemies'] = { list: [], boss: null };
  const combo = { multiplier: 1 };
  const log: EventRecord[] = [];
  for (const name of RECORDED) {
    events.on(name, (payload) => {
      log.push({ name, payload: { ...(payload as Record<string, unknown>) } });
    });
  }

  const camera = new THREE.PerspectiveCamera(78, 16 / 9, 0.05, 500);
  camera.rotation.order = 'YXZ';
  let nextId = 0;

  const ctx = {
    scene: new THREE.Scene(),
    camera,
    events,
    collision,
    time,
    mods,
    settings: { data: settings, defaults: settings },
    input: fakeInput,
    game: {
      get mode(): GameMode {
        return game.mode;
      },
      reportError(): void {},
    },
    debug,
    world: { playerStart: start },
    render: { post },
    fx: fakeFx,
    audio: fakeAudio,
    combat: fakeCombat,
    enemies: {
      get list(): readonly EnemyHandle[] {
        return enemies.list;
      },
      get boss(): EnemyHandle | null {
        return enemies.boss;
      },
    },
    director: { combo },
    rng: createRng(1),
    cosmeticRng: createRng(2),
    testMode: true,
    nextId: () => ++nextId,
  } as unknown as GameContext;

  const player = createPlayerSystem(ctx);
  ctx.player = player;

  const step = (dt = 1 / 60): void => {
    const playing = game.mode === 'playing';
    const simulating = playing || game.mode === 'menu' || game.mode === 'gameover' || game.mode === 'victory';
    time.beginFrame(dt);
    time.advance(dt, simulating, playing);
    if (playing && time.scale > 0) {
      player.update(time.unscaledDt);
      player.lateUpdate?.(time.unscaledDt);
    }
    pressed.clear();
    pendingLook.yaw = 0;
    pendingLook.pitch = 0;
  };

  const info = (amount: number, over: Partial<DamageInfo> = {}): DamageInfo => {
    const d = makeDamageInfo();
    d.amount = amount;
    d.type = 'bullet';
    d.faction = 'enemy';
    d.sourceId = 999;
    d.point.copy(player.center);
    // From the front: the damage travels along +Z toward a player looking down -Z.
    d.dir.set(0, 0, 1);
    const { point, dir, ...rest } = over;
    Object.assign(d, rest);
    if (point) d.point.copy(point);
    if (dir) d.dir.copy(dir);
    return d;
  };

  const rig: PlayerRig = {
    ctx,
    player,
    collision,
    time,
    mods,
    post,
    settings,
    game,
    debug,
    start,
    input,
    fx,
    sounds,
    loops,
    audio,
    events: log,
    enemies,
    combo,
    targets,
    press(action: InputAction): void {
      pressed.add(action);
    },
    hold(action: InputAction, down = true): void {
      if (down) input.down.add(action);
      else input.down.delete(action);
    },
    move(x: number, y: number): void {
      input.moveX = x;
      input.moveY = y;
    },
    look(yaw: number, pitch: number): void {
      pendingLook.yaw += yaw;
      pendingLook.pitch += pitch;
    },
    step,
    run(seconds: number, dt = 1 / 60): void {
      for (let n = Math.round(seconds / dt); n > 0; n--) step(dt);
    },
    reset(): void {
      time.reset();
      Object.assign(mods, makeModifiers());
      input.down.clear();
      pressed.clear();
      input.moveX = 0;
      input.moveY = 0;
      fakeAudio.stopAll();
      post.lowHealth = post.overclock = post.dashBlur = 0;
      player.reset();
    },
    setMode(mode: GameMode): void {
      const prev = game.mode;
      game.mode = mode;
      player.onModeChange?.(mode, prev);
    },
    info,
    damage(amount: number, over: Partial<DamageInfo> = {}): DamageResult {
      return { ...fakeCombat.applyDamage(player.targetId, info(amount, over)) };
    },
    soundIds: (): string[] => sounds.map((s) => s.id),
    fxIds: (): string[] => fx.map((f) => f.id),
    eventNames: (): EventName[] => log.map((e) => e.name),
    clearLog(): void {
      fx.length = 0;
      sounds.length = 0;
      log.length = 0;
      input.rumbles.length = 0;
      audio.muffleWrites.length = 0;
    },
  };

  void player.init();
  player.reset();
  return rig;
}

/** Payloads of one recorded event, in order. */
export function payloadsOf<K extends EventName>(rig: PlayerRig, name: K): EventMap[K][] {
  return rig.events.filter((e) => e.name === name).map((e) => e.payload as unknown as EventMap[K]);
}
