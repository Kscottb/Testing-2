/**
 * The two steps that turn the level description into the shared services: filling the CollisionWorld
 * and describing the nav build. The game and the layout tests both go through here.
 */
import type { Aabb, CollisionWorld, NavBuildHints } from '../core/types';
import { BAND_EAST, BAND_WEST, MAP } from './defs';
import type { LevelData } from './defs';
import { PLAYER_START } from './zone-deck';

export const WORLD_BOUNDS: Readonly<Aabb> = {
  minX: MAP.minX,
  minY: MAP.minY,
  minZ: MAP.minZ,
  maxX: MAP.maxX,
  maxY: MAP.maxY,
  maxZ: MAP.maxZ,
};

/** The three zone rectangles: they tile the bounds along X, split in the middle of the wall bands. */
export const ZONE_BOUNDS: readonly Readonly<Aabb>[] = [
  { ...WORLD_BOUNDS, maxX: BAND_WEST.mid },
  { ...WORLD_BOUNDS, minX: BAND_WEST.mid, maxX: BAND_EAST.mid },
  { ...WORLD_BOUNDS, minX: BAND_EAST.mid },
];

/** Add every collision box of the level and finalize. Returns the number of boxes. */
export function fillCollision(collision: CollisionWorld, level: LevelData): number {
  for (const solid of level.solids) collision.addBox(solid);
  collision.finalize();
  return level.solids.length;
}

/** Nav build input; `closedGateIds` lists the gates that are closed at build time. */
export function navHintsFor(level: LevelData, closedGateIds: readonly string[]): NavBuildHints {
  return {
    bounds: WORLD_BOUNDS,
    cellSize: 1,
    zones: [
      { id: 'deck', aabb: ZONE_BOUNDS[0] as Aabb },
      { id: 'refinery', aabb: ZONE_BOUNDS[1] as Aabb },
      { id: 'spire', aabb: ZONE_BOUNDS[2] as Aabb },
    ],
    blocked: level.navBlocked,
    ignoreTags: level.gates.map((g) => g.tag),
    closedRegions: level.gates.filter((g) => closedGateIds.includes(g.id)).map((g) => g.aabb),
    seeds: [{ x: PLAYER_START.x, y: PLAYER_START.y, z: PLAYER_START.z }],
    maxStep: 0.75,
    agentHeight: 1.6,
    agentRadius: 0.4,
  };
}
