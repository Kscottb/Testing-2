/**
 * MERIDIAN-7 — the world system. The level is described as plain data (layout.ts and the zone files),
 * poured into the collision world once in init(), run by WorldLogic (zones, gates, hazards, jump pads,
 * fall-out, ambient loops) and drawn by the view (merged batches, instanced props, gate and slag
 * shaders). One root object named 'world' in ctx.scene.
 */
import type { GameContext, GameMode, NavBuildHints, SpawnKind, SpawnPoint, WorldSystem, ZoneId, ZoneInfo } from '../core/types';
import { fillCollision } from './assemble';
import { buildLevel } from './layout';
import { WorldLogic } from './logic';
import { createWorldView } from './view';
import type { WorldView } from './view';

export function createWorldSystem(ctx: GameContext): WorldSystem {
  const logic = new WorldLogic(ctx);
  let view: WorldView | null = null;

  const world: WorldSystem = {
    bounds: logic.bounds,
    zones: logic.zones,
    zone: (id: ZoneId): ZoneInfo => logic.zone(id),
    playerStart: logic.playerStart,
    spawnPoints: (zone?: ZoneId, kind?: SpawnKind): readonly SpawnPoint[] => logic.spawnPoints(zone, kind),
    dropPads: logic.dropPads,
    gates: logic.gates,
    jumpPads: logic.jumpPads,
    hazards: logic.hazards,
    setGateOpen: (id: string, open: boolean, instant?: boolean): void => logic.setGateOpen(id, open, instant),
    unlockZone: (zone: ZoneId): void => logic.unlockZone(zone),
    zoneAt: (x: number, z: number): ZoneId | null => logic.zoneAt(x, z),
    groundHeightAt: (x: number, z: number, fromY?: number): number => logic.groundHeightAt(x, z, fromY),
    bossArena: logic.bossArena,
    cinematicPath: logic.cinematicPath,
    minimap: logic.minimap,
    killY: logic.killY,
    navHints: (): NavBuildHints => logic.navHints(),

    init(): void {
      const level = buildLevel();
      fillCollision(ctx.collision, level);
      logic.build(level);
      view = createWorldView(level, logic);
      ctx.scene.add(view.root);
    },
    reset(): void {
      logic.reset();
      // Show the pristine state at once: reset also runs behind menus where nothing updates.
      view?.update();
    },
    update(dt: number): void {
      logic.update(dt);
      view?.update();
    },
    onModeChange(mode: GameMode): void {
      logic.onModeChange(mode);
    },
    dispose(): void {
      if (view) {
        ctx.scene.remove(view.root);
        view.dispose();
        view = null;
      }
      logic.dispose();
      ctx.collision.clear();
    },
  };
  return world;
}
