/**
 * Procedural textures of the rig, painted on canvases in init(): hull panels, deck tread plate,
 * grating, hazard stripes, container and crate skins, and the stencilled signage atlas. Every surface
 * gets albedo + a normal map (Sobel of its height canvas) + roughness. Deterministic: a fixed seed.
 */
import * as THREE from 'three';
import { createRng } from '../core/rng';
import type { Rng } from '../core/types';
import { ATLAS, ATLAS_HEIGHT, ATLAS_WIDTH, SOLID_REGION } from './atlas';
import type { AtlasRegion } from './atlas';

export interface SurfaceMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface WorldTextures {
  panel: SurfaceMaps;
  plate: SurfaceMaps;
  grate: SurfaceMaps;
  hazard: SurfaceMaps;
  container: SurfaceMaps;
  crate: SurfaceMaps;
  atlas: THREE.CanvasTexture;
  dispose(): void;
}

type Ctx2D = CanvasRenderingContext2D;

function canvas(width: number, height: number): [HTMLCanvasElement, Ctx2D] {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('2D canvas is not available');
  return [c, g];
}

function texture(source: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(source);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

const grey = (v: number): string => {
  const c = Math.max(0, Math.min(255, Math.round(v)));
  return `rgb(${c},${c},${c})`;
};

/** Tangent-space normal map from a height canvas (white = high), wrapping at the edges. */
function normalFromHeight(height: HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const w = height.width;
  const h = height.height;
  const src = (height.getContext('2d') as Ctx2D).getImageData(0, 0, w, h).data;
  const [out, g] = canvas(w, h);
  const image = g.createImageData(w, h);
  const dst = image.data;
  const at = (x: number, y: number): number => (src[(((y + h) % h) * w + ((x + w) % w)) * 4] as number) / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const dy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      // Canvas rows run downward while the texture's V runs upward (flipY): dy keeps its sign for +V up.
      let nx = -dx * strength;
      let ny = dy * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      nx *= inv;
      ny *= inv;
      const i = (y * w + x) * 4;
      dst[i] = Math.round((nx * 0.5 + 0.5) * 255);
      dst[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dst[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      dst[i + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  return out;
}

/** Soft tiling value noise drawn as translucent blotches (grime, tone variation). */
function blotches(g: Ctx2D, rng: Rng, size: number, count: number, radius: [number, number], shade: [number, number], alpha: number): void {
  for (let i = 0; i < count; i++) {
    const x = rng.next() * size;
    const y = rng.next() * size;
    const r = radius[0] + rng.next() * (radius[1] - radius[0]);
    const v = shade[0] + rng.next() * (shade[1] - shade[0]);
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
        const grad = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grad.addColorStop(0, `rgba(${v},${v},${v},${alpha})`);
        grad.addColorStop(1, `rgba(${v},${v},${v},0)`);
        g.fillStyle = grad;
        g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
}

/** Fine grain over the whole canvas. */
function grain(g: Ctx2D, rng: Rng, w: number, h: number, amount: number): void {
  const image = g.getImageData(0, 0, w, h);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rng.next() - 0.5) * amount;
    d[i] = Math.max(0, Math.min(255, (d[i] as number) + n));
    d[i + 1] = Math.max(0, Math.min(255, (d[i + 1] as number) + n));
    d[i + 2] = Math.max(0, Math.min(255, (d[i + 2] as number) + n));
  }
  g.putImageData(image, 0, 0);
}

function maps(albedo: HTMLCanvasElement, height: HTMLCanvasElement, rough: HTMLCanvasElement, strength: number): SurfaceMaps {
  return { map: texture(albedo, true), normalMap: texture(normalFromHeight(height, strength), false), roughnessMap: texture(rough, false) };
}

/**
 * Hull plating (4 m tile): a near-white detail map (the material colour tints it) made of large
 * 2 m x 4 m plates with fine welded seams, sparse rivets, chipped edges and rain streaks.
 */
function panelMaps(rng: Rng): SurfaceMaps {
  const S = 512;
  const [albedo, a] = canvas(S, S);
  const [height, hg] = canvas(S, S);
  const [rough, r] = canvas(S, S);
  a.fillStyle = grey(228);
  a.fillRect(0, 0, S, S);
  hg.fillStyle = grey(150);
  hg.fillRect(0, 0, S, S);
  r.fillStyle = grey(170);
  r.fillRect(0, 0, S, S);
  blotches(a, rng, S, 60, [40, 150], [170, 205], 0.13);
  blotches(a, rng, S, 22, [50, 130], [250, 255], 0.16);
  blotches(r, rng, S, 60, [20, 90], [100, 230], 0.25);
  // Two plates across, one seam line through the middle of the tile height (stiffener).
  const pw = S / 2;
  for (let col = 0; col < 2; col++) {
    const x = col * pw;
    const tone = (rng.next() - 0.5) * 10;
    a.fillStyle = tone > 0 ? `rgba(255,255,255,${tone / 90})` : `rgba(60,70,78,${-tone / 90})`;
    a.fillRect(x, 0, pw, S);
    // Vertical weld seam: a thin dark line with a soft shoulder.
    a.fillStyle = 'rgba(52,58,64,0.5)';
    a.fillRect(x, 0, 1.5, S);
    a.fillStyle = 'rgba(52,58,64,0.12)';
    a.fillRect(x - 2, 0, 5.5, S);
    hg.fillStyle = grey(70);
    hg.fillRect(x - 0.5, 0, 2.5, S);
    r.fillStyle = grey(225);
    r.fillRect(x - 1, 0, 3.5, S);
    // Rivets beside the seam, every 25 cm.
    for (let k = 0; k < 16; k++) {
      const ry = 16 + k * 32;
      for (const rx of [x + 9, x + pw - 8]) {
        hg.fillStyle = grey(215);
        hg.beginPath();
        hg.arc(rx, ry, 2, 0, Math.PI * 2);
        hg.fill();
        a.fillStyle = 'rgba(70,76,82,0.22)';
        a.beginPath();
        a.arc(rx, ry + 0.6, 2.2, 0, Math.PI * 2);
        a.fill();
      }
    }
    // Chipped paint along the seam.
    for (let k = 0; k < 34; k++) {
      const cy = rng.next() * S;
      a.fillStyle = `rgba(${86 + rng.int(0, 40)},${90 + rng.int(0, 40)},${94 + rng.int(0, 40)},${0.25 + rng.next() * 0.35})`;
      a.fillRect(x + 1 + rng.next() * 4, cy, 1 + rng.next() * 3, 1.5 + rng.next() * 8);
    }
  }
  // Horizontal stiffener lines at the tile edge and its middle: very fine.
  for (const y of [0, S / 2]) {
    a.fillStyle = 'rgba(52,58,64,0.3)';
    a.fillRect(0, y, S, 1.2);
    hg.fillStyle = grey(95);
    hg.fillRect(0, y, S, 2);
    for (let k = 0; k < 26; k++) {
      const cx = rng.next() * S;
      a.fillStyle = `rgba(90,94,98,${0.2 + rng.next() * 0.3})`;
      a.fillRect(cx, y + 1 + rng.next() * 3, 2 + rng.next() * 12, 1 + rng.next() * 2.5);
    }
  }
  // Rain streaks (V is up on walls): thin and faint, running down from the stiffeners.
  for (let k = 0; k < 90; k++) {
    const x = rng.next() * S;
    const y = (rng.next() < 0.5 ? 0 : S / 2) + 2;
    const len = 30 + rng.next() * 150;
    const grad = a.createLinearGradient(0, y, 0, y + len);
    const dark = rng.next() < 0.75;
    grad.addColorStop(0, dark ? 'rgba(70,70,66,0.22)' : 'rgba(255,255,255,0.25)');
    grad.addColorStop(1, 'rgba(70,70,66,0)');
    a.fillStyle = grad;
    a.fillRect(x, y, 1.2 + rng.next() * 3, len);
  }
  grain(a, rng, S, S, 9);
  grain(r, rng, S, S, 26);
  return maps(albedo, height, rough, 1.3);
}

/** Deck tread plate (2 m tile): fine raised studs, 1 m plate joints, scuffs and stains. */
function plateMaps(rng: Rng): SurfaceMaps {
  const S = 512;
  const [albedo, a] = canvas(S, S);
  const [height, hg] = canvas(S, S);
  const [rough, r] = canvas(S, S);
  a.fillStyle = grey(212);
  a.fillRect(0, 0, S, S);
  hg.fillStyle = grey(100);
  hg.fillRect(0, 0, S, S);
  r.fillStyle = grey(158);
  r.fillRect(0, 0, S, S);
  blotches(a, rng, S, 90, [30, 140], [140, 195], 0.18);
  blotches(a, rng, S, 24, [30, 90], [245, 255], 0.14);
  blotches(r, rng, S, 70, [20, 110], [80, 240], 0.3);
  // Studs: 5 cm lozenges in two alternating orientations.
  const n = 40;
  const step = S / n;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const cx = (i + 0.5) * step;
      const cy = (j + 0.5) * step;
      const angle = (i + j) % 2 === 0 ? Math.PI / 4 : -Math.PI / 4;
      for (const [g, style] of [
        [hg, grey(205)],
        [a, 'rgba(255,255,255,0.1)'],
        [r, 'rgba(90,90,90,0.4)'],
      ] as const) {
        g.save();
        g.translate(cx, cy);
        g.rotate(angle);
        g.fillStyle = style;
        g.beginPath();
        g.ellipse(0, 0, step * 0.42, step * 0.13, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
    }
  }
  // Plate joints every metre.
  for (const g of [a, hg, r]) {
    g.fillStyle = g === a ? 'rgba(36,40,44,0.5)' : g === hg ? grey(30) : grey(235);
    const w = g === a ? 1.6 : 3;
    for (let k = 0; k < 2; k++) {
      g.fillRect(0, k * (S / 2), S, w);
      g.fillRect(k * (S / 2), 0, w, S);
    }
  }
  // Scuffs: short bright scratches in random directions, and a few dark drag marks.
  for (let k = 0; k < 160; k++) {
    const x = rng.next() * S;
    const y = rng.next() * S;
    const ang = rng.next() * Math.PI;
    const len = 6 + rng.next() * 34;
    a.strokeStyle = rng.next() < 0.7 ? `rgba(255,255,255,${0.06 + rng.next() * 0.14})` : `rgba(30,34,38,${0.1 + rng.next() * 0.2})`;
    a.lineWidth = 0.6 + rng.next() * 1.2;
    a.beginPath();
    a.moveTo(x, y);
    a.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    a.stroke();
  }
  grain(a, rng, S, S, 12);
  grain(r, rng, S, S, 30);
  return maps(albedo, height, rough, 1.1);
}

/** Grating (1 m tile): bearing bars over dark gaps. */
function grateMaps(rng: Rng): SurfaceMaps {
  const S = 256;
  const [albedo, a] = canvas(S, S);
  const [height, hg] = canvas(S, S);
  const [rough, r] = canvas(S, S);
  a.fillStyle = grey(26);
  a.fillRect(0, 0, S, S);
  hg.fillStyle = grey(0);
  hg.fillRect(0, 0, S, S);
  r.fillStyle = grey(230);
  r.fillRect(0, 0, S, S);
  const n = 16;
  const cell = S / n;
  for (let i = 0; i < n; i++) {
    // Bearing bars one way, thinner cross rods the other.
    a.fillStyle = grey(196 + rng.int(-10, 10));
    a.fillRect(i * cell + cell * 0.32, 0, cell * 0.36, S);
    hg.fillStyle = grey(255);
    hg.fillRect(i * cell + cell * 0.32, 0, cell * 0.36, S);
    r.fillStyle = grey(120);
    r.fillRect(i * cell + cell * 0.32, 0, cell * 0.36, S);
  }
  for (let j = 0; j < n / 2; j++) {
    a.fillStyle = grey(168);
    a.fillRect(0, j * cell * 2 + cell * 0.8, S, cell * 0.3);
    hg.fillStyle = grey(190);
    hg.fillRect(0, j * cell * 2 + cell * 0.8, S, cell * 0.3);
    r.fillStyle = grey(130);
    r.fillRect(0, j * cell * 2 + cell * 0.8, S, cell * 0.3);
  }
  // Frame of the 1 m panel.
  for (const g of [a, hg, r]) {
    g.strokeStyle = g === a ? grey(214) : g === hg ? grey(255) : grey(110);
    g.lineWidth = 7;
    g.strokeRect(0, 0, S, S);
  }
  blotches(a, rng, S, 20, [20, 70], [40, 90], 0.2);
  grain(a, rng, S, S, 12);
  return maps(albedo, height, rough, 2.6);
}

/** Hazard stripes (1 m tile): worn yellow / black diagonals. */
function hazardMaps(rng: Rng, yellow: number): SurfaceMaps {
  const S = 256;
  const [albedo, a] = canvas(S, S);
  const [height, hg] = canvas(S, S);
  const [rough, r] = canvas(S, S);
  const yr = (yellow >> 16) & 255;
  const yg = (yellow >> 8) & 255;
  const yb = yellow & 255;
  a.fillStyle = `rgb(${yr},${yg},${yb})`;
  a.fillRect(0, 0, S, S);
  hg.fillStyle = grey(128);
  hg.fillRect(0, 0, S, S);
  r.fillStyle = grey(160);
  r.fillRect(0, 0, S, S);
  a.fillStyle = 'rgb(24,26,28)';
  const band = S / 4;
  for (let k = -4; k < 8; k++) {
    a.beginPath();
    a.moveTo(k * band * 2, 0);
    a.lineTo(k * band * 2 + band, 0);
    a.lineTo(k * band * 2 + band - S, S);
    a.lineTo(k * band * 2 - S, S);
    a.closePath();
    a.fill();
  }
  // Wear: scraped patches down to dark metal and dusty highlights.
  for (let k = 0; k < 260; k++) {
    const x = rng.next() * S;
    const y = rng.next() * S;
    a.fillStyle = rng.next() < 0.6 ? `rgba(46,48,50,${0.25 + rng.next() * 0.5})` : `rgba(235,225,200,${0.1 + rng.next() * 0.2})`;
    a.fillRect(x, y, 1 + rng.next() * 10, 1 + rng.next() * 3);
    hg.fillStyle = grey(90 + rng.int(0, 60));
    hg.fillRect(x, y, 1 + rng.next() * 8, 1 + rng.next() * 3);
  }
  blotches(a, rng, S, 24, [20, 80], [60, 110], 0.18);
  blotches(r, rng, S, 30, [20, 70], [90, 240], 0.3);
  grain(a, rng, S, S, 14);
  return maps(albedo, height, rough, 1.4);
}

/**
 * Container skin (512 x 256, one long side): corrugation ribs, corner posts, grime. A near-white detail
 * map: the instance colour is the livery.
 */
function containerMaps(rng: Rng): SurfaceMaps {
  const W = 512;
  const H = 256;
  const [albedo, a] = canvas(W, H);
  const [height, hg] = canvas(W, H);
  const [rough, r] = canvas(W, H);
  a.fillStyle = grey(222);
  a.fillRect(0, 0, W, H);
  r.fillStyle = grey(150);
  r.fillRect(0, 0, W, H);
  // Corrugation: 32 ribs with a smooth profile.
  const ribs = 32;
  const rw = W / ribs;
  for (let x = 0; x < W; x++) {
    const p = (x % rw) / rw;
    const v = p < 0.5 ? 0.5 - 0.5 * Math.cos(p * 2 * Math.PI * 2) : 0;
    hg.fillStyle = grey(60 + v * 180);
    hg.fillRect(x, 0, 1, H);
    a.fillStyle = `rgba(20,24,28,${(1 - v) * 0.13})`;
    a.fillRect(x, 0, 1, H);
  }
  // Top and bottom rails, corner posts (flat).
  for (const g of [a, hg]) {
    g.fillStyle = g === a ? grey(196) : grey(235);
    g.fillRect(0, 0, W, 16);
    g.fillRect(0, H - 18, W, 18);
    g.fillRect(0, 0, 14, H);
    g.fillRect(W - 14, 0, 14, H);
  }
  a.strokeStyle = 'rgba(30,34,38,0.6)';
  a.lineWidth = 2;
  a.strokeRect(1, 1, W - 2, H - 2);
  // Rust and grime creeping up from the bottom rail, streaks from the top.
  for (let k = 0; k < 90; k++) {
    const x = rng.next() * W;
    const len = 10 + rng.next() * 70;
    const grad = a.createLinearGradient(0, H - 18, 0, H - 18 - len);
    grad.addColorStop(0, `rgba(88,58,42,${0.2 + rng.next() * 0.3})`);
    grad.addColorStop(1, 'rgba(88,58,42,0)');
    a.fillStyle = grad;
    a.fillRect(x, H - 18 - len, 2 + rng.next() * 6, len);
  }
  for (let k = 0; k < 60; k++) {
    const x = rng.next() * W;
    const len = 20 + rng.next() * 120;
    const grad = a.createLinearGradient(0, 16, 0, 16 + len);
    grad.addColorStop(0, `rgba(40,42,44,${0.14 + rng.next() * 0.2})`);
    grad.addColorStop(1, 'rgba(40,42,44,0)');
    a.fillStyle = grad;
    a.fillRect(x, 16, 1.5 + rng.next() * 3, len);
  }
  blotches(a, rng, W, 30, [30, 110], [120, 190], 0.14);
  blotches(r, rng, W, 50, [20, 90], [80, 240], 0.3);
  // A stencilled code block on a paint patch.
  a.fillStyle = 'rgba(245,245,240,0.8)';
  a.fillRect(W * 0.62, H * 0.2, W * 0.24, H * 0.2);
  a.fillStyle = 'rgba(30,34,38,0.85)';
  a.font = 'bold 30px "Arial Narrow", "Liberation Sans Narrow", "DejaVu Sans Condensed", Arial, sans-serif';
  a.textBaseline = 'middle';
  a.fillText('M7  4410', W * 0.635, H * 0.3);
  grain(a, rng, W, H, 12);
  grain(r, rng, W, H, 24);
  return maps(albedo, height, rough, 3);
}

/** Crate skin (one face): framed panel with a cross brace, latches and a hazard corner. */
function crateMaps(rng: Rng): SurfaceMaps {
  const S = 256;
  const [albedo, a] = canvas(S, S);
  const [height, hg] = canvas(S, S);
  const [rough, r] = canvas(S, S);
  a.fillStyle = grey(214);
  a.fillRect(0, 0, S, S);
  hg.fillStyle = grey(110);
  hg.fillRect(0, 0, S, S);
  r.fillStyle = grey(165);
  r.fillRect(0, 0, S, S);
  blotches(a, rng, S, 26, [20, 90], [130, 190], 0.18);
  // Raised frame.
  const f = 26;
  for (const g of [a, hg]) {
    g.fillStyle = g === a ? grey(182) : grey(230);
    g.fillRect(0, 0, S, f);
    g.fillRect(0, S - f, S, f);
    g.fillRect(0, 0, f, S);
    g.fillRect(S - f, 0, f, S);
  }
  // Recessed panel with two diagonal braces.
  hg.strokeStyle = grey(210);
  a.strokeStyle = grey(190);
  for (const g of [a, hg]) {
    g.lineWidth = 16;
    g.beginPath();
    g.moveTo(f, f);
    g.lineTo(S - f, S - f);
    g.moveTo(S - f, f);
    g.lineTo(f, S - f);
    g.stroke();
  }
  a.strokeStyle = 'rgba(30,34,38,0.55)';
  a.lineWidth = 2;
  a.strokeRect(f, f, S - 2 * f, S - 2 * f);
  a.strokeRect(1, 1, S - 2, S - 2);
  // Corner bolts.
  for (const [bx, by] of [
    [f / 2, f / 2],
    [S - f / 2, f / 2],
    [f / 2, S - f / 2],
    [S - f / 2, S - f / 2],
  ] as const) {
    hg.fillStyle = grey(255);
    hg.beginPath();
    hg.arc(bx, by, 6, 0, Math.PI * 2);
    hg.fill();
    a.fillStyle = 'rgba(40,44,48,0.5)';
    a.beginPath();
    a.arc(bx, by, 6, 0, Math.PI * 2);
    a.fill();
  }
  // Scratches.
  for (let k = 0; k < 60; k++) {
    a.strokeStyle = `rgba(${rng.next() < 0.5 ? '255,255,255' : '40,44,48'},${0.1 + rng.next() * 0.25})`;
    a.lineWidth = 0.6 + rng.next() * 1.2;
    const x = rng.next() * S;
    const y = rng.next() * S;
    a.beginPath();
    a.moveTo(x, y);
    a.lineTo(x + (rng.next() - 0.5) * 50, y + (rng.next() - 0.5) * 50);
    a.stroke();
  }
  blotches(r, rng, S, 30, [20, 70], [90, 240], 0.3);
  grain(a, rng, S, S, 12);
  return maps(albedo, height, rough, 2.4);
}

const STENCIL_FONT = '"Arial Narrow", "Liberation Sans Narrow", "DejaVu Sans Condensed", "Roboto Condensed", Arial, sans-serif';

/** Draw stencilled text lines into a region: bold condensed capitals with bridges cut through them. */
function stencilText(g: Ctx2D, region: AtlasRegion, lines: readonly string[]): void {
  const pad = region.frame ? 20 : 8;
  const lineHeight = (region.h - pad * 2) / lines.length;
  lines.forEach((line, index) => {
    let size = lineHeight * 0.98;
    g.font = `bold ${size}px ${STENCIL_FONT}`;
    const spacing = size * 0.06;
    const measure = (): number => {
      let total = 0;
      for (const ch of line) total += g.measureText(ch).width + spacing;
      return total - spacing;
    };
    let width = measure();
    const avail = region.w - pad * 2;
    if (width > avail) {
      size *= avail / width;
      g.font = `bold ${size}px ${STENCIL_FONT}`;
      width = measure();
    }
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    const cy = region.y + pad + lineHeight * (index + 0.5) + size * 0.04;
    let x = region.x + (region.w - width) / 2;
    for (const ch of line) {
      const w = g.measureText(ch).width;
      g.fillStyle = '#fff';
      g.fillText(ch, x, cy);
      // Stencil bridges: one vertical slit through the body of round or closed glyphs.
      if (!'ILT1-. /'.includes(ch)) {
        g.save();
        g.globalCompositeOperation = 'destination-out';
        g.fillStyle = '#000';
        g.fillRect(x + w * 0.5 - size * 0.022, cy - size * 0.6, size * 0.044, size * 1.2);
        g.restore();
      }
      x += w + size * 0.06;
    }
  });
}

function drawIcon(g: Ctx2D, region: AtlasRegion): void {
  const { x, y, w, h } = region;
  const cx = x + w / 2;
  const cy = y + h / 2;
  g.fillStyle = '#fff';
  g.strokeStyle = '#fff';
  g.lineJoin = 'miter';
  switch (region.icon) {
    case 'solid':
      g.fillRect(x, y, w, h);
      break;
    case 'arrow': {
      // Points along +X of the sign.
      const t = h * 0.16;
      g.beginPath();
      g.moveTo(x + w * 0.06, cy - t);
      g.lineTo(x + w * 0.58, cy - t);
      g.lineTo(x + w * 0.58, cy - h * 0.4);
      g.lineTo(x + w * 0.96, cy);
      g.lineTo(x + w * 0.58, cy + h * 0.4);
      g.lineTo(x + w * 0.58, cy + t);
      g.lineTo(x + w * 0.06, cy + t);
      g.closePath();
      g.fill();
      break;
    }
    case 'arrowUp': {
      // Points along +Y of the sign (up the wall / forward on a floor).
      const t = w * 0.15;
      g.beginPath();
      g.moveTo(cx - t, y + h * 0.94);
      g.lineTo(cx - t, y + h * 0.48);
      g.lineTo(cx - w * 0.4, y + h * 0.48);
      g.lineTo(cx, y + h * 0.06);
      g.lineTo(cx + w * 0.4, y + h * 0.48);
      g.lineTo(cx + t, y + h * 0.48);
      g.lineTo(cx + t, y + h * 0.94);
      g.closePath();
      g.fill();
      break;
    }
    case 'chevrons': {
      // Three chevrons pointing along +X.
      g.lineWidth = w * 0.09;
      for (let k = 0; k < 3; k++) {
        const ox = x + w * (0.14 + k * 0.27);
        g.beginPath();
        g.moveTo(ox, y + h * 0.14);
        g.lineTo(ox + w * 0.2, cy);
        g.lineTo(ox, y + h * 0.86);
        g.stroke();
      }
      break;
    }
    case 'voltage': {
      // Warning triangle with a bolt cut out.
      g.beginPath();
      g.moveTo(cx, y + h * 0.05);
      g.lineTo(x + w * 0.97, y + h * 0.93);
      g.lineTo(x + w * 0.03, y + h * 0.93);
      g.closePath();
      g.fill();
      g.save();
      g.globalCompositeOperation = 'destination-out';
      g.beginPath();
      g.moveTo(cx - w * 0.2, y + h * 0.82);
      g.lineTo(cx + w * 0.2, y + h * 0.82);
      g.lineTo(cx, y + h * 0.36);
      g.closePath();
      g.fill();
      g.restore();
      g.beginPath();
      g.moveTo(cx + w * 0.03, y + h * 0.42);
      g.lineTo(cx - w * 0.06, y + h * 0.62);
      g.lineTo(cx + w * 0.01, y + h * 0.62);
      g.lineTo(cx - w * 0.04, y + h * 0.8);
      g.lineTo(cx + w * 0.07, y + h * 0.57);
      g.lineTo(cx, y + h * 0.57);
      g.closePath();
      g.fill();
      break;
    }
    case 'cross': {
      // The marshal service mark: a four-pointed star in a ring.
      g.lineWidth = w * 0.07;
      g.beginPath();
      g.arc(cx, cy, w * 0.43, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 - Math.PI / 2;
        const rr = k % 2 === 0 ? w * 0.36 : w * 0.11;
        g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
      g.closePath();
      g.fill();
      break;
    }
    default:
      break;
  }
}

/** White-on-transparent stencil atlas with worn edges (the vertex colour is the paint). */
function atlasTexture(rng: Rng): THREE.CanvasTexture {
  const [c, g] = canvas(ATLAS_WIDTH, ATLAS_HEIGHT);
  g.clearRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);
  for (const region of [...Object.values(ATLAS), SOLID_REGION]) {
    if (region.frame) {
      g.strokeStyle = '#fff';
      g.lineWidth = 9;
      g.strokeRect(region.x + 8, region.y + 8, region.w - 16, region.h - 16);
    }
    if (region.text) stencilText(g, region, region.text);
    if (region.icon) drawIcon(g, region);
  }
  // Wear: scratches and pits eaten out of the paint (the solid block stays whole).
  g.save();
  g.globalCompositeOperation = 'destination-out';
  for (let k = 0; k < 5200; k++) {
    const x = rng.next() * ATLAS_WIDTH;
    const y = rng.next() * ATLAS_HEIGHT;
    if (x > SOLID_REGION.x - 6 && y > SOLID_REGION.y - 6) continue;
    g.fillStyle = `rgba(0,0,0,${0.5 + rng.next() * 0.5})`;
    if (rng.next() < 0.6) g.fillRect(x, y, 1 + rng.next() * 3.5, 1 + rng.next() * 3.5);
    else g.fillRect(x, y, 4 + rng.next() * 22, 0.8 + rng.next() * 1.4);
  }
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function createWorldTextures(hazardYellow: number): WorldTextures {
  const rng = createRng(0x7e57a11);
  const panel = panelMaps(rng);
  const plate = plateMaps(rng);
  const grate = grateMaps(rng);
  const hazard = hazardMaps(rng, hazardYellow);
  const container = containerMaps(rng);
  const crate = crateMaps(rng);
  const atlas = atlasTexture(rng);
  for (const set of [container, crate]) {
    for (const t of [set.map, set.normalMap, set.roughnessMap]) t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  }
  return {
    panel,
    plate,
    grate,
    hazard,
    container,
    crate,
    atlas,
    dispose(): void {
      for (const set of [panel, plate, grate, hazard, container, crate]) {
        set.map.dispose();
        set.normalMap.dispose();
        set.roughnessMap.dispose();
      }
      atlas.dispose();
    },
  };
}
