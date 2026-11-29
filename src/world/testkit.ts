/**
 * Test support for the world suites: the REAL collision world, nav grid, event bus and level, with
 * recording stand-ins for player, enemies, combat, fx and audio — no DOM, no WebGL.
 * Nothing in the game imports this file.
 */
import * as THREE from 'three';
import { createEventBus } from '../core/events';
import { makeDamageResult } from '../core/make';
import { createRng } from '../core/rng';
import type {
  CollisionWorld,
  DamageInfo,
  DamageResult,
  EnemyHandle,
  EventMap,
  EventName,
  GameContext,
  GameMode,
  LoopHandle,
  NavGrid,
  Vec3Like,
} from '../core/types';
import { createNavGrid } from '../nav';
import { createCollisionWorld } from '../physics';
import { fillCollision, navHintsFor } from './assemble';
import type { LevelData } from './defs';
import { buildLevel } from './layout';
import { WorldLogic } from './logic';

export interface BuiltLevel {
  level: LevelData;
  collision: CollisionWorld;
  nav: NavGrid;
}

/** The level in the real services, with the given gates closed (default: every gate open). */
export function buildTestLevel(closedGateIds: readonly string[] = []): BuiltLevel {
  const level = buildLevel();
  const collision = createCollisionWorld();
  fillCollision(collision, level);
  for (const gate of level.gates) collision.setEnabledByTag(gate.tag, closedGateIds.includes(gate.id));
  const nav = createNavGrid();
  nav.build(collision, navHintsFor(level, closedGateIds));
  return { level, collision, nav };
}

export interface FxCall {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface BoltCall {
  from: THREE.Vector3;
  to: THREE.Vector3;
  light: boolean;
  seconds: number;
}

export interface SoundCall {
  id: string;
  positional: boolean;
  x: number;
  y: number;
  z: number;
}

export interface DamageCall {
  target: number;
  amount: number;
  type: string;
  faction: string;
  weapon: string | null;
  sourceId: number;
}

export interface LoopRecord {
  id: string;
  active: boolean;
  volume: number;
  position: THREE.Vector3;
}

export interface FakePlayer {
  position: THREE.Vector3;
  center: THREE.Vector3;
  velocity: THREE.Vector3;
  grounded: boolean;
  alive: boolean;
  height: number;
  halfWidth: number;
  targetId: number;
  launches: THREE.Vector3[];
  teleports: THREE.Vector3[];
  speedMultipliers: Map<string, number>;
  launch(v: Vec3Like): void;
  teleport(p: Vec3Like): void;
  setSpeedMultiplier(source: string, value: number): void;
}

export interface WorldHarness extends BuiltLevel {
  ctx: GameContext;
  logic: WorldLogic;
  player: FakePlayer;
  enemies: EnemyHandle[];
  fx: FxCall[];
  bolts: BoltCall[];
  sounds: SoundCall[];
  damage: DamageCall[];
  loops: LoopRecord[];
  events: { name: EventName; payload: unknown }[];
  /** Mutable knobs of the fakes. */
  state: { mode: GameMode; audioUnlocked: boolean };
  /** Advance the logic by `seconds` in 1/60 s steps (dt = playerDt). */
  step(seconds: number): void;
  addEnemy(x: number, y: number, z: number, opts?: Partial<EnemyHandle>): EnemyHandle;
}

/** A WorldLogic wired to real collision / nav and recording fakes, already built and reset (gates closed). */
export function createWorldHarness(): WorldHarness {
  const level = buildLevel();
  const collision = createCollisionWorld();
  fillCollision(collision, level);
  const nav = createNavGrid();
  const state = { mode: 'playing' as GameMode, audioUnlocked: true };
  const fx: FxCall[] = [];
  const bolts: BoltCall[] = [];
  const sounds: SoundCall[] = [];
  const damage: DamageCall[] = [];
  const loops: LoopRecord[] = [];
  const events: { name: EventName; payload: unknown }[] = [];
  const enemies: EnemyHandle[] = [];
  const time = { dt: 0, playerDt: 0, unscaledDt: 0, realDt: 0, now: 0, elapsed: 0, scale: 1 };

  const player: FakePlayer = {
    position: new THREE.Vector3(),
    center: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    grounded: true,
    alive: true,
    height: 1.8,
    halfWidth: 0.35,
    targetId: 1,
    launches: [],
    teleports: [],
    speedMultipliers: new Map(),
    launch(v: Vec3Like): void {
      player.launches.push(new THREE.Vector3(v.x, v.y, v.z));
      player.velocity.set(v.x, v.y, v.z);
      player.grounded = false;
    },
    teleport(p: Vec3Like): void {
      player.teleports.push(new THREE.Vector3(p.x, p.y, p.z));
      player.position.set(p.x, p.y, p.z);
      player.velocity.set(0, 0, 0);
    },
    setSpeedMultiplier(source: string, value: number): void {
      if (value === 1) player.speedMultipliers.delete(source);
      else player.speedMultipliers.set(source, value);
    },
  };

  const result = makeDamageResult();
  const bus = createEventBus();
  const emit = bus.emit.bind(bus);
  bus.emit = <K extends EventName>(name: K, payload: EventMap[K]): void => {
    events.push({ name, payload: { ...payload } });
    emit(name, payload);
  };

  const ctx = {
    camera: new THREE.PerspectiveCamera(),
    events: bus,
    cosmeticRng: createRng(7),
    rng: createRng(9),
    time,
    game: {
      get mode(): GameMode {
        return state.mode;
      },
    },
    collision,
    nav,
    player,
    enemies: { list: enemies },
    combat: {
      applyDamage(target: number | { id: number }, info: DamageInfo): DamageResult {
        damage.push({
          target: typeof target === 'number' ? target : target.id,
          amount: info.amount,
          type: info.type,
          faction: info.faction,
          weapon: info.weapon,
          sourceId: info.sourceId,
        });
        return result;
      },
    },
    fx: {
      spawn(id: string, p: Vec3Like): void {
        fx.push({ id, x: p.x, y: p.y, z: p.z });
      },
      lightningBolt(from: Vec3Like, to: Vec3Like, opts?: { light?: boolean; seconds?: number }): void {
        bolts.push({
          from: new THREE.Vector3(from.x, from.y, from.z),
          to: new THREE.Vector3(to.x, to.y, to.z),
          light: opts?.light ?? true,
          seconds: opts?.seconds ?? 0.22,
        });
      },
    },
    audio: {
      get unlocked(): boolean {
        return state.audioUnlocked;
      },
      play(id: string): void {
        sounds.push({ id, positional: false, x: 0, y: 0, z: 0 });
      },
      playAt(id: string, p: Vec3Like): void {
        sounds.push({ id, positional: true, x: p.x, y: p.y, z: p.z });
      },
      loop(id: string, opts?: { position?: Vec3Like; volume?: number }): LoopHandle {
        const record: LoopRecord = { id, active: true, volume: opts?.volume ?? 1, position: new THREE.Vector3() };
        if (opts?.position) record.position.set(opts.position.x, opts.position.y, opts.position.z);
        loops.push(record);
        return {
          get active(): boolean {
            return record.active;
          },
          setPosition(p: Vec3Like): void {
            record.position.set(p.x, p.y, p.z);
          },
          setVolume(v: number): void {
            record.volume = v;
          },
          setPitch(): void {},
          stop(): void {
            record.active = false;
          },
        };
      },
    },
  } as unknown as GameContext;

  const logic = new WorldLogic(ctx);
  logic.build(level);
  nav.build(collision, logic.navHints());
  logic.reset();
  player.position.copy(logic.playerStart.position);
  ctx.camera.position.copy(player.position);
  events.length = 0;

  return {
    level,
    collision,
    nav,
    ctx,
    logic,
    player,
    enemies,
    fx,
    bolts,
    sounds,
    damage,
    loops,
    events,
    state,
    step(seconds: number): void {
      const dt = 1 / 60;
      const frames = Math.round(seconds / dt);
      for (let i = 0; i < frames; i++) {
        time.dt = dt;
        time.playerDt = state.mode === 'playing' ? dt : dt;
        time.now += dt;
        player.center.set(player.position.x, player.position.y + 1, player.position.z);
        ctx.camera.position.set(player.position.x, player.position.y + 1.65, player.position.z);
        logic.update(dt);
      }
    },
    addEnemy(x: number, y: number, z: number, opts: Partial<EnemyHandle> = {}): EnemyHandle {
      const enemy = {
        id: 100 + enemies.length,
        type: 'skitter',
        position: new THREE.Vector3(x, y, z),
        velocity: new THREE.Vector3(),
        aimPoint: new THREE.Vector3(x, y + 0.4, z),
        radius: 0.55,
        height: 0.8,
        yaw: 0,
        hp: 40,
        maxHp: 40,
        alive: true,
        spawning: false,
        dying: false,
        zone: null,
        isBoss: false,
        summoned: false,
        ...opts,
      } as EnemyHandle;
      enemies.push(enemy);
      return enemy;
    },
  };
}
