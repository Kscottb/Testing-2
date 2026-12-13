/**
 * Test support for the weapons suites: the combat team's test rig (REAL collision, event bus, combat
 * system) with the stand-ins the arsenal needs on top — a player that can be aimed, an input that can be
 * pressed, a render that maps view points, a list of enemies. No DOM, no WebGL. Nothing in the game
 * imports this file.
 */
import * as THREE from 'three';
import { createTestRig } from '../combat/testkit';
import type { TestRig, TestTarget, TargetSpec } from '../combat/testkit';
import type { BoxDesc, EnemyHandle, EventMap, EventName, GameContext, InputAction, Vec3Like } from '../core/types';
import { Arsenal } from './arsenal';
import { makeViewAnchors } from './feed';
import type { ViewAnchors } from './feed';

export interface EventRecord {
  name: EventName;
  payload: Record<string, unknown>;
}

export interface WeaponsRig {
  base: TestRig;
  ctx: GameContext;
  arsenal: Arsenal;
  anchors: ViewAnchors;
  player: {
    aim: THREE.Vector3;
    velocity: THREE.Vector3;
    speed: number;
    grounded: boolean;
    crouching: boolean;
    sliding: boolean;
    sprinting: boolean;
    overclock: { active: boolean };
    recoils: { pitch: number; yaw: number }[];
    ads: { amount: number; zoom: number; moveMul: number };
    speedMultipliers: Record<string, number>;
    impulses: THREE.Vector3[];
    shakes: number[];
  };
  input: { down: Set<InputAction>; pressed: Set<InputAction>; aimAssist: boolean };
  fx: { tracers: number; beams: number; bolts: number };
  /** Every 'weapon:*' event in order. */
  events: EventRecord[];
  enemies: EnemyHandle[];
  /** The action goes down for the next update only (an edge). */
  press(action: InputAction): void;
  hold(action: InputAction, down?: boolean): void;
  /** One substep: weapons, then combat. */
  step(dt?: number): void;
  run(seconds: number, dt?: number): void;
  /** A registered hostile target that is also an enemy (chain lightning sees it). */
  enemy(spec?: TargetSpec): TestTarget;
  /** Payloads of one event name. */
  of<K extends EventName>(name: K): EventMap[K][];
}

const WEAPON_EVENTS: readonly EventName[] = [
  'weapon:fired',
  'weapon:reloadStart',
  'weapon:reloaded',
  'weapon:switched',
  'weapon:unlocked',
  'weapon:empty',
  'weapon:grenade',
  'weapon:melee',
];

/** A rig over the combat test floor; the player stands at (0, 0, 40) looking down -z. */
export function createWeaponsRig(boxes: BoxDesc[] = []): WeaponsRig {
  const base = createTestRig(boxes);
  const ctx = base.ctx;
  base.game.mode = 'playing';
  const player: WeaponsRig['player'] = {
    aim: new THREE.Vector3(0, 0, -1),
    velocity: new THREE.Vector3(),
    speed: 0,
    grounded: true,
    crouching: false,
    sliding: false,
    sprinting: false,
    overclock: { active: false },
    recoils: [],
    ads: { amount: 0, zoom: 1, moveMul: 1 },
    speedMultipliers: {},
    impulses: [],
    shakes: [],
  };
  const combatPlayer = ctx.player;
  const fakePlayer = {
    get eye() {
      return base.player.eye;
    },
    get alive() {
      return base.player.alive;
    },
    get targetId() {
      return base.player.target.id;
    },
    get center() {
      return base.player.target.center;
    },
    get velocity() {
      return player.velocity;
    },
    get speed() {
      return player.speed;
    },
    get grounded() {
      return player.grounded;
    },
    get crouching() {
      return player.crouching;
    },
    get sliding() {
      return player.sliding;
    },
    get sprinting() {
      return player.sprinting;
    },
    yaw: 0,
    pitch: 0,
    overclock: player.overclock,
    getAimRay(origin: THREE.Vector3, dir: THREE.Vector3): void {
      origin.copy(base.player.eye);
      dir.copy(player.aim).normalize();
    },
    addRecoil(pitch: number, yaw: number): void {
      player.recoils.push({ pitch, yaw });
    },
    addShake(trauma: number): void {
      player.shakes.push(trauma);
    },
    addShakeAt(p: Vec3Like, trauma: number, radius: number): void {
      combatPlayer.addShakeAt(p, trauma, radius);
    },
    addImpulse(v: Vec3Like): void {
      player.impulses.push(new THREE.Vector3(v.x, v.y, v.z));
    },
    setAds(amount: number, zoom: number, moveMul: number): void {
      player.ads.amount = amount;
      player.ads.zoom = zoom;
      player.ads.moveMul = moveMul;
    },
    setSpeedMultiplier(source: string, multiplier: number): void {
      player.speedMultipliers[source] = multiplier;
    },
  };
  const open = ctx as unknown as Record<string, unknown>;
  open.player = fakePlayer;

  const input: WeaponsRig['input'] = { down: new Set(), pressed: new Set(), aimAssist: false };
  open.input = {
    isDown: (action: InputAction): boolean => input.down.has(action) || input.pressed.has(action),
    justPressed: (action: InputAction): boolean => input.pressed.has(action),
    get aimAssist() {
      return input.aimAssist;
    },
    rumble(strength: number, seconds: number): void {
      base.input.rumbles.push({ strength, seconds });
    },
  };
  const render = ctx.render as unknown as Record<string, unknown>;
  (render.post as Record<string, number>).adsVignette = 0;
  render.muzzleFlash = (): void => {};
  // The view layer sits on the eye in these tests.
  render.viewToWorld = (view: Vec3Like, out: THREE.Vector3): THREE.Vector3 => out.set(view.x, view.y, view.z).add(base.player.eye);

  const fx: WeaponsRig['fx'] = { tracers: 0, beams: 0, bolts: 0 };
  const fakeFx = ctx.fx as unknown as Record<string, unknown>;
  fakeFx.tracer = (): void => {
    fx.tracers++;
  };
  fakeFx.beam = (): { active: boolean } => {
    fx.beams++;
    return { active: false };
  };
  fakeFx.lightningBolt = (): void => {
    fx.bolts++;
  };
  const enemies: EnemyHandle[] = [];
  open.enemies = {
    queryRadius(center: Vec3Like, radius: number, out: EnemyHandle[]): number {
      out.length = 0;
      for (const e of enemies) {
        if (!e.alive) continue;
        const dx = e.aimPoint.x - center.x;
        const dy = e.aimPoint.y - center.y;
        const dz = e.aimPoint.z - center.z;
        if (dx * dx + dy * dy + dz * dz <= radius * radius) out.push(e);
      }
      return out.length;
    },
  };

  const anchors = makeViewAnchors();
  const arsenal = new Arsenal(ctx, anchors);
  const events: EventRecord[] = [];
  for (const name of WEAPON_EVENTS) {
    ctx.events.on(name, (payload) => events.push({ name, payload: { ...(payload as Record<string, unknown>) } }));
  }
  ctx.events.on('hit:confirmed', (e) => arsenal.hitConfirmed(e.weapon));
  arsenal.reset();

  const rig: WeaponsRig = {
    base,
    ctx,
    arsenal,
    anchors,
    player,
    input,
    fx,
    events,
    enemies,
    press(action: InputAction): void {
      input.pressed.add(action);
    },
    hold(action: InputAction, down = true): void {
      if (down) input.down.add(action);
      else input.down.delete(action);
    },
    step(dt = 1 / 60): void {
      base.time.unscaledDt = dt;
      arsenal.update(dt);
      input.pressed.clear();
      base.step(dt);
    },
    run(seconds: number, dt = 1 / 60): void {
      for (let n = Math.round(seconds / dt); n > 0; n--) rig.step(dt);
    },
    enemy(spec: TargetSpec = {}): TestTarget {
      const target = base.target({ faction: 'enemy', ...spec });
      const handle = {
        id: target.id,
        aimPoint: target.center,
        position: target.center,
        velocity: new THREE.Vector3(),
        get alive() {
          return target.alive;
        },
        spawning: false,
        dying: false,
      } as unknown as EnemyHandle;
      target.enemy = handle;
      enemies.push(handle);
      return target;
    },
    of<K extends EventName>(name: K): EventMap[K][] {
      return events.filter((e) => e.name === name).map((e) => e.payload as EventMap[K]);
    },
  };
  return rig;
}
