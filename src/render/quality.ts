/**
 * Quality helpers: the device rule behind 'auto' and the internal resolution of a preset.
 */
import type { QualityParams, QualityPreset } from '../core/types';

/** What the 'auto' rule looks at (RenderSystem doc: QUALITY). */
export interface DeviceInfo {
  /** `(pointer: coarse)` matches: a phone or tablet. */
  coarsePointer: boolean;
  /** min(screen.width, screen.height) in CSS pixels. */
  screenMin: number;
  /** WEBGL_debug_renderer_info string ('' when unavailable). */
  gpu: string;
}

const WEAK_GPU = /SwiftShader|llvmpipe|Intel|Iris|UHD|Mali|Adreno|PowerVR/;

/** Resolve 'auto' to a preset from the device. */
export function resolveAutoQuality(device: DeviceInfo): QualityPreset {
  if (device.coarsePointer) return device.screenMin < 800 ? 'low' : 'medium';
  return WEAK_GPU.test(device.gpu) ? 'medium' : 'high';
}

/** Read the device facts in a browser; every probe may be missing or throw (sandboxed frames). */
export function readDeviceInfo(gl: WebGL2RenderingContext | WebGLRenderingContext | null): DeviceInfo {
  let coarsePointer = false;
  let screenMin = 1080;
  let gpu = '';
  try {
    coarsePointer = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  } catch {
    coarsePointer = false;
  }
  try {
    const w = Number(screen.width);
    const h = Number(screen.height);
    if (w > 0 && h > 0) screenMin = Math.min(w, h);
  } catch {
    screenMin = 1080;
  }
  try {
    const info = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
    if (gl && info) gpu = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? '');
  } catch {
    gpu = '';
  }
  return { coarsePointer, screenMin, gpu };
}

/**
 * Most pixels a preset renders internally (width * height of the drawing buffer). The pixel-ratio cap of
 * the table alone would still let a 4K monitor ask an integrated GPU for 8 million half-float pixels.
 */
export const PIXEL_BUDGET: Readonly<Record<QualityPreset, number>> = {
  low: 1280 * 720,
  medium: 1920 * 1080,
  high: 2560 * 1440,
  ultra: 3840 * 2160,
};

/**
 * Pixel ratio of the drawing buffer for a canvas of `width` x `height` CSS pixels: the device ratio,
 * capped by the preset, by the preset's pixel budget and by the largest target the GPU can allocate.
 */
export function drawingPixelRatio(
  width: number,
  height: number,
  devicePixelRatio: number,
  params: Readonly<QualityParams>,
  maxTargetSize: number,
): number {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const device = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  let ratio = Math.min(device, params.maxPixelRatio > 0 ? params.maxPixelRatio : 1);
  const budget = PIXEL_BUDGET[params.preset] ?? PIXEL_BUDGET.high;
  ratio = Math.min(ratio, Math.sqrt(budget / (w * h)));
  if (maxTargetSize > 0) ratio = Math.min(ratio, maxTargetSize / w, maxTargetSize / h);
  // Never below a quarter: a huge canvas on a tiny budget still has to be readable.
  return Math.max(0.25, ratio);
}
