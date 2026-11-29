/**
 * World rules against the real collision world and nav grid: gates and zones, hazards, jump pads, the
 * denied feedback, fall-out, ambient loops, reset — and who gets which feedback.
 */
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { COL, ZONE_IDS } from '../core/constants';
import type { SpawnKind, ZoneId } from '../core/types';
import { ALLOC_LIMIT_BYTES, WARM_UP_CALLS, boxOneNumberPerCall, bytesPerCall } from '../physics/heapmeter';
import { solvePadArc } from './arcs';
import { KILL_Y } from './defs';
import { FALL_DAMAGE, GATE_ANIM_SECONDS, HAZARD_SOUND_RANGE, HAZARD_TICK, PAD_REARM_SECONDS, SLAG_SPEED_MUL } from './logic';
import { createWorldHarness } from './testkit';
import { SLAG_DPS, STEAM_DPS } from './zone-refinery';

vi.setConfig({ testTimeout: 120_000 });

const MAIN = 'deck-refinery:main';
const SIDE = 'deck-refinery:side';

describe('world data', () => {
  it('starts with the deck unlocked, every gate closed and the contract lists filled', () => {
    const h = createWorldHarness();
    const { logic } = h;
    expect(logic.zones.map((z) => z.id)).toEqual([...ZONE_IDS]);
    expect(logic.zones.map((z) => z.unlocked)).toEqual([true, false, false]);
    expect(logic.zones.map((z) => z.index)).toEqual([0, 1, 2]);
    expect(logic.zone('refinery').name).toBe('REFINERY');
    expect(logic.gates.length).toBe(4);
    for (const gate of logic.gates) {
      expect(gate.open).toBe(false);
      expect(gate.position.y).toBe(0);
      expect(h.collision.boxes.filter((b) => b.tag === gate.tag).every((b) => b.enabled)).toBe(true);
    }
    expect(logic.playerStart.yaw).toBeCloseTo(-Math.PI / 2);
    expect(logic.bossArena.hoverHeight).toBe(11);
    expect(logic.killY).toBe(KILL_Y);
    expect(logic.cinematicPath.length).toBeGreaterThanOrEqual(5);
    expect(logic.minimap.rects.length).toBeGreaterThan(50);
    expect(logic.minimap.bounds).toBe(logic.bounds);
    // Zone centres are open floor (tools and effects stand there).
    for (const zone of logic.zones) {
      if (zone.id !== 'spire') expect(h.nav.isWalkable(zone.center.x, zone.center.z)).toBe(true);
      expect(logic.zoneAt(zone.center.x, zone.center.z)).toBe(zone.id);
    }
  });

  it('filters spawn points into cached lists', () => {
    const { logic } = createWorldHarness();
    const all = logic.spawnPoints();
    expect(logic.spawnPoints()).toBe(all);
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    for (const zone of ZONE_IDS) {
      expect(logic.spawnPoints(zone, 'ground').length).toBeGreaterThanOrEqual(12);
      expect(logic.spawnPoints(zone, 'air').length).toBeGreaterThanOrEqual(6);
      expect(logic.spawnPoints(zone, 'heavy').length).toBeGreaterThanOrEqual(3);
      expect(logic.spawnPoints(zone, 'heavy')).toBe(logic.spawnPoints(zone, 'heavy'));
      expect(logic.spawnPoints(zone).every((s) => s.zone === zone)).toBe(true);
    }
    expect(logic.spawnPoints(undefined, 'air').every((s) => s.kind === 'air')).toBe(true);
    // Unknown filters give an empty list, never the unfiltered one.
    expect(logic.spawnPoints('moon' as ZoneId)).toEqual([]);
    expect(logic.spawnPoints('deck', 'orbital' as SpawnKind)).toEqual([]);
    const total = ZONE_IDS.reduce((sum, zone) => sum + logic.spawnPoints(zone).length, 0);
    expect(total).toBe(all.length);
  });

  it('answers zoneAt for the whole bounds and null outside', () => {
    const { logic } = createWorldHarness();
    expect(logic.zoneAt(-75, -45)).toBe('deck');
    expect(logic.zoneAt(-25.01, 0)).toBe('deck');
    expect(logic.zoneAt(-24.99, 0)).toBe('refinery');
    expect(logic.zoneAt(29.01, 44)).toBe('spire');
    expect(logic.zoneAt(75, 45)).toBe('spire');
    expect(logic.zoneAt(75.01, 0)).toBeNull();
    expect(logic.zoneAt(0, -45.01)).toBeNull();
    expect(logic.zoneAt(NaN, 0)).toBeNull();
  });

  it('finds real floors only: no gates, clips or railings', () => {
    const { logic } = createWorldHarness();
    expect(logic.groundHeightAt(-50, 0)).toBe(0);
    // Inside a closed gate: the floor, not the top of the field (from the sky: the portal header).
    expect(logic.groundHeightAt(-25, 0, 4.9)).toBe(0);
    expect(logic.groundHeightAt(-25, 0)).toBe(6.8);
    // Tower terrace, and the floor found when searching from below a roof.
    expect(logic.groundHeightAt(-60, 34)).toBe(3);
    expect(logic.groundHeightAt(-60, 34, 2)).toBe(-Infinity);
    // The slag channel bed.
    expect(logic.groundHeightAt(2.5, 0)).toBe(-1);
    // On top of the parapet the invisible clip above it is not a floor.
    expect(logic.groundHeightAt(-74.5, 0)).toBe(2.5);
    expect(logic.groundHeightAt(-200, 0)).toBe(-Infinity);
    // Under a pipe rack: searching from head height finds the floor, from the sky the rack.
    expect(logic.groundHeightAt(-15, 7.5, 3)).toBe(0);
  });

  it('solves each pad arc for the published velocity', () => {
    const { logic } = createWorldHarness();
    expect(logic.jumpPads.length).toBe(5);
    for (const pad of logic.jumpPads) {
      const level = logic.jumpPads.indexOf(pad);
      expect(pad.id).toBe(level);
      const arc = solvePadArc(pad.position, pad.target, 0.1);
      expect(arc.time).toBeGreaterThan(0);
      // Flying the published velocity under player gravity ends on the target.
      const g = 24;
      const vy = pad.velocity.y;
      const dy = pad.target.y - pad.position.y;
      const t = (vy + Math.sqrt(vy * vy - 2 * g * dy)) / g;
      expect(pad.position.x + pad.velocity.x * t).toBeCloseTo(pad.target.x, 6);
      expect(pad.position.z + pad.velocity.z * t).toBeCloseTo(pad.target.z, 6);
      expect(pad.radius).toBeGreaterThan(1);
    }
  });
});

describe('gates and zones', () => {
  it('opens a gate: collision, nav, fx + sound and one gate:state', () => {
    const h = createWorldHarness();
    const { logic } = h;
    const gate = logic.gates.find((g) => g.id === MAIN)!;
    const far = { x: -15, y: 0, z: 0 };
    expect(h.nav.isReachable(logic.playerStart.position, far)).toBe(false);
    logic.setGateOpen(MAIN, true);
    expect(gate.open).toBe(true);
    expect(h.collision.boxes.filter((b) => b.tag === gate.tag).every((b) => !b.enabled)).toBe(true);
    expect(h.nav.isReachable(logic.playerStart.position, far)).toBe(true);
    expect(h.fx.map((f) => f.id)).toEqual(['gateOpen']);
    expect(h.sounds).toEqual([{ id: 'gateOpen', positional: true, x: gate.position.x, y: 2.5, z: gate.position.z }]);
    expect(h.events).toEqual([{ name: 'gate:state', payload: { gateId: MAIN, open: true, from: 'deck', to: 'refinery' } }]);
    // Idempotent.
    logic.setGateOpen(MAIN, true);
    expect(h.events.length).toBe(1);
    expect(h.fx.length).toBe(1);
    // The field dissolves over time; the side gate did not move.
    const state = logic.gateStates.find((s) => s.info.id === MAIN)!;
    expect(state.amount).toBe(0);
    h.step(GATE_ANIM_SECONDS * 0.5);
    expect(state.amount).toBeGreaterThan(0.3);
    expect(state.amount).toBeLessThan(0.7);
    h.step(GATE_ANIM_SECONDS);
    expect(state.amount).toBe(1);
    expect(logic.gateStates.find((s) => s.info.id === SIDE)!.amount).toBe(0);
    // Closing plays the close feedback and blocks again.
    logic.setGateOpen(MAIN, false);
    expect(h.fx.map((f) => f.id)).toContain('gateClose');
    expect(h.nav.isReachable(logic.playerStart.position, far)).toBe(false);
    expect(h.events.length).toBe(2);
  });

  it('skips animation and feedback for instant changes but still emits the event', () => {
    const h = createWorldHarness();
    h.logic.setGateOpen(SIDE, true, true);
    expect(h.fx).toEqual([]);
    expect(h.sounds).toEqual([]);
    expect(h.events.map((e) => e.name)).toEqual(['gate:state']);
    expect(h.logic.gateStates.find((s) => s.info.id === SIDE)!.amount).toBe(1);
    h.logic.setGateOpen('no-such-gate', true);
    expect(h.events.length).toBe(1);
  });

  it('unlocks a zone once: both gates open, zoneUnlock fx + sound, zone:unlocked', () => {
    const h = createWorldHarness();
    const { logic } = h;
    logic.unlockZone('refinery');
    expect(logic.zone('refinery').unlocked).toBe(true);
    expect(logic.zone('spire').unlocked).toBe(false);
    expect(logic.gates.filter((g) => g.open).map((g) => g.id).sort()).toEqual([MAIN, SIDE].sort());
    expect(h.events.map((e) => e.name)).toEqual(['gate:state', 'gate:state', 'zone:unlocked']);
    expect(h.events[2]!.payload).toEqual({ zone: 'refinery', name: 'REFINERY' });
    expect(h.fx.filter((f) => f.id === 'zoneUnlock').length).toBe(1);
    expect(h.fx.filter((f) => f.id === 'gateOpen').length).toBe(2);
    expect(h.sounds.filter((s) => s.id === 'zoneUnlock')).toEqual([{ id: 'zoneUnlock', positional: false, x: 0, y: 0, z: 0 }]);
    // No banner from the world: the announce belongs to the director.
    expect(h.events.some((e) => e.name === 'announce')).toBe(false);
    const count = h.events.length;
    logic.unlockZone('refinery');
    logic.unlockZone('deck');
    expect(h.events.length).toBe(count);
    expect(h.nav.isReachable(logic.playerStart.position, logic.spawnPoints('refinery', 'ground')[0]!.position)).toBe(true);
    expect(h.nav.isReachable(logic.playerStart.position, logic.spawnPoints('spire', 'ground')[0]!.position)).toBe(false);
    logic.unlockZone('spire');
    expect(h.nav.isReachable(logic.playerStart.position, logic.spawnPoints('spire', 'ground')[0]!.position)).toBe(true);
  });

  it('resets silently to the pristine state, any number of times', () => {
    const h = createWorldHarness();
    const { logic } = h;
    logic.unlockZone('refinery');
    logic.unlockZone('spire');
    h.step(3);
    h.fx.length = 0;
    h.sounds.length = 0;
    h.events.length = 0;
    logic.reset();
    expect(h.fx).toEqual([]);
    expect(h.sounds).toEqual([]);
    expect(h.events.map((e) => e.name)).toEqual(['gate:state', 'gate:state', 'gate:state', 'gate:state']);
    expect(logic.zones.map((z) => z.unlocked)).toEqual([true, false, false]);
    for (const state of logic.gateStates) {
      expect(state.info.open).toBe(false);
      expect(state.amount).toBe(0);
    }
    expect(h.collision.boxes.filter((b) => b.tag.startsWith('gate:')).every((b) => b.enabled)).toBe(true);
    expect(h.nav.isReachable(logic.playerStart.position, { x: -15, y: 0, z: 0 })).toBe(false);
    expect(logic.animTime).toBe(0);
    logic.reset();
    logic.reset();
    expect(h.events.length).toBe(4);
    expect(logic.navHints().closedRegions.length).toBe(4);
  });

  it('plays the second run exactly like the first', () => {
    const h = createWorldHarness();
    const run = (): string => {
      h.logic.reset();
      h.fx.length = 0;
      h.sounds.length = 0;
      h.damage.length = 0;
      h.player.position.set(-1, 0, -13);
      h.player.grounded = true;
      h.step(9);
      h.logic.unlockZone('refinery');
      h.step(2);
      return JSON.stringify([h.sounds, h.damage, h.logic.hazards.map((z) => z.active), h.logic.gateStates.map((g) => g.amount)]);
    };
    const first = run();
    expect(run()).toBe(first);
    expect(first).toContain('steamVent');
  });
});

describe('hazards', () => {
  it('ticks slag damage through combat on the player and on every live enemy inside', () => {
    const h = createWorldHarness();
    h.player.position.set(2.5, -1, 0);
    const inSlag = h.addEnemy(3, -1, 5);
    const arriving = h.addEnemy(3, -1, 8, { spawning: true });
    const dead = h.addEnemy(3, -1, 9, { alive: false });
    const onBank = h.addEnemy(-3, 0, 5);
    h.step(1.02);
    const onPlayer = h.damage.filter((d) => d.target === h.player.targetId);
    expect(onPlayer.length).toBe(4);
    for (const d of h.damage) {
      expect(d).toMatchObject({ amount: SLAG_DPS * HAZARD_TICK, type: 'hazard', faction: 'neutral', weapon: 'world', sourceId: 0 });
    }
    expect(h.damage.filter((d) => d.target === inSlag.id).length).toBe(4);
    expect(h.damage.some((d) => d.target === arriving.id || d.target === dead.id || d.target === onBank.id)).toBe(false);
    // Wading slows the player; stepping out hands the level back.
    expect(h.player.speedMultipliers.get('hazard')).toBe(SLAG_SPEED_MUL);
    h.player.position.set(-6, 0, 0);
    h.step(0.1);
    expect(h.player.speedMultipliers.has('hazard')).toBe(false);
    // A player jumping over the channel is not in the slag.
    h.damage.length = 0;
    h.player.position.set(2.5, 0.6, 0);
    h.step(0.6);
    expect(h.damage.filter((d) => d.target === h.player.targetId)).toEqual([]);
  });

  it('survives enemies being removed from the list while it deals damage', () => {
    const h = createWorldHarness();
    for (let i = 0; i < 6; i++) h.addEnemy(2.5, -1, -10 + i);
    const combat = h.ctx.combat as unknown as { applyDamage: (target: number, info: unknown) => unknown };
    const apply = combat.applyDamage.bind(combat);
    combat.applyDamage = (target: number, info: unknown): unknown => {
      // Every hit kills: the manager swap-removes the actor at once.
      const index = h.enemies.findIndex((e) => e.id === target);
      if (index >= 0) {
        h.enemies[index] = h.enemies[h.enemies.length - 1]!;
        h.enemies.pop();
      }
      return apply(target, info);
    };
    h.player.position.set(-40, 0, 0);
    h.step(0.3);
    expect(h.enemies.length).toBe(0);
    expect(h.damage.length).toBe(6);
  });

  it('runs the rules only while playing with a live player', () => {
    const h = createWorldHarness();
    h.player.position.set(2.5, -1, 0);
    h.state.mode = 'gameover';
    h.step(1);
    h.state.mode = 'menu';
    h.step(1);
    expect(h.damage).toEqual([]);
    expect(h.player.speedMultipliers.size).toBe(0);
    h.state.mode = 'playing';
    h.player.alive = false;
    h.step(1);
    expect(h.damage).toEqual([]);
    h.player.alive = true;
    h.step(0.5);
    expect(h.damage.length).toBeGreaterThan(0);
    // Leaving 'playing' hands the speed level back.
    expect(h.player.speedMultipliers.has('hazard')).toBe(true);
    h.state.mode = 'victory';
    h.logic.onModeChange('victory');
    expect(h.player.speedMultipliers.has('hazard')).toBe(false);
  });

  it('cycles steam vents: warning, start sound, puffs, damage only while on', () => {
    const h = createWorldHarness();
    const { logic } = h;
    const index = logic.hazards.findIndex((z) => z.kind === 'steam');
    const vent = logic.hazards[index]!;
    const state = logic.hazardStates[index]!;
    expect(vent.dps).toBe(STEAM_DPS);
    expect(vent.active).toBe(false);
    const cx = (vent.aabb.minX + vent.aabb.maxX) / 2;
    const cz = (vent.aabb.minZ + vent.aabb.maxZ) / 2;
    h.player.position.set(cx, vent.aabb.minY + 0.05, cz);
    // The first vent idles for its whole off time, warns at the end of it, then blows.
    h.step(state.desc.offSeconds - 0.4);
    expect(vent.active).toBe(false);
    expect(state.warning).toBe(true);
    expect(h.damage).toEqual([]);
    h.step(0.6);
    expect(vent.active).toBe(true);
    // Each vent announces itself where it stands; this one exactly once so far.
    const mine = h.sounds.filter((s) => s.id === 'steamVent' && s.x === cx && s.z === cz);
    expect(mine.length).toBe(1);
    expect(mine[0]!.positional).toBe(true);
    h.fx.length = 0;
    h.step(1);
    expect(h.fx.filter((f) => f.id === 'steamVent').length).toBeGreaterThanOrEqual(15);
    // The plume fills the grate: several nozzles per stream tick, every one inside the scalding footprint.
    const plume = h.fx.filter((f) => f.id === 'steamVent' && Math.abs(f.x - cx) <= 1 && Math.abs(f.z - cz) <= 1);
    expect(plume.length).toBeGreaterThanOrEqual(45);
    expect(new Set(plume.map((f) => f.x)).size).toBeGreaterThan(20);
    const ticks = h.damage.filter((d) => d.target === h.player.targetId);
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks[0]!.amount).toBe(STEAM_DPS * HAZARD_TICK);
    h.step(state.desc.onSeconds);
    expect(vent.active).toBe(false);
    const before = h.damage.length;
    h.step(1);
    expect(h.damage.length).toBe(before);
    // Slag never switches off; reset re-arms the cycle.
    expect(logic.hazards.filter((z) => z.kind === 'slag').every((z) => z.active)).toBe(true);
    h.step(state.desc.offSeconds - 1.2);
    expect(vent.active).toBe(true);
    logic.reset();
    expect(vent.active).toBe(false);
  });

  it('draws the discharge of a live arc gap as bolts from post to post inside its damage volume', () => {
    const h = createWorldHarness();
    const index = h.logic.hazards.findIndex((z) => z.kind === 'arc');
    const arc = h.logic.hazards[index]!;
    const state = h.logic.hazardStates[index]!;
    const a = arc.aabb;
    const cz = (a.minZ + a.maxZ) / 2;
    const mine = (): typeof h.bolts => h.bolts.filter((b) => Math.abs(b.from.z - cz) < 1.5 && Math.abs(b.to.z - cz) < 1.5);
    h.player.position.set(a.minX - 6, a.minY + 0.05, cz);
    // Idle, then the warning: sparks at the posts, no discharge yet.
    h.step(state.desc.offSeconds - 0.2);
    expect(arc.active).toBe(false);
    expect(state.warning).toBe(true);
    expect(mine()).toEqual([]);
    h.step(0.2 + state.desc.onSeconds - 0.1);
    expect(arc.active).toBe(true);
    const bolts = mine();
    expect(bolts.length).toBeGreaterThanOrEqual(6);
    for (const bolt of bolts) {
      // From the inner face of one post to the other, anywhere over the height that hurts.
      expect(bolt.from.x).toBe(a.minX);
      expect(bolt.to.x).toBe(a.maxX);
      for (const end of [bolt.from, bolt.to]) {
        expect(end.y).toBeGreaterThan(a.minY);
        expect(end.y).toBeLessThan(a.maxY);
        expect(end.z).toBeGreaterThan(a.minZ);
        expect(end.z).toBeLessThan(a.maxZ);
      }
      // No pooled light (fx owns six of them for the fight) and short enough to flicker.
      expect(bolt.light).toBe(false);
      expect(bolt.seconds).toBeLessThanOrEqual(0.15);
    }
    expect(h.sounds.filter((s) => s.id === 'hazardZap' && s.z === cz).length).toBe(1);
    // Off again: the discharge stops with the damage.
    h.step(0.3);
    expect(arc.active).toBe(false);
    const count = mine().length;
    h.step(1);
    expect(mine().length).toBe(count);
  });

  it('plays hazard one-shots only within earshot of the listener', () => {
    const h = createWorldHarness();
    // At the player start every vent and arc gap is further away than the cut-off.
    for (const state of h.logic.hazardStates) {
      if (state.desc.kind === 'slag') continue;
      expect(Math.hypot(state.desc.fx.x - h.player.position.x, state.desc.fx.z - h.player.position.z)).toBeGreaterThan(HAZARD_SOUND_RANGE);
    }
    h.step(14);
    expect(h.sounds.filter((s) => s.id === 'steamVent' || s.id === 'hazardZap')).toEqual([]);
    expect(h.logic.hazards.some((z) => z.kind !== 'slag' && z.active)).toBe(true);
    // Next to the vents they are heard again.
    h.player.position.set(-1, 0, -9);
    h.step(14);
    expect(h.sounds.filter((s) => s.id === 'steamVent').length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the menu quiet: hazards cycle and puff, but play no one-shots and deal no damage', () => {
    const h = createWorldHarness();
    h.state.mode = 'menu';
    h.step(14);
    expect(h.sounds).toEqual([]);
    expect(h.damage).toEqual([]);
    expect(h.fx.some((f) => f.id === 'steamVent' || f.id === 'hazardArc')).toBe(true);
    expect(h.fx.every((f) => ['steamVent', 'hazardArc', 'sparkShower'].includes(f.id))).toBe(true);
  });
});

describe('jump pads', () => {
  it('launches the grounded player with the pad velocity and re-arms half a second later', () => {
    const h = createWorldHarness();
    const pad = h.logic.jumpPads[0]!;
    h.player.position.copy(pad.position);
    h.player.grounded = true;
    h.step(1 / 60);
    expect(h.player.launches.length).toBe(1);
    expect(h.player.launches[0]!.equals(pad.velocity)).toBe(true);
    expect(h.fx.filter((f) => f.id === 'jumpPad').length).toBe(1);
    expect(h.sounds.filter((s) => s.id === 'jumpPad')).toEqual([{ id: 'jumpPad', positional: false, x: 0, y: 0, z: 0 }]);
    expect(h.logic.padStates[0]!.flash).toBeGreaterThan(0.9);
    // Still standing there (a body that did not leave): nothing until the pad re-arms.
    h.player.grounded = true;
    h.step(PAD_REARM_SECONDS - 0.1);
    expect(h.player.launches.length).toBe(1);
    h.step(0.2);
    expect(h.player.launches.length).toBe(2);
  });

  it('ignores airborne players, players beside the pad and enemies', () => {
    const h = createWorldHarness();
    const pad = h.logic.jumpPads[1]!;
    h.addEnemy(pad.position.x, pad.position.y, pad.position.z);
    h.player.position.set(pad.position.x, pad.position.y + 0.3, pad.position.z);
    h.player.grounded = false;
    h.step(0.5);
    h.player.grounded = true;
    h.player.position.set(pad.position.x + pad.radius + 0.2, pad.position.y, pad.position.z);
    h.step(0.5);
    expect(h.player.launches).toEqual([]);
    expect(h.fx.filter((f) => f.id === 'jumpPad')).toEqual([]);
    h.player.position.set(pad.position.x + pad.radius - 0.2, pad.position.y, pad.position.z);
    h.step(1 / 60);
    expect(h.player.launches.length).toBe(1);
  });
});

describe('closed gates and falling off', () => {
  it('gives the denied feedback at most once per second while the player touches a closed gate', () => {
    const h = createWorldHarness();
    const gate = h.logic.gates.find((g) => g.id === MAIN)!;
    h.player.position.set(gate.aabb.minX - 0.4, 0, 1);
    h.step(2.5);
    const denied = h.fx.filter((f) => f.id === 'gateDenied');
    expect(denied.length).toBe(3);
    expect(h.sounds.filter((s) => s.id === 'gateDenied').length).toBe(3);
    // On the face the player touched, at chest height.
    expect(denied[0]!.x).toBeCloseTo(gate.aabb.minX - 0.04);
    expect(denied[0]!.y).toBeGreaterThan(0.8);
    expect(denied[0]!.z).toBeCloseTo(1);
    expect(h.logic.gateStates.find((s) => s.info.id === MAIN)!.hitZ).toBeCloseTo(1);
    // Standing back, or an open gate: nothing.
    h.fx.length = 0;
    h.player.position.set(gate.aabb.minX - 2, 0, 1);
    h.step(1.5);
    h.logic.setGateOpen(MAIN, true, true);
    h.player.position.set(gate.aabb.minX - 0.4, 0, 1);
    h.step(1.5);
    expect(h.fx.filter((f) => f.id === 'gateDenied')).toEqual([]);
  });

  it('puts a fallen player back on the last safe ground with fall damage through combat', () => {
    const h = createWorldHarness();
    // Walk somewhere safe, then stand in the slag (never a safe place), then drop out of the world.
    h.player.position.set(-40, 0, 6);
    h.step(0.1);
    h.player.position.set(2.5, -1, 30);
    h.step(0.1);
    h.damage.length = 0;
    h.fx.length = 0;
    h.sounds.length = 0;
    h.player.grounded = false;
    h.player.position.set(-40, KILL_Y - 0.5, 6);
    h.step(1 / 60);
    expect(h.player.teleports.length).toBe(1);
    expect(h.player.teleports[0]!.distanceTo(new THREE.Vector3(-40, 0, 6))).toBeLessThan(1e-6);
    expect(h.damage).toEqual([{ target: h.player.targetId, amount: FALL_DAMAGE, type: 'fall', faction: 'neutral', weapon: 'world', sourceId: 0 }]);
    expect(h.fx.map((f) => f.id)).toEqual(['respawn']);
    expect(h.sounds.map((s) => s.id)).toEqual(['fallRespawn']);
    // After a reset the safe ground is the start again.
    h.logic.reset();
    h.player.grounded = false;
    h.player.position.set(0, KILL_Y - 1, 0);
    h.step(1 / 60);
    expect(h.player.teleports[1]!.distanceTo(h.logic.playerStart.position)).toBeLessThan(1e-6);
  });
});

describe('fall-out respawn point', () => {
  it('never remembers a jump pad as safe ground', () => {
    const h = createWorldHarness();
    h.player.position.set(-40, 0, 6);
    h.step(0.1);
    const pad = h.logic.jumpPads[0]!;
    // Standing on the pad (it launches) and on its rim: neither becomes the respawn point.
    h.player.position.copy(pad.position);
    h.player.grounded = true;
    h.step(1 / 60);
    expect(h.player.launches.length).toBe(1);
    h.player.grounded = true;
    h.player.position.set(pad.position.x + pad.radius + 0.3, pad.position.y, pad.position.z);
    h.step(0.1);
    h.player.grounded = false;
    h.player.position.set(0, KILL_Y - 1, 0);
    h.step(1 / 60);
    expect(h.player.teleports.length).toBe(1);
    expect(h.player.teleports[0]!.distanceTo(new THREE.Vector3(-40, 0, 6))).toBeLessThan(1e-6);
  });
});

describe('ambient loops and beacons', () => {
  it('acquires its loops lazily in update, only once audio is unlocked', () => {
    const h = createWorldHarness();
    h.state.audioUnlocked = false;
    h.logic.reset();
    h.step(1);
    expect(h.loops).toEqual([]);
    h.state.audioUnlocked = true;
    h.step(1);
    // Gate hum (a locked gate), pad hum and the slag at once; the steam hiss once a vent blows.
    for (const id of ['gateHum', 'hazardHum', 'jumpPadHum']) expect(h.loops.filter((l) => l.id === id).length).toBe(1);
    h.step(6);
    expect(h.loops.map((l) => l.id).sort()).toEqual(['gateHum', 'hazardHum', 'jumpPadHum', 'steamHiss']);
    // A reset kills every loop on the audio side: they come back by themselves.
    for (const loop of h.loops) loop.active = false;
    h.logic.reset();
    expect(h.loops.length).toBe(4);
    h.step(1);
    expect(h.loops.filter((l) => l.active).length).toBeGreaterThanOrEqual(3);
  });

  it('parks the gate hum on the nearest closed gate and silences it when all are open', () => {
    const h = createWorldHarness();
    h.player.position.set(-30, 0, -28);
    h.step(1);
    const hum = h.loops.find((l) => l.id === 'gateHum')!;
    expect(hum.position.z).toBeCloseTo(-30);
    h.player.position.set(-30, 0, 2);
    h.step(0.1);
    expect(hum.position.z).toBeCloseTo(0);
    expect(hum.volume).toBe(1);
    for (const gate of h.logic.gates) h.logic.setGateOpen(gate.id, true, true);
    h.step(0.2);
    expect(hum.volume).toBe(0);
    // The slag hum follows the listener along the channel.
    const slag = h.loops.find((l) => l.id === 'hazardHum')!;
    h.player.position.set(-6, 0, 33);
    h.step(0.1);
    expect(slag.position.z).toBeCloseTo(33);
    expect(slag.position.x).toBe(0);
  });

  it('pings the beacon of the nearest locked gate, quietly, only within earshot', () => {
    const h = createWorldHarness();
    h.player.position.set(-40, 0, 0);
    h.step(10);
    const pings = h.sounds.filter((s) => s.id === 'beaconPing');
    expect(pings.length).toBe(2);
    expect(pings[0]).toMatchObject({ positional: true, x: -25, z: 0 });
    h.sounds.length = 0;
    h.player.position.set(-70, 0, 30);
    h.step(10);
    expect(h.sounds.filter((s) => s.id === 'beaconPing')).toEqual([]);
  });
});

describe('robustness', () => {
  it('accepts dt = 0 and never produces NaN', () => {
    const h = createWorldHarness();
    h.player.position.set(2.5, -1, 0);
    for (let i = 0; i < 20; i++) h.logic.update(0);
    expect(h.damage).toEqual([]);
    expect(h.logic.animTime).toBe(0);
    h.step(0.5);
    for (const state of h.logic.gateStates) expect(Number.isFinite(state.amount)).toBe(true);
    for (const state of h.logic.hazardStates) expect(Number.isFinite(state.level)).toBe(true);
    // A broken player position is treated as a fall, not propagated.
    h.player.position.set(0, NaN, 0);
    h.step(1 / 60);
    expect(h.player.teleports.length).toBe(1);
    expect(Number.isFinite(h.player.position.y)).toBe(true);
  });

  it('does not allocate in its per-substep update', () => {
    boxOneNumberPerCall(WARM_UP_CALLS);
    expect(bytesPerCall(boxOneNumberPerCall)).toBeGreaterThan(ALLOC_LIMIT_BYTES);
    const h = createWorldHarness();
    // The recording stand-ins allocate by design: silence them.
    const quiet = (): void => {};
    Object.assign(h.ctx.fx, { spawn: quiet, lightningBolt: quiet });
    Object.assign(h.ctx.audio, { play: quiet, playAt: quiet });
    Object.assign(h.ctx.combat, { applyDamage: quiet });
    h.player.launch = quiet;
    h.logic.unlockZone('refinery');
    h.player.position.set(2.5, -1, 0);
    for (let i = 0; i < 8; i++) h.addEnemy(2.5, -1, 4 + i);
    const time = h.ctx.time as unknown as { dt: number; playerDt: number };
    time.dt = 1 / 60;
    time.playerDt = 1 / 60;
    const work = (calls: number): number => {
      for (let i = 0; i < calls; i++) h.logic.update(1 / 60);
      return h.logic.animTime;
    };
    work(WARM_UP_CALLS);
    // Looser than the 2-byte bar of the physics queries: a boxed float or two per substep is noise,
    // an array, closure or vector per substep is not.
    expect(bytesPerCall(work)).toBeLessThan(48);
  });

  it('keeps gate boxes player-, enemy- and shot-proof but see-through', () => {
    const h = createWorldHarness();
    for (const gate of h.logic.gates) {
      const from = { x: gate.aabb.minX - 1.5, y: 1.4, z: gate.position.z };
      const to = { x: gate.aabb.maxX + 1.5, y: 1.4, z: gate.position.z };
      expect(h.collision.lineOfSight(from, to, COL.SIGHT)).toBe(true);
      expect(h.collision.lineOfSight(from, to, COL.ENEMY)).toBe(false);
      expect(h.collision.lineOfSight(from, to, COL.PROJECTILE)).toBe(false);
    }
  });

  it('builds the same world again after a dispose', () => {
    const h = createWorldHarness();
    const describeWorld = (): string =>
      JSON.stringify([
        h.logic.zones.map((z) => [z.id, z.unlocked, z.center.toArray()]),
        h.logic.gates.map((g) => [g.id, g.open, g.position.toArray()]),
        h.logic.jumpPads.map((p) => [p.id, p.velocity.toArray(), p.target.toArray()]),
        h.logic.hazards.map((z) => [z.kind, z.active, z.dps]),
        h.logic.spawnPoints().map((p) => [p.id, p.kind, p.zone, p.position.toArray()]),
        h.logic.dropPads.map((d) => [d.id, d.zone, d.position.toArray()]),
        h.logic.minimap.rects.length,
        h.logic.cinematicPath.length,
        h.logic.gateStates.length,
        h.logic.hazardStates.length,
        h.logic.padStates.length,
      ]);
    const first = describeWorld();
    h.logic.unlockZone('refinery');
    h.step(2);
    h.logic.dispose();
    h.logic.build(h.level);
    h.logic.reset();
    expect(describeWorld()).toBe(first);
    // And it runs: the rules work on the rebuilt lists.
    h.player.position.set(2.5, -1, 0);
    h.damage.length = 0;
    h.step(0.6);
    expect(h.damage.length).toBeGreaterThan(0);
  });

  it('empties its lists on dispose', () => {
    const h = createWorldHarness();
    h.step(1);
    const loops = h.loops.slice();
    h.logic.dispose();
    expect(loops.every((l) => !l.active)).toBe(true);
    expect(h.logic.zones.length + h.logic.gates.length + h.logic.hazards.length + h.logic.jumpPads.length + h.logic.dropPads.length).toBe(0);
    expect(h.logic.spawnPoints().length).toBe(0);
    expect(() => h.logic.navHints()).toThrow();
  });
});
