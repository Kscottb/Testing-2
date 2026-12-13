/**
 * Materials and textures of the first-person layer. Everything is created once in init and shared by
 * the four guns and the hands: one lit PBR material (finish strips pick roughness / metalness / glow per
 * primitive), one additive muzzle-flash material, one glow material and the diegetic ammo readout.
 * Nothing here is ever used in the world scene.
 */
import * as THREE from 'three';
import { PALETTE, hexCss } from '../../core/palette';
import { FINISH, FINISH_COUNT } from './build';

/** Weapon-internal colours that are not part of the colour script (no gameplay meaning). */
export const TONE = {
  shell: PALETTE.weaponShell,
  graphite: PALETTE.weaponGraphite,
  /** Large receiver faces: the graphite one step lighter so its planes read at dusk. */
  slate: 0x474e57,
  dark: 0x1d2126,
  steel: 0x8d959e,
  gunmetal: PALETTE.gunmetalLight,
  rubber: 0x17191c,
  brass: 0xb9903f,
  glow: PALETTE.player,
  lens: 0x0a1a22,
} as const;

/** [roughness, metalness, emissive strength 0..1] per finish column. */
const FINISH_TABLE: Readonly<Record<number, readonly [number, number, number]>> = {
  [FINISH.shell]: [0.42, 0.25, 0],
  [FINISH.polymer]: [0.5, 0.35, 0],
  [FINISH.metal]: [0.3, 0.95, 0],
  [FINISH.rubber]: [0.85, 0.05, 0],
  [FINISH.glow]: [0.4, 0, 1],
  [FINISH.brass]: [0.28, 1, 0],
  [FINISH.lens]: [0.08, 0.9, 0.12],
  [FINISH.ember]: [0.5, 0.2, 0.3],
};

const READOUT_W = 128;
const READOUT_H = 64;
/** Cells per side of the flash atlas. */
const FLASH_CELLS = 2;

export interface ViewMaterials {
  /** Every lit surface of guns and hands. */
  readonly body: THREE.MeshStandardMaterial;
  /** Additive muzzle flash (shared: only one gun is ever in the hands). */
  readonly flash: THREE.MeshBasicMaterial;
  /** Additive glow of charged parts; its colour is driven by the rig. */
  readonly glow: THREE.MeshBasicMaterial;
  readonly readout: THREE.MeshBasicMaterial;
  /** Redraw the ammo readout; call only when one of the values changed. */
  drawReadout(mag: number, magSize: number, reserve: number): void;
  /** Pick one of the flash variants (0..3). */
  setFlashVariant(index: number): void;
  dispose(): void;
}

function finishTextures(): { pbr: THREE.DataTexture; emissive: THREE.DataTexture } {
  const pbr = new Uint8Array(FINISH_COUNT * 4);
  const emissive = new Uint8Array(FINISH_COUNT * 4);
  for (let i = 0; i < FINISH_COUNT; i++) {
    const row = FINISH_TABLE[i] ?? [0.6, 0.2, 0];
    // three.js reads roughness from G and metalness from B.
    pbr[i * 4] = 255;
    pbr[i * 4 + 1] = Math.round(row[0] * 255);
    pbr[i * 4 + 2] = Math.round(row[1] * 255);
    pbr[i * 4 + 3] = 255;
    const e = Math.round(row[2] * 255);
    emissive[i * 4] = e;
    emissive[i * 4 + 1] = e;
    emissive[i * 4 + 2] = e;
    emissive[i * 4 + 3] = 255;
  }
  const make = (data: Uint8Array): THREE.DataTexture => {
    const t = new THREE.DataTexture(data, FINISH_COUNT, 1, THREE.RGBAFormat);
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { pbr: make(pbr), emissive: make(emissive) };
}

/** Four hand-drawn flash shapes: forked petals seen from the side, stars seen from behind. */
function flashAtlas(): THREE.CanvasTexture {
  const size = 256;
  const cell = size / FLASH_CELLS;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  if (g) {
    g.globalCompositeOperation = 'lighter';
    for (let n = 0; n < FLASH_CELLS * FLASH_CELLS; n++) {
      const cx = (n % FLASH_CELLS) * cell + cell / 2;
      const cy = Math.floor(n / FLASH_CELLS) * cell + cell / 2;
      const spikes = 4 + n;
      const core = g.createRadialGradient(cx, cy, 0, cx, cy, cell * 0.46);
      core.addColorStop(0, 'rgba(255,255,255,1)');
      core.addColorStop(0.18, 'rgba(200,245,255,0.85)');
      core.addColorStop(0.5, 'rgba(53,224,255,0.28)');
      core.addColorStop(1, 'rgba(53,224,255,0)');
      g.fillStyle = core;
      g.fillRect(cx - cell / 2, cy - cell / 2, cell, cell);
      for (let s = 0; s < spikes; s++) {
        // Deterministic irregular spikes (no RNG in a texture that must look the same every boot).
        const a = (s / spikes) * Math.PI * 2 + n * 0.7;
        const len = cell * (0.3 + 0.16 * Math.abs(Math.sin(s * 2.3 + n * 1.9)));
        const wide = cell * (0.035 + 0.02 * Math.abs(Math.cos(s * 1.7 + n)));
        g.save();
        g.translate(cx, cy);
        g.rotate(a);
        const spike = g.createLinearGradient(0, 0, len, 0);
        spike.addColorStop(0, 'rgba(255,255,255,0.95)');
        spike.addColorStop(0.4, 'rgba(150,236,255,0.6)');
        spike.addColorStop(1, 'rgba(53,224,255,0)');
        g.fillStyle = spike;
        g.beginPath();
        g.moveTo(0, -wide);
        g.quadraticCurveTo(len * 0.5, -wide * 0.6, len, 0);
        g.quadraticCurveTo(len * 0.5, wide * 0.6, 0, wide);
        g.closePath();
        g.fill();
        g.restore();
      }
    }
  }
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.repeat.set(1 / FLASH_CELLS, 1 / FLASH_CELLS);
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  return t;
}

export function createViewMaterials(): ViewMaterials {
  const { pbr, emissive } = finishTextures();
  const body = new THREE.MeshStandardMaterial({
    name: 'weaponBody',
    vertexColors: true,
    roughness: 1,
    metalness: 1,
    roughnessMap: pbr,
    metalnessMap: pbr,
    emissive: 0xffffff,
    emissiveMap: emissive,
    emissiveIntensity: 3.2,
    envMapIntensity: 1.5,
  });
  // The glow finish lights with its own vertex colour: emissive = map * vertex colour.
  body.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;',
    );
  };
  body.customProgramCacheKey = () => 'weaponBody';

  const flashMap = flashAtlas();
  const flash = new THREE.MeshBasicMaterial({
    name: 'weaponFlash',
    map: flashMap,
    color: new THREE.Color(PALETTE.player).multiplyScalar(2.6).addScalar(0.9),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });
  const glow = new THREE.MeshBasicMaterial({
    name: 'weaponGlow',
    color: 0x000000,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });

  const canvas = document.createElement('canvas');
  canvas.width = READOUT_W;
  canvas.height = READOUT_H;
  const pen = canvas.getContext('2d');
  const screen = new THREE.CanvasTexture(canvas);
  screen.colorSpace = THREE.SRGBColorSpace;
  screen.generateMipmaps = false;
  screen.minFilter = THREE.LinearFilter;
  const readout = new THREE.MeshBasicMaterial({
    name: 'weaponReadout',
    map: screen,
    color: new THREE.Color(1.7, 1.7, 1.7),
    fog: false,
    toneMapped: false,
  });

  return {
    body,
    flash,
    glow,
    readout,
    drawReadout(mag: number, magSize: number, reserve: number): void {
      if (!pen) return;
      const low = mag <= Math.max(1, Math.ceil(magSize * 0.25));
      const ink = mag <= 0 ? hexCss(PALETTE.uiDanger) : low ? hexCss(PALETTE.uiWarning) : hexCss(PALETTE.player);
      pen.fillStyle = '#04090c';
      pen.fillRect(0, 0, READOUT_W, READOUT_H);
      pen.fillStyle = ink;
      pen.textBaseline = 'middle';
      pen.textAlign = 'right';
      pen.font = '700 46px "Consolas","DejaVu Sans Mono","Menlo",monospace';
      pen.fillText(String(Math.max(0, Math.round(mag))).padStart(2, '0'), 78, 30);
      pen.textAlign = 'left';
      pen.globalAlpha = 0.75;
      pen.font = '700 18px "Consolas","DejaVu Sans Mono","Menlo",monospace';
      pen.fillText(String(Math.max(0, Math.round(reserve))), 86, 20);
      pen.globalAlpha = 1;
      // Magazine bar: one glance tells how full it is.
      const share = magSize > 0 ? Math.min(1, Math.max(0, mag / magSize)) : 0;
      pen.globalAlpha = 0.3;
      pen.fillRect(8, 54, READOUT_W - 16, 5);
      pen.globalAlpha = 1;
      pen.fillRect(8, 54, (READOUT_W - 16) * share, 5);
      pen.fillRect(86, 34, 34, 2);
      screen.needsUpdate = true;
    },
    setFlashVariant(index: number): void {
      const i = ((Math.floor(index) % 4) + 4) % 4;
      flashMap.offset.set((i % FLASH_CELLS) / FLASH_CELLS, Math.floor(i / FLASH_CELLS) / FLASH_CELLS);
    },
    dispose(): void {
      body.dispose();
      flash.dispose();
      glow.dispose();
      readout.dispose();
      pbr.dispose();
      emissive.dispose();
      flashMap.dispose();
      screen.dispose();
    },
  };
}
