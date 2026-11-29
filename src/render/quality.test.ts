import { describe, expect, it } from 'vitest';
import { QUALITY_PRESETS } from '../core/constants';
import { QUALITY } from '../data/quality';
import { PIXEL_BUDGET, drawingPixelRatio, resolveAutoQuality } from './quality';

describe("quality 'auto'", () => {
  it('phones get low, tablets medium', () => {
    expect(resolveAutoQuality({ coarsePointer: true, screenMin: 390, gpu: 'Apple GPU' })).toBe('low');
    expect(resolveAutoQuality({ coarsePointer: true, screenMin: 799, gpu: '' })).toBe('low');
    expect(resolveAutoQuality({ coarsePointer: true, screenMin: 800, gpu: '' })).toBe('medium');
    expect(resolveAutoQuality({ coarsePointer: true, screenMin: 1024, gpu: 'NVIDIA GeForce RTX 4090' })).toBe('medium');
  });

  it('desktops with integrated or software graphics get medium, the rest high', () => {
    for (const gpu of [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)',
      'Intel Iris OpenGL Engine',
      'Mali-G78',
      'Adreno (TM) 740',
      'PowerVR Rogue GE8320',
    ]) {
      expect(resolveAutoQuality({ coarsePointer: false, screenMin: 1080, gpu })).toBe('medium');
    }
    for (const gpu of ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11)', 'AMD Radeon RX 6800 XT', 'Apple M2', '']) {
      expect(resolveAutoQuality({ coarsePointer: false, screenMin: 1080, gpu })).toBe('high');
    }
  });
});

describe('drawingPixelRatio', () => {
  it('is the device ratio capped by the preset', () => {
    expect(drawingPixelRatio(1280, 720, 1, QUALITY.high, 8192)).toBe(1);
    expect(drawingPixelRatio(1280, 720, 2, QUALITY.high, 8192)).toBe(QUALITY.high.maxPixelRatio);
    expect(drawingPixelRatio(1280, 720, 3, QUALITY.ultra, 8192)).toBe(QUALITY.ultra.maxPixelRatio);
    expect(drawingPixelRatio(800, 450, 3, QUALITY.low, 8192)).toBe(QUALITY.low.maxPixelRatio);
  });

  it('never renders more pixels than the budget of the preset', () => {
    for (const preset of QUALITY_PRESETS) {
      for (const [w, h, dpr] of [[1920, 1080, 1], [2560, 1440, 2], [3840, 2160, 1], [5120, 1440, 1.5], [390, 844, 3]] as const) {
        const ratio = drawingPixelRatio(w, h, dpr, QUALITY[preset], 16384);
        expect(w * ratio * (h * ratio)).toBeLessThanOrEqual(PIXEL_BUDGET[preset] * 1.0001);
        expect(ratio).toBeLessThanOrEqual(Math.min(dpr, QUALITY[preset].maxPixelRatio) + 1e-9);
      }
    }
  });

  it('keeps 1080p native on medium and high', () => {
    expect(drawingPixelRatio(1920, 1080, 1, QUALITY.medium, 8192)).toBe(1);
    expect(drawingPixelRatio(1920, 1080, 1, QUALITY.high, 8192)).toBe(1);
  });

  it('respects the largest target the GPU can allocate', () => {
    const ratio = drawingPixelRatio(3000, 1000, 2, QUALITY.ultra, 2048);
    expect(3000 * ratio).toBeLessThanOrEqual(2048 + 1e-6);
  });

  it('tolerates a zero-size canvas and a broken device ratio', () => {
    for (const dpr of [0, -1, Number.NaN, Infinity]) {
      const ratio = drawingPixelRatio(0, 0, dpr, QUALITY.high, 8192);
      expect(Number.isFinite(ratio)).toBe(true);
      expect(ratio).toBeGreaterThan(0);
    }
  });
});
