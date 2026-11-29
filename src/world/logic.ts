/**
 * World logic: everything of the WorldSystem that is not a mesh. Zones, gates, spawn lists, hazards,
 * jump pads, the fall-out rule, ambient loops and hazard effects — driven by the level description and
 * the context only, so it runs (and is tested) without a renderer. The view reads the animation values
 * this module keeps per gate / hazard / pad and copies them into its materials.
 */
import * as THREE from 'three';
import { COL, FX_STREAM_INTERVAL, PLAYER, ZONE_IDS } from '../core/constants';
import { clearDamageInfo, clearFxOptions, makeDamageInfo, makeFxOptions, makeSoundOptions } from '../core/make';
import { approach, clamp, clamp01 } from '../core/math';
import { PALETTE } from '../core/palette';
import type {
  Aabb,
  CinematicShot,
  CollisionBox,
  DropPad,
  GameContext,
  GameMode,
  GateInfo,
  HazardInfo,
  JumpPadInfo,
  LoopHandle,
  LoopId,
  MinimapData,
  NavBuildHints,
  SpawnKind,
  SpawnPoint,
  ZoneId,
  ZoneInfo,
} from '../core/types';
import { solvePadArc } from './arcs';
import { WORLD_BOUNDS, ZONE_BOUNDS, navHintsFor } from './assemble';
import { buildCinematicPath } from './cinematic';
import { ARENA, GATE_HEIGHT, KILL_Y, SLAG_SURFACE, ZONE_NAMES } from './defs';
import type { GateDesc, HazardDesc, LevelData, SparkDesc } from './defs';
import { PAD_CENTER, PLAYER_START } from './zone-deck';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Seconds a gate field takes to destabilise and dissolve (or to re-form). */
export const GATE_ANIM_SECONDS = 1.15;
/** Hazard damage tick (scaled seconds). */
export const HAZARD_TICK = 0.25;
/** Seconds of warning (wisps, sparks) before an intermittent hazard switches on. */
export const HAZARD_WARN_SECONDS = 0.7;
export const PAD_REARM_SECONDS = 0.5;
export const GATE_DENIED_INTERVAL = 1;
export const FALL_DAMAGE = 25;
/** The player wades through slag at this speed factor. */
export const SLAG_SPEED_MUL = 0.75;
/** Blink period of the gate beacons; every second blink of the nearest locked gate pings. */
export const BEACON_PERIOD = 2.4;
const BEACON_RANGE = 30;
/** Effects further than this from the camera are not spawned. */
const FX_RANGE = 80;
/** Hazard one-shots (vent blast, arc strike) further than this from the listener are not played. */
export const HAZARD_SOUND_RANGE = 45;
/** Puffs per stream tick of a blowing steam vent: the plume fills the grate, so it shows the damage volume. */
const STEAM_NOZZLES = 3;
/** Beyond this distance a vent emits a single puff per tick. */
const STEAM_DETAIL_RANGE = 40;
/** Stream ticks between two discharges of a live arc gap (0.15 s). */
const ARC_BOLT_TICKS = 3;

export interface GateState {
  readonly info: Mutable<GateInfo>;
  readonly desc: GateDesc;
  /** 0 = field up .. 1 = dissolved. */
  amount: number;
  /** 0..1 flash where the player touched the closed field, and where on the field (world z, y). */
  pulse: number;
  hitZ: number;
  hitY: number;
}

export interface HazardState {
  readonly info: Mutable<HazardInfo>;
  readonly desc: HazardDesc;
  /** 0..1 smoothed activity for the view. */
  level: number;
  /** True during the warning before an intermittent hazard switches on. */
  warning: boolean;
}

export interface PadState {
  readonly info: JumpPadInfo;
  cooldown: number;
  /** 0..1 launch flash for the view. */
  flash: number;
}

const SPAWN_KINDS: readonly SpawnKind[] = ['ground', 'air', 'heavy'];
const NO_SPAWNS: readonly SpawnPoint[] = Object.freeze([]);

const DEAD_LOOP: LoopHandle = Object.freeze({
  active: false,
  setPosition(): void {},
  setVolume(): void {},
  setPitch(): void {},
  stop(): void {},
});

interface AmbientLoop {
  id: LoopId;
  handle: LoopHandle;
  volume: number;
  retry: number;
}

export class WorldLogic {
  readonly bounds: Readonly<Aabb> = WORLD_BOUNDS;
  readonly killY = KILL_Y;
  readonly zones: Mutable<ZoneInfo>[] = [];
  readonly playerStart = {
    position: new THREE.Vector3(PLAYER_START.x, PLAYER_START.y, PLAYER_START.z),
    yaw: PLAYER_START.yaw as number,
  };
  readonly dropPads: DropPad[] = [];
  readonly gates: Mutable<GateInfo>[] = [];
  readonly jumpPads: JumpPadInfo[] = [];
  readonly hazards: Mutable<HazardInfo>[] = [];
  readonly bossArena = {
    center: new THREE.Vector3(ARENA.x, 0, ARENA.z),
    radius: ARENA.radius as number,
    hoverHeight: ARENA.hoverHeight as number,
  };
  readonly cinematicPath: CinematicShot[] = [];
  readonly minimap: MinimapData;

  /** Animation state the view mirrors. */
  readonly gateStates: GateState[] = [];
  readonly hazardStates: HazardState[] = [];
  readonly padStates: PadState[] = [];
  /** Seconds of world animation since the last reset (shader clock). */
  animTime = 0;

  private readonly ctx: GameContext;
  private level: LevelData | null = null;
  private readonly spawns: SpawnPoint[] = [];
  /** Cached filter results, indexed by (zone slot * 4 + kind slot); slot 0 = any. */
  private readonly spawnLists: SpawnPoint[][] = [];
  private readonly minimapRects: MinimapData['rects'][number][] = [];
  /** Boxes that can be a floor for groundHeightAt (block the player and shots, not a gate). */
  private floorBoxes: CollisionBox[] = [];
  private sparks: { desc: SparkDesc; wait: number; left: number }[] = [];

  private cycleTime = 0;
  private streamClock = 0;
  private streamTick = 0;
  private hazardClock = 0;
  private deniedCooldown = 0;
  private beaconIndex = 0;
  private inSlag = false;
  private readonly lastSafe = new THREE.Vector3();

  private readonly loops: Record<'gate' | 'pad' | 'hazard' | 'steam', AmbientLoop> = {
    gate: { id: 'gateHum', handle: DEAD_LOOP, volume: 0, retry: 0 },
    pad: { id: 'jumpPadHum', handle: DEAD_LOOP, volume: 0, retry: 0 },
    hazard: { id: 'hazardHum', handle: DEAD_LOOP, volume: 0, retry: 0 },
    steam: { id: 'steamHiss', handle: DEAD_LOOP, volume: 0, retry: 0 },
  };

  // Scratch (never allocated in update paths).
  private readonly damage = makeDamageInfo();
  private readonly fxOpts = makeFxOptions();
  private readonly soundOpts = makeSoundOptions();
  private readonly loopOpts = { position: new THREE.Vector3(), volume: 0, fadeIn: 0.5, priority: 0 };
  /** The discharge of an arc gap: a thin, short-lived bolt without a pooled light. */
  private readonly boltOpts = { color: PALETTE.lightning as number, width: 0.1, branches: 1, seconds: 0.13, light: false };
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    this.minimap = { bounds: WORLD_BOUNDS, rects: this.minimapRects };
  }

  /** Adopt the level description: fill every public list. Called once from init(), after the collision world was filled. */
  build(level: LevelData): void {
    this.level = level;
    ZONE_IDS.forEach((id, index) => {
      const aabb = ZONE_BOUNDS[index] as Aabb;
      const center =
        id === 'deck'
          ? new THREE.Vector3(PAD_CENTER.x, 0, PAD_CENTER.z)
          : id === 'refinery'
            ? new THREE.Vector3(12, 0, 0)
            : new THREE.Vector3(ARENA.x, 0, ARENA.z);
      this.zones.push({ id, name: ZONE_NAMES[id], aabb, center, index, unlocked: index === 0 });
    });
    level.spawns.forEach((s, id) => this.spawns.push({ id, position: new THREE.Vector3(s.x, s.y, s.z), zone: s.zone, kind: s.kind }));
    const zones: readonly (ZoneId | undefined)[] = [undefined, ...ZONE_IDS];
    const kinds: readonly (SpawnKind | undefined)[] = [undefined, ...SPAWN_KINDS];
    zones.forEach((zone, zi) => {
      kinds.forEach((kind, ki) => {
        this.spawnLists[zi * 4 + ki] = this.spawns.filter((s) => (!zone || s.zone === zone) && (!kind || s.kind === kind));
      });
    });
    level.dropPads.forEach((d, id) => this.dropPads.push({ id, position: new THREE.Vector3(d.x, d.y, d.z), zone: d.zone }));
    for (const desc of level.gates) {
      const info: Mutable<GateInfo> = {
        id: desc.id,
        from: desc.from,
        to: desc.to,
        open: false,
        position: new THREE.Vector3(desc.x, 0, desc.z),
        aabb: desc.aabb,
        tag: desc.tag,
      };
      this.gates.push(info);
      this.gateStates.push({ info, desc, amount: 0, pulse: 0, hitZ: desc.z, hitY: 1.2 });
    }
    level.jumpPads.forEach((p, id) => {
      const position = new THREE.Vector3(p.x, p.y, p.z);
      const target = new THREE.Vector3(p.tx, p.ty, p.tz);
      const arc = solvePadArc(position, target, p.apex);
      const info: JumpPadInfo = { id, position, radius: p.radius, velocity: new THREE.Vector3(arc.vx, arc.vy, arc.vz), target, zone: p.zone };
      this.jumpPads.push(info);
      this.padStates.push({ info, cooldown: 0, flash: 0 });
    });
    for (const desc of level.hazards) {
      const info: Mutable<HazardInfo> = { aabb: desc.aabb, kind: desc.kind, dps: desc.dps, active: desc.offSeconds <= 0 };
      this.hazards.push(info);
      this.hazardStates.push({ info, desc, level: info.active ? 1 : 0, warning: false });
    }
    this.sparks = level.sparks.map((desc, i) => ({ desc, wait: 2 + i * 1.7, left: 0 }));
    this.minimapRects.push(...level.minimap);
    this.cinematicPath.push(...buildCinematicPath());
    const floorBits = COL.PLAYER | COL.PROJECTILE;
    this.floorBoxes = this.ctx.collision.boxes.filter((box) => (box.flags & floorBits) === floorBits && !box.tag.startsWith('gate:'));
    this.lastSafe.copy(this.playerStart.position);
    this.syncHazards();
  }

  // --- queries -----------------------------------------------------------------------------------

  zone(id: ZoneId): ZoneInfo {
    return this.zones[ZONE_IDS.indexOf(id)] as ZoneInfo;
  }

  spawnPoints(zone?: ZoneId, kind?: SpawnKind): readonly SpawnPoint[] {
    // Allocation-free: the director may ask every frame while a wave is arriving.
    const zi = zone === undefined ? 0 : ZONE_IDS.indexOf(zone) + 1;
    const ki = kind === undefined ? 0 : SPAWN_KINDS.indexOf(kind) + 1;
    if ((zone !== undefined && zi === 0) || (kind !== undefined && ki === 0)) return NO_SPAWNS;
    return this.spawnLists[zi * 4 + ki] ?? NO_SPAWNS;
  }

  zoneAt(x: number, z: number): ZoneId | null {
    const b = this.bounds;
    if (!(x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ)) return null;
    for (let i = 0; i < ZONE_BOUNDS.length - 1; i++) {
      if (x < (ZONE_BOUNDS[i] as Aabb).maxX) return ZONE_IDS[i] as ZoneId;
    }
    return ZONE_IDS[ZONE_IDS.length - 1] as ZoneId;
  }

  groundHeightAt(x: number, z: number, fromY: number = this.bounds.maxY): number {
    let best = -Infinity;
    const boxes = this.floorBoxes;
    const limit = fromY + 1e-4;
    for (let i = 0; i < boxes.length; i++) {
      const c = boxes[i] as CollisionBox;
      if (x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ && c.maxY <= limit && c.maxY > best) best = c.maxY;
    }
    return best;
  }

  navHints(): NavBuildHints {
    const level = this.level;
    if (!level) throw new Error('world.navHints() called before world.init()');
    const closed: string[] = [];
    for (const gate of this.gates) if (!gate.open) closed.push(gate.id);
    return navHintsFor(level, closed);
  }

  // --- gates and zones ---------------------------------------------------------------------------

  setGateOpen(id: string, open: boolean, instant = false): void {
    const ctx = this.ctx;
    for (let i = 0; i < this.gateStates.length; i++) {
      const state = this.gateStates[i] as GateState;
      const gate = state.info;
      if (gate.id !== id) continue;
      if (instant) {
        state.amount = open ? 1 : 0;
        state.pulse = 0;
      }
      if (gate.open === open) return;
      gate.open = open;
      ctx.collision.setEnabledByTag(gate.tag, !open);
      ctx.nav.setRegionWalkable(gate.aabb, open);
      if (!instant) {
        const p = this.tmp.set(gate.position.x, GATE_HEIGHT * 0.5, gate.position.z);
        const opts = clearFxOptions(this.fxOpts);
        opts.radius = (gate.aabb.maxZ - gate.aabb.minZ) * 0.5;
        opts.normal.set(1, 0, 0);
        opts.dir.set(1, 0, 0);
        ctx.fx.spawn(open ? 'gateOpen' : 'gateClose', p, opts);
        ctx.audio.playAt(open ? 'gateOpen' : 'gateClose', p, this.sound(1, 2));
      }
      ctx.events.emit('gate:state', { gateId: gate.id, open, from: gate.from, to: gate.to });
      return;
    }
  }

  unlockZone(zone: ZoneId): void {
    const info = this.zones[ZONE_IDS.indexOf(zone)];
    if (!info || info.unlocked) return;
    info.unlocked = true;
    let main: GateInfo | null = null;
    for (const gate of this.gates) {
      if (gate.to !== zone) continue;
      if (!main || gate.id.endsWith(':main')) main = gate;
      this.setGateOpen(gate.id, true);
    }
    // The burst rises where the way opens (the main gate); a zone without gates uses its centre.
    const at = main ? this.tmp.set(main.position.x, 0.05, main.position.z) : this.tmp.copy(info.center);
    this.ctx.fx.spawn('zoneUnlock', at, clearFxOptions(this.fxOpts));
    this.ctx.audio.play('zoneUnlock', this.sound(1, 3));
    this.ctx.events.emit('zone:unlocked', { zone, name: info.name });
  }

  // --- lifecycle ---------------------------------------------------------------------------------

  /** Pristine pre-run state, silently: gates closed at once, zones locked, hazards and pads re-armed. */
  reset(): void {
    for (const gate of this.gates) this.setGateOpen(gate.id, false, true);
    for (const state of this.gateStates) {
      state.amount = 0;
      state.pulse = 0;
    }
    for (const zone of this.zones) zone.unlocked = zone.index === 0;
    this.animTime = 0;
    this.cycleTime = 0;
    this.streamClock = 0;
    this.streamTick = 0;
    this.hazardClock = 0;
    this.deniedCooldown = 0;
    this.beaconIndex = 0;
    // The player clears its own speed multipliers in its reset (which runs after ours).
    this.inSlag = false;
    for (const pad of this.padStates) {
      pad.cooldown = 0;
      pad.flash = 0;
    }
    this.sparks.forEach((s, i) => {
      s.wait = 2 + i * 1.7;
      s.left = 0;
    });
    this.lastSafe.copy(this.playerStart.position);
    this.syncHazards();
    for (const state of this.hazardStates) state.level = state.info.active ? 1 : 0;
  }

  onModeChange(mode: GameMode): void {
    // Our rules stop outside 'playing' / 'paused': hand the speed level back.
    if (mode !== 'playing' && mode !== 'paused' && this.inSlag) {
      this.inSlag = false;
      this.ctx.player.setSpeedMultiplier('hazard', 1);
    }
  }

  dispose(): void {
    for (const loop of Object.values(this.loops)) {
      loop.handle.stop();
      loop.handle = DEAD_LOOP;
    }
    if (this.inSlag) {
      this.inSlag = false;
      this.ctx.player.setSpeedMultiplier('hazard', 1);
    }
    this.zones.length = 0;
    this.spawns.length = 0;
    this.spawnLists.length = 0;
    this.dropPads.length = 0;
    this.gates.length = 0;
    this.jumpPads.length = 0;
    this.hazards.length = 0;
    this.cinematicPath.length = 0;
    this.minimapRects.length = 0;
    this.gateStates.length = 0;
    this.hazardStates.length = 0;
    this.padStates.length = 0;
    this.sparks.length = 0;
    this.floorBoxes = [];
    this.level = null;
  }

  // --- per-substep update --------------------------------------------------------------------------

  update(dt: number): void {
    const ctx = this.ctx;
    const mode = ctx.game.mode;
    const playing = mode === 'playing' && ctx.player.alive;
    this.animTime += dt;

    // Gate fields and touch pulses.
    for (let i = 0; i < this.gateStates.length; i++) {
      const state = this.gateStates[i] as GateState;
      state.amount = approach(state.amount, state.info.open ? 1 : 0, dt / GATE_ANIM_SECONDS);
      if (state.pulse > 0) state.pulse = Math.max(0, state.pulse - dt * 2.5);
    }
    for (let i = 0; i < this.padStates.length; i++) {
      const pad = this.padStates[i] as PadState;
      if (pad.flash > 0) pad.flash = Math.max(0, pad.flash - dt * 2.2);
    }

    // Intermittent hazards cycle in every simulated mode (the menu shows the live rig).
    this.cycleTime += dt;
    this.syncHazards();
    for (let i = 0; i < this.hazardStates.length; i++) {
      const state = this.hazardStates[i] as HazardState;
      state.level = approach(state.level, state.info.active ? 1 : 0, dt * 5);
    }

    this.updateStreams(dt, mode === 'playing');
    this.updateLoops(dt);
    if (playing) this.updateRules(dt);
  }

  /** Recompute which intermittent hazards are on for the current cycle time; plays their start sounds. */
  private syncHazards(): void {
    const quiet = this.ctx.game.mode !== 'playing';
    for (let i = 0; i < this.hazardStates.length; i++) {
      const state = this.hazardStates[i] as HazardState;
      const desc = state.desc;
      if (desc.offSeconds <= 0) {
        state.info.active = true;
        state.warning = false;
        continue;
      }
      // One cycle: idle for offSeconds (the last HAZARD_WARN_SECONDS of it warn), then on.
      const cycle = desc.offSeconds + desc.onSeconds;
      const t = (this.cycleTime + desc.offset) % cycle;
      const active = t >= desc.offSeconds;
      state.warning = !active && t >= desc.offSeconds - HAZARD_WARN_SECONDS;
      if (active && !state.info.active && !quiet && this.cycleTime > 0) {
        // Only within earshot: six hazards cycle all over the rig and none of them should cost a voice 80 m away.
        const ear = this.ctx.camera.position;
        const dx = desc.fx.x - ear.x;
        const dz = desc.fx.z - ear.z;
        if (dx * dx + dz * dz <= HAZARD_SOUND_RANGE * HAZARD_SOUND_RANGE) {
          const p = this.tmp.set(desc.fx.x, desc.fx.y, desc.fx.z);
          this.ctx.audio.playAt(desc.kind === 'steam' ? 'steamVent' : 'hazardZap', p, this.sound(desc.kind === 'steam' ? 0.8 : 0.9, 1));
        }
      }
      state.info.active = active;
    }
  }

  private sound(volume: number, priority: number): { volume: number; pitch: number; delay: number; priority: number; owner: number } {
    const o = this.soundOpts;
    o.volume = volume;
    o.pitch = 1;
    o.delay = 0;
    o.priority = priority;
    o.owner = 0;
    return o as { volume: number; pitch: number; delay: number; priority: number; owner: number };
  }

  /** Stream effects (steam, arcs, spark showers, slag sizzle): one puff per emitter every 0.05 s. */
  private updateStreams(dt: number, withSound: boolean): void {
    const ctx = this.ctx;
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i] as { desc: SparkDesc; wait: number; left: number };
      if (s.left > 0) s.left -= dt;
      else if ((s.wait -= dt) <= 0) {
        s.left = 0.35 + ctx.cosmeticRng.next() * 0.5;
        s.wait = 3.5 + ctx.cosmeticRng.next() * 6;
      }
    }
    this.streamClock += dt;
    if (this.streamClock < FX_STREAM_INTERVAL) return;
    this.streamClock = Math.min(this.streamClock - FX_STREAM_INTERVAL, FX_STREAM_INTERVAL);
    this.streamTick++;
    const cam = ctx.camera.position;
    const rng = ctx.cosmeticRng;
    const p = this.tmp;
    const range2 = FX_RANGE * FX_RANGE;
    for (let i = 0; i < this.hazardStates.length; i++) {
      const state = this.hazardStates[i] as HazardState;
      const desc = state.desc;
      if (desc.kind === 'slag' || (!state.info.active && !state.warning)) continue;
      const dx = desc.fx.x - cam.x;
      const dz = desc.fx.z - cam.z;
      if (dx * dx + dz * dz > range2) continue;
      const a = desc.aabb;
      const opts = clearFxOptions(this.fxOpts);
      if (desc.kind === 'steam') {
        if (state.info.active) {
          // Several nozzles across the grate: the plume is as wide and as tall as the volume that scalds.
          const nozzles = dx * dx + dz * dz > STEAM_DETAIL_RANGE * STEAM_DETAIL_RANGE ? 1 : STEAM_NOZZLES;
          const spread = (a.maxX - a.minX) * 0.75;
          opts.velocity.set(0, 3.2, 0);
          for (let k = 0; k < nozzles; k++) {
            p.set(desc.fx.x + (rng.next() - 0.5) * spread, desc.fx.y, desc.fx.z + (rng.next() - 0.5) * spread);
            opts.scale = 1.5 + rng.next() * 0.7;
            ctx.fx.spawn('steamVent', p, opts);
          }
        } else if (this.streamTick % 3 === 0) {
          p.set(desc.fx.x + (rng.next() - 0.5) * 1.2, desc.fx.y, desc.fx.z + (rng.next() - 0.5) * 1.2);
          opts.scale = 0.55;
          ctx.fx.spawn('steamVent', p, opts);
        }
      } else if (state.info.active) {
        // The arc jumps between the two emitter posts along the long side of its box.
        const alongX = a.maxX - a.minX > a.maxZ - a.minZ;
        const t = rng.next();
        p.set(alongX ? a.minX + (a.maxX - a.minX) * t : desc.fx.x, desc.fx.y + (rng.next() - 0.5) * 1.4, alongX ? desc.fx.z : a.minZ + (a.maxZ - a.minZ) * t);
        opts.scale = 1.5;
        ctx.fx.spawn('hazardArc', p, opts);
        // The discharge itself: a bolt from post to post that wanders over the whole damage volume.
        if (this.streamTick % ARC_BOLT_TICKS === 0) {
          const to = this.tmp2;
          const y0 = a.minY + 0.5 + rng.next() * 2;
          const y1 = a.minY + 0.5 + rng.next() * 2;
          const w0 = (rng.next() - 0.5) * 0.6;
          const w1 = (rng.next() - 0.5) * 0.6;
          if (alongX) {
            p.set(a.minX, y0, desc.fx.z + w0);
            to.set(a.maxX, y1, desc.fx.z + w1);
          } else {
            p.set(desc.fx.x + w0, y0, a.minZ);
            to.set(desc.fx.x + w1, y1, a.maxZ);
          }
          ctx.fx.lightningBolt(p, to, this.boltOpts);
        }
      } else if (this.streamTick % 2 === 0) {
        // Warning: the emitter heads spit sparks.
        const alongX = a.maxX - a.minX > a.maxZ - a.minZ;
        const end = rng.next() < 0.5 ? -1 : 1;
        p.set(alongX ? desc.fx.x + end * ((a.maxX - a.minX) * 0.5 + 0.45) : desc.fx.x, desc.fx.y + 1.3, alongX ? desc.fx.z : desc.fx.z + end * ((a.maxZ - a.minZ) * 0.5 + 0.45));
        opts.dir.set(alongX ? -end : 0, 0.3, alongX ? 0 : -end);
        ctx.fx.spawn('sparkShower', p, opts);
      }
    }
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i] as { desc: SparkDesc; wait: number; left: number };
      if (s.left <= 0) continue;
      const d = s.desc;
      const dx = d.x - cam.x;
      const dz = d.z - cam.z;
      if (dx * dx + dz * dz > range2) continue;
      const opts = clearFxOptions(this.fxOpts);
      opts.dir.set(d.dx, d.dy, d.dz);
      ctx.fx.spawn('sparkShower', p.set(d.x, d.y, d.z), opts);
    }
    // Wading through slag: steam boils off around the player's legs.
    if (withSound && this.inSlag) {
      const pos = ctx.player.position;
      const opts = clearFxOptions(this.fxOpts);
      opts.scale = 0.7;
      ctx.fx.spawn('steamVent', p.set(pos.x + (rng.next() - 0.5) * 0.6, SLAG_SURFACE + 0.05, pos.z + (rng.next() - 0.5) * 0.6), opts);
    }
  }

  /** Persistent ambient loops, acquired lazily once audio is unlocked and parked on the nearest source. */
  private updateLoops(dt: number): void {
    const ctx = this.ctx;
    const ear = ctx.camera.position;
    const p = this.tmp;

    // Gate hum: the nearest field that is still up (fading while it dissolves).
    let best = Infinity;
    let volume = 0;
    for (let i = 0; i < this.gateStates.length; i++) {
      const state = this.gateStates[i] as GateState;
      if (state.amount >= 1) continue;
      const g = state.info.position;
      const d = (g.x - ear.x) * (g.x - ear.x) + (g.z - ear.z) * (g.z - ear.z);
      if (d < best) {
        best = d;
        p.set(g.x, GATE_HEIGHT * 0.5, g.z);
        volume = 1 - state.amount;
      }
    }
    this.driveLoop(this.loops.gate, p, volume, dt);

    best = Infinity;
    volume = 0;
    for (let i = 0; i < this.padStates.length; i++) {
      const pos = (this.padStates[i] as PadState).info.position;
      const d = (pos.x - ear.x) * (pos.x - ear.x) + (pos.z - ear.z) * (pos.z - ear.z);
      if (d < best) {
        best = d;
        p.set(pos.x, pos.y + 0.3, pos.z);
        volume = 0.8;
      }
    }
    this.driveLoop(this.loops.pad, p, volume, dt);

    // Hazard hum: the closest point of the slag (it is a long line source) or a live arc.
    best = Infinity;
    volume = 0;
    let steamBest = Infinity;
    let steamVolume = 0;
    const steamAt = this.tmp2;
    for (let i = 0; i < this.hazardStates.length; i++) {
      const state = this.hazardStates[i] as HazardState;
      const a = state.desc.aabb;
      if (state.desc.kind === 'steam') {
        if (state.level <= 0) continue;
        const f = state.desc.fx;
        const d = (f.x - ear.x) * (f.x - ear.x) + (f.z - ear.z) * (f.z - ear.z);
        if (d < steamBest) {
          steamBest = d;
          steamAt.set(f.x, f.y + 0.8, f.z);
          steamVolume = state.level;
        }
        continue;
      }
      if (state.level <= 0) continue;
      const nx = clamp(ear.x, a.minX, a.maxX);
      const nz = clamp(ear.z, a.minZ, a.maxZ);
      const d = (nx - ear.x) * (nx - ear.x) + (nz - ear.z) * (nz - ear.z);
      if (d < best) {
        best = d;
        p.set(nx, state.desc.fx.y, nz);
        volume = state.level * (state.desc.kind === 'slag' ? 0.9 : 1);
      }
    }
    this.driveLoop(this.loops.hazard, p, volume, dt);
    this.driveLoop(this.loops.steam, steamAt, steamVolume, dt);
  }

  private driveLoop(loop: AmbientLoop, position: THREE.Vector3, volume: number, dt: number): void {
    const audio = this.ctx.audio;
    if (!loop.handle.active) {
      // Lazily (re)acquired: audio is locked before the first gesture and every reset kills the loops.
      loop.retry -= dt;
      if (volume <= 0 || !audio.unlocked || loop.retry > 0) return;
      loop.retry = 0.5;
      const opts = this.loopOpts;
      opts.position.copy(position);
      opts.volume = volume;
      loop.handle = audio.loop(loop.id, opts);
      loop.volume = volume;
      return;
    }
    if (volume > 0) loop.handle.setPosition(position);
    if (volume !== loop.volume) {
      loop.volume = volume;
      loop.handle.setVolume(volume, 0.25);
    }
  }

  /** Gameplay rules: only while playing with a live player. */
  private updateRules(dt: number): void {
    const ctx = this.ctx;
    const player = ctx.player;
    const pos = player.position;
    const playerDt = ctx.time.playerDt;

    // --- fall-out: back to the last safe ground, with fall damage through combat ---
    if (pos.y < this.killY || !Number.isFinite(pos.y)) {
      const safe = this.lastSafe;
      player.teleport(safe);
      const info = clearDamageInfo(this.damage);
      info.amount = FALL_DAMAGE;
      info.type = 'fall';
      info.faction = 'neutral';
      info.weapon = 'world';
      info.point.copy(player.center);
      ctx.combat.applyDamage(player.targetId, info);
      ctx.fx.spawn('respawn', this.tmp.set(safe.x, safe.y + 0.05, safe.z), clearFxOptions(this.fxOpts));
      ctx.audio.play('fallRespawn', this.sound(1, 3));
      return;
    }

    // --- where is the player standing: inside a hazard? on safe ground? ---
    let slag = false;
    let hazardNear = false;
    for (let i = 0; i < this.hazardStates.length; i++) {
      const a = (this.hazardStates[i] as HazardState).desc.aabb;
      if (pos.x < a.minX - 1.5 || pos.x > a.maxX + 1.5 || pos.z < a.minZ - 1.5 || pos.z > a.maxZ + 1.5) continue;
      hazardNear = true;
      if ((this.hazardStates[i] as HazardState).desc.kind === 'slag' && pos.x >= a.minX && pos.x <= a.maxX && pos.z >= a.minZ && pos.z <= a.maxZ && pos.y <= a.maxY) {
        slag = true;
      }
    }
    if (slag !== this.inSlag) {
      this.inSlag = slag;
      player.setSpeedMultiplier('hazard', slag ? SLAG_SPEED_MUL : 1);
    }
    if (player.grounded && !hazardNear && ctx.nav.isWalkable(pos.x, pos.z) && Math.abs(ctx.nav.heightAt(pos.x, pos.z, pos.y) - pos.y) < 0.6) {
      // Never on a jump pad: a respawn there would be thrown straight back into the air.
      let onPad = false;
      for (let i = 0; i < this.padStates.length; i++) {
        const c = (this.padStates[i] as PadState).info;
        const reach = c.radius + 0.5;
        if ((pos.x - c.position.x) * (pos.x - c.position.x) + (pos.z - c.position.z) * (pos.z - c.position.z) < reach * reach) onPad = true;
      }
      if (!onPad) this.lastSafe.copy(pos);
    }

    // --- hazards: neutral world damage every 0.25 s of scaled time ---
    this.hazardClock += dt;
    if (this.hazardClock >= HAZARD_TICK) {
      this.hazardClock = Math.min(this.hazardClock - HAZARD_TICK, HAZARD_TICK);
      this.applyHazardDamage();
    }

    // --- jump pads: launch the grounded player, re-arm half a second later ---
    for (let i = 0; i < this.padStates.length; i++) {
      const pad = this.padStates[i] as PadState;
      if (pad.cooldown > 0) {
        pad.cooldown -= playerDt;
        continue;
      }
      if (!player.grounded) continue;
      const c = pad.info.position;
      const dx = pos.x - c.x;
      const dz = pos.z - c.z;
      if (dx * dx + dz * dz > pad.info.radius * pad.info.radius || Math.abs(pos.y - c.y) > 0.6) continue;
      pad.cooldown = PAD_REARM_SECONDS;
      pad.flash = 1;
      player.launch(pad.info.velocity);
      const opts = clearFxOptions(this.fxOpts);
      const v = pad.info.velocity;
      const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      if (len > 1e-6) opts.dir.set(v.x / len, v.y / len, v.z / len);
      opts.scale = 1.2;
      ctx.fx.spawn('jumpPad', this.tmp.set(c.x, c.y + 0.05, c.z), opts);
      ctx.audio.play('jumpPad', this.sound(1, 2));
    }

    // --- a closed gate touched by the player: denied feedback, at most once per second ---
    if (this.deniedCooldown > 0) this.deniedCooldown -= playerDt;
    else {
      const reach = player.halfWidth + 0.12;
      for (let i = 0; i < this.gateStates.length; i++) {
        const state = this.gateStates[i] as GateState;
        if (state.info.open) continue;
        const a = state.info.aabb;
        if (pos.x + reach < a.minX || pos.x - reach > a.maxX || pos.z + reach < a.minZ || pos.z - reach > a.maxZ) continue;
        if (pos.y > a.maxY || pos.y + player.height < a.minY) continue;
        this.deniedCooldown = GATE_DENIED_INTERVAL;
        const side = pos.x < state.info.position.x ? -1 : 1;
        const hx = side < 0 ? a.minX : a.maxX;
        const hy = clamp(pos.y + player.height * 0.6, a.minY + 0.3, a.maxY - 0.3);
        const hz = clamp(pos.z, a.minZ + 0.3, a.maxZ - 0.3);
        state.pulse = 1;
        state.hitZ = hz;
        state.hitY = hy;
        const opts = clearFxOptions(this.fxOpts);
        opts.normal.set(side, 0, 0);
        opts.dir.set(side, 0, 0);
        const p = this.tmp.set(hx + side * 0.04, hy, hz);
        ctx.fx.spawn('gateDenied', p, opts);
        ctx.audio.playAt('gateDenied', p, this.sound(1, 2));
        break;
      }
    }

    // --- beacons of locked gates: every second blink of the nearest one pings ---
    const blink = Math.floor(this.animTime / BEACON_PERIOD);
    if (blink !== this.beaconIndex) {
      this.beaconIndex = blink;
      if (blink % 2 === 0) {
        let best = BEACON_RANGE * BEACON_RANGE;
        let gate: GateState | null = null;
        for (let i = 0; i < this.gateStates.length; i++) {
          const state = this.gateStates[i] as GateState;
          if (state.info.open) continue;
          const g = state.info.position;
          const d = (g.x - pos.x) * (g.x - pos.x) + (g.z - pos.z) * (g.z - pos.z);
          if (d < best) {
            best = d;
            gate = state;
          }
        }
        if (gate) ctx.audio.playAt('beaconPing', this.tmp.set(gate.info.position.x, GATE_HEIGHT + 1.2, gate.info.position.z), this.sound(0.5, 0));
      }
    }
  }

  /** One hazard tick: the player and every live enemy standing inside an active hazard. */
  private applyHazardDamage(): void {
    const ctx = this.ctx;
    const player = ctx.player;
    const info = clearDamageInfo(this.damage);
    info.type = 'hazard';
    info.faction = 'neutral';
    info.sourceId = 0;
    info.weapon = 'world';
    for (let i = 0; i < this.hazardStates.length; i++) {
      const state = this.hazardStates[i] as HazardState;
      if (!state.info.active) continue;
      const a = state.desc.aabb;
      info.amount = state.info.dps * HAZARD_TICK;
      const p = player.position;
      if (player.alive && p.x >= a.minX && p.x <= a.maxX && p.z >= a.minZ && p.z <= a.maxZ && p.y >= a.minY && p.y <= a.maxY) {
        info.point.copy(player.center);
        ctx.combat.applyDamage(player.targetId, info);
      }
      // A kill may remove the actor from the list while we walk it: go backwards and re-check.
      const list = ctx.enemies.list;
      for (let k = list.length - 1; k >= 0; k--) {
        const enemy = list[k];
        if (!enemy || !enemy.alive || enemy.spawning) continue;
        const e = enemy.position;
        if (e.x < a.minX || e.x > a.maxX || e.z < a.minZ || e.z > a.maxZ || e.y < a.minY || e.y > a.maxY) continue;
        info.point.copy(enemy.aimPoint);
        ctx.combat.applyDamage(enemy.id, info);
      }
    }
  }

  /** How bright the beacon of a locked gate is right now (the same clock the ping follows). */
  beaconLevel(): number {
    const t = (this.animTime % BEACON_PERIOD) / BEACON_PERIOD;
    return t < 0.14 ? 1 : clamp01(1 - (t - 0.14) * 5) * 0.35;
  }
}

/** Assumed player gravity of every pad arc (re-exported for the tests). */
export const PAD_GRAVITY = PLAYER.GRAVITY;
