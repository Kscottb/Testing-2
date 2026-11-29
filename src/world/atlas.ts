/**
 * Layout of the signage atlas (DOM-free): where each stencilled sign lives on the 2048 x 1024 canvas.
 * textures.ts paints it, the mesher maps quads onto it.
 */
import type { SignId } from './defs';

export const ATLAS_WIDTH = 2048;
export const ATLAS_HEIGHT = 1024;

export interface AtlasRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Text lines to stencil, or a named pictogram. */
  text?: readonly string[];
  icon?: 'arrow' | 'arrowUp' | 'voltage' | 'chevrons' | 'cross' | 'solid';
  /** Draw a frame around the region (pads, warnings). */
  frame?: boolean;
}

/** A solid block of paint: rings and painted lines sample its centre. */
export const SOLID_REGION: AtlasRegion = { x: 1960, y: 936, w: 72, h: 72, icon: 'solid' };

export const ATLAS: Readonly<Record<SignId, AtlasRegion>> = {
  pad07: { x: 8, y: 8, w: 700, h: 400, text: ['07'] },
  deck: { x: 720, y: 8, w: 840, h: 140, text: ['LANDING DECK'] },
  refinery: { x: 720, y: 156, w: 840, h: 140, text: ['REFINERY'] },
  spire: { x: 720, y: 304, w: 840, h: 140, text: ['CORE SPIRE'] },
  meridian: { x: 8, y: 416, w: 700, h: 130, text: ['MERIDIAN-7'] },
  slag: { x: 8, y: 554, w: 700, h: 160, text: ['MOLTEN SLAG'], frame: true },
  core: { x: 8, y: 722, w: 700, h: 176, text: ['CORE CRADLE', 'KEEP CLEAR'], frame: true },
  keepClear: { x: 720, y: 452, w: 560, h: 140, text: ['KEEP CLEAR'] },
  gateSide: { x: 720, y: 600, w: 644, h: 140, text: ['SERVICE GATE'] },
  gateMain: { x: 720, y: 748, w: 644, h: 140, text: ['MAIN GATE'] },
  steam: { x: 8, y: 906, w: 420, h: 112, text: ['STEAM VENT'] },
  noStep: { x: 436, y: 906, w: 272, h: 112, text: ['NO STEP'] },
  jump: { x: 720, y: 896, w: 420, h: 112, text: ['LAUNCH'] },
  arrow: { x: 1572, y: 8, w: 300, h: 160, icon: 'arrow' },
  arrowUp: { x: 1572, y: 176, w: 220, h: 220, icon: 'arrowUp' },
  voltage: { x: 1800, y: 176, w: 220, h: 220, icon: 'voltage' },
  chevrons: { x: 1572, y: 404, w: 260, h: 260, icon: 'chevrons' },
  cross: { x: 1840, y: 404, w: 180, h: 180, icon: 'cross' },
  dropA: { x: 1372, y: 600, w: 190, h: 190, text: ['A'], frame: true },
  dropB: { x: 1570, y: 672, w: 190, h: 190, text: ['B'], frame: true },
  dropC: { x: 1768, y: 672, w: 190, h: 190, text: ['C'], frame: true },
  num1: { x: 1148, y: 896, w: 120, h: 120, text: ['1'] },
  num2: { x: 1276, y: 896, w: 120, h: 120, text: ['2'] },
  num3: { x: 1404, y: 896, w: 120, h: 120, text: ['3'] },
  num4: { x: 1532, y: 896, w: 120, h: 120, text: ['4'] },
  num5: { x: 1660, y: 896, w: 120, h: 120, text: ['5'] },
  num6: { x: 1788, y: 896, w: 120, h: 120, text: ['6'] },
};

/** UV rectangle of a region: [u0, v0, u1, v1] with v0 at the bottom of the sign. */
export function atlasUv(region: AtlasRegion, inset = 1): [number, number, number, number] {
  return [
    (region.x + inset) / ATLAS_WIDTH,
    1 - (region.y + region.h - inset) / ATLAS_HEIGHT,
    (region.x + region.w - inset) / ATLAS_WIDTH,
    1 - (region.y + inset) / ATLAS_HEIGHT,
  ];
}
