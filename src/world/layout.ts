/**
 * buildLevel() — the whole of MERIDIAN-7 as plain data. Deterministic, DOM-free and WebGL-free: the
 * running game and the layout tests build the very same level from it.
 */
import type { MinimapRect } from '../core/types';
import { LevelBuilder, MINIMAP_ORDER, greedyRects } from './builder';
import { CHANNEL_FLOOR, MAP, MAP_COLS, MAP_ROWS, chunkOfX } from './defs';
import type { LevelData } from './defs';
import { ZONE_IDS } from '../core/constants';
import { buildPerimeter } from './perimeter';
import { buildDeck } from './zone-deck';
import { buildRefinery } from './zone-refinery';
import { buildSpire } from './zone-spire';

/** Hard cap of the radar data (MinimapData). */
export const MINIMAP_MAX = 400;

/** Floor footprints for the radar: one rectangle per patch of equal level, split by zone. */
function floorRects(data: LevelData): MinimapRect[] {
  const keys = new Int32Array(MAP_COLS * MAP_ROWS);
  for (let r = 0; r < MAP_ROWS; r++) {
    for (let c = 0; c < MAP_COLS; c++) {
      const level = data.levels[r * MAP_COLS + c] as number;
      // The channel is drawn by its hazard rectangles.
      keys[r * MAP_COLS + c] = level === CHANNEL_FLOOR ? 0 : (Math.round(level * 4) + 64) * 4 + chunkOfX(MAP.minX + c + 0.5) + 1;
    }
  }
  const rects: MinimapRect[] = [];
  greedyRects(keys, MAP_COLS, MAP_ROWS, (c0, r0, c1, r1, key) => {
    rects.push({
      minX: MAP.minX + c0,
      minZ: MAP.minZ + r0,
      maxX: MAP.minX + c1,
      maxZ: MAP.minZ + r1,
      kind: 'floor',
      level: (Math.floor(key / 4) - 64) / 4,
      zone: ZONE_IDS[(key % 4) - 1] ?? null,
      gateId: null,
    });
  });
  return rects;
}

/** Sort the radar rectangles into draw order and keep the most important ones under the cap. */
function finishMinimap(data: LevelData): void {
  const all = [...floorRects(data), ...data.minimap];
  const area = (r: MinimapRect): number => (r.maxX - r.minX) * (r.maxZ - r.minZ);
  const byKind = (kind: MinimapRect['kind']): MinimapRect[] => all.filter((r) => r.kind === kind);
  let cover = byKind('cover').sort((a, b) => area(b) - area(a));
  const fixed = all.length - cover.length;
  if (fixed + cover.length > MINIMAP_MAX) cover = cover.slice(0, Math.max(0, MINIMAP_MAX - fixed));
  const out: MinimapRect[] = [];
  for (const kind of MINIMAP_ORDER) out.push(...(kind === 'cover' ? cover : byKind(kind)));
  data.minimap.length = 0;
  data.minimap.push(...out.slice(0, MINIMAP_MAX));
}

export function buildLevel(): LevelData {
  const b = new LevelBuilder();
  buildPerimeter(b);
  buildDeck(b);
  buildRefinery(b);
  buildSpire(b);
  b.finishFloors();
  finishMinimap(b.data);
  return b.data;
}
