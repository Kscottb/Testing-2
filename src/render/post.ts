/**
 * The post chain: the linear HDR scene target both scenes are drawn into, the bloom pyramid, the combined
 * final pass (lens effects, grade, tone map, reactive overlays, sRGB) and FXAA onto the canvas.
 * Targets have a fixed size per canvas size; dynamic resolution only shrinks the viewport inside them.
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { SCREEN_VERTEX, makeRawMaterial } from './gpu';
import type { ScreenPass, Uniforms } from './gpu';
import {
  BLOOM_DOWN_FRAGMENT,
  BLOOM_PREFILTER_FRAGMENT,
  BLOOM_UP_FRAGMENT,
  COMPOSITE_FRAGMENT,
  FXAA_FRAGMENT,
} from './postShaders';

const MAX_LEVELS = 7;
/** A bloom level is not worth having below this many pixels on its short side. */
const MIN_LEVEL_SIZE = 6;
/** Contribution of each pyramid level, fine to coarse. */
const LEVEL_WEIGHTS: readonly number[] = [1, 1, 0.95, 0.85, 0.75, 0.65, 0.55];

/** What the final pass draws this frame (filled by the render system at draw time). */
export interface PostFrame {
  time: number;
  exposure: number;
  /** Bloom strength (0 on presets without bloom). */
  bloom: number;
  contrast: number;
  saturation: number;
  readonly tint: THREE.Vector3;
  readonly shadowTint: THREE.Vector3;
  vignette: number;
  chromatic: number;
  grain: number;
  radialBlur: number;
  damage: number;
  shield: number;
  lowHealth: number;
  heartbeat: number;
  overclock: number;
  dash: number;
  ads: number;
  /** 0xRRGGBB and amount of the full-screen flash. */
  flashColor: number;
  flash: number;
}

function rect(): THREE.IUniform<THREE.Vector4> {
  return { value: new THREE.Vector4(1, 1, 1, 1) };
}

/** uv scale and last-texel clamp of a `vw` x `vh` viewport inside a `w` x `h` target. */
function setRect(uniform: THREE.IUniform | undefined, vw: number, vh: number, w: number, h: number): void {
  (uniform as THREE.IUniform<THREE.Vector4>).value.set(vw / w, vh / h, (vw - 0.5) / w, (vh - 0.5) / h);
}

function setViewport(target: THREE.WebGLRenderTarget, vw: number, vh: number): void {
  target.viewport.set(0, 0, vw, vh);
  target.scissor.set(0, 0, vw, vh);
  target.scissorTest = true;
}

export class PostChain {
  /** Linear HDR colour + depth: the world scene and the first-person layer are drawn into it. */
  readonly sceneTarget: THREE.WebGLRenderTarget;
  readonly frame: PostFrame;
  /** True when the colour targets are half float (false = the 8-bit fallback). */
  readonly hdr: boolean;

  private readonly ldrTarget: THREE.WebGLRenderTarget;
  private readonly down: THREE.WebGLRenderTarget[] = [];
  private readonly up: THREE.WebGLRenderTarget[] = [];
  private readonly levelW = new Int32Array(MAX_LEVELS);
  private readonly levelH = new Int32Array(MAX_LEVELS);
  private readonly viewW = new Int32Array(MAX_LEVELS);
  private readonly viewH = new Int32Array(MAX_LEVELS);
  private levels = 1;
  private weightSum = 1;
  private width = 1;
  private height = 1;
  private sceneViewW = 1;
  private sceneViewH = 1;
  private scale = 1;
  private bloomAllocated = false;

  private readonly prefilter: THREE.RawShaderMaterial;
  private readonly downsample: THREE.RawShaderMaterial;
  private readonly upsample: THREE.RawShaderMaterial;
  private readonly composite: THREE.RawShaderMaterial;
  private readonly fxaa: THREE.RawShaderMaterial;
  private readonly prefilterU: Uniforms;
  private readonly downU: Uniforms;
  private readonly upU: Uniforms;
  private readonly compositeU: Uniforms;
  private readonly fxaaU: Uniforms;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly screen: ScreenPass,
    type: THREE.TextureDataType,
  ) {
    this.hdr = type !== THREE.UnsignedByteType;
    const color = { type, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, stencilBuffer: false } as const;
    this.sceneTarget = new THREE.WebGLRenderTarget(1, 1, { ...color, depthBuffer: true });
    this.sceneTarget.texture.name = 'render.scene';
    this.ldrTarget = new THREE.WebGLRenderTarget(1, 1, { ...color, type: THREE.UnsignedByteType, depthBuffer: false });
    this.ldrTarget.texture.name = 'render.ldr';
    for (let i = 0; i < MAX_LEVELS; i++) {
      const d = new THREE.WebGLRenderTarget(1, 1, { ...color, depthBuffer: false });
      d.texture.name = `render.bloomDown${i}`;
      this.down.push(d);
      if (i < MAX_LEVELS - 1) {
        const u = new THREE.WebGLRenderTarget(1, 1, { ...color, depthBuffer: false });
        u.texture.name = `render.bloomUp${i}`;
        this.up.push(u);
      }
    }

    this.prefilterU = {
      tSrc: { value: this.sceneTarget.texture },
      uUv: rect(),
      uTexel: { value: new THREE.Vector2(1, 1) },
      // Bloom starts around a linear value of 1; the 8-bit fallback cannot exceed 1, so it starts lower.
      uThreshold: { value: this.hdr ? new THREE.Vector2(1.0, 0.25) : new THREE.Vector2(0.8, 0.15) },
    };
    this.downU = { tSrc: { value: null }, uUv: rect(), uTexel: { value: new THREE.Vector2(1, 1) } };
    this.upU = {
      tSmall: { value: null },
      tLevel: { value: null },
      uSmallUv: rect(),
      uLevelUv: rect(),
      // xy: texel of the smaller level, z: weight of this level. (Numbers that change per pass or per
      // frame live in vectors: a bare `{ value: number }` boxes a heap number on every write.)
      uTexel: { value: new THREE.Vector3(1, 1, 1) },
    };
    this.compositeU = {
      tScene: { value: this.sceneTarget.texture },
      tBloom: { value: (this.down[0] as THREE.WebGLRenderTarget).texture },
      uSceneUv: rect(),
      uBloomUv: rect(),
      uResolution: { value: new THREE.Vector2(1, 1) },
      uGrade: { value: new THREE.Vector4(1, 0, 1, 1) },
      uTint: { value: new THREE.Vector3(1, 1, 1) },
      uShadowTint: { value: new THREE.Vector3(1, 1, 1) },
      uFilm: { value: new THREE.Vector4() },
      uHurt: { value: new THREE.Vector4() },
      uState: { value: new THREE.Vector4() },
      uFlash: { value: new THREE.Vector4() },
      uDamageColor: { value: new THREE.Color(PALETTE.uiDanger) },
      uShieldColor: { value: new THREE.Color(PALETTE.shield) },
      uCoolColor: { value: new THREE.Vector3(0.8, 0.98, 1.16) },
    };
    this.fxaaU = { tColor: { value: this.ldrTarget.texture }, uUv: rect(), uTexel: { value: new THREE.Vector2(1, 1) } };

    this.prefilter = makeRawMaterial('render.bloomPrefilter', SCREEN_VERTEX, BLOOM_PREFILTER_FRAGMENT, this.prefilterU);
    this.downsample = makeRawMaterial('render.bloomDown', SCREEN_VERTEX, BLOOM_DOWN_FRAGMENT, this.downU);
    this.upsample = makeRawMaterial('render.bloomUp', SCREEN_VERTEX, BLOOM_UP_FRAGMENT, this.upU);
    this.composite = makeRawMaterial('render.composite', SCREEN_VERTEX, COMPOSITE_FRAGMENT, this.compositeU);
    this.fxaa = makeRawMaterial('render.fxaa', SCREEN_VERTEX, FXAA_FRAGMENT, this.fxaaU);
    for (const material of [this.prefilter, this.downsample, this.upsample, this.composite, this.fxaa]) {
      screen.compile(material);
    }

    this.frame = {
      time: 0,
      exposure: 1,
      bloom: 0,
      contrast: 1,
      saturation: 1,
      tint: new THREE.Vector3(1, 1, 1),
      shadowTint: new THREE.Vector3(1, 1, 1),
      vignette: 0,
      chromatic: 0,
      grain: 0,
      radialBlur: 0,
      damage: 0,
      shield: 0,
      lowHealth: 0,
      heartbeat: 0,
      overclock: 0,
      dash: 0,
      ads: 0,
      flashColor: 0xffffff,
      flash: 0,
    };
  }

  /**
   * (Re)allocate every target for a drawing buffer of `width` x `height` pixels. `bloom` false keeps the
   * pyramid at 1 x 1 (presets without bloom do not pay for it).
   */
  setSize(width: number, height: number, bloom: boolean): void {
    const w = Math.max(1, width | 0);
    const h = Math.max(1, height | 0);
    if (w === this.width && h === this.height && bloom === this.bloomAllocated) return;
    this.width = w;
    this.height = h;
    this.bloomAllocated = bloom;
    this.sceneTarget.setSize(w, h);
    this.ldrTarget.setSize(w, h);
    let lw = w;
    let lh = h;
    let count = 0;
    for (let i = 0; i < MAX_LEVELS; i++) {
      lw = Math.max(1, lw >> 1);
      lh = Math.max(1, lh >> 1);
      // Levels are contiguous: the pyramid ends at the first one that would be too small.
      const used = bloom && count === i && (i === 0 || Math.min(lw, lh) >= MIN_LEVEL_SIZE);
      if (used) count = i + 1;
      const aw = used ? lw : 1;
      const ah = used ? lh : 1;
      this.levelW[i] = aw;
      this.levelH[i] = ah;
      (this.down[i] as THREE.WebGLRenderTarget).setSize(aw, ah);
      if (i < MAX_LEVELS - 1) (this.up[i] as THREE.WebGLRenderTarget).setSize(aw, ah);
    }
    this.levels = Math.max(1, count);
    // The coarsest level enters the way up unweighted; every finer one adds its weight.
    this.weightSum = 1;
    for (let i = 0; i < this.levels - 1; i++) this.weightSum += LEVEL_WEIGHTS[i] as number;
    this.setScale(this.scale);
  }

  /** Dynamic resolution: render into the lower-left `scale` part of every target. */
  setScale(scale: number): void {
    const s = Math.min(1, Math.max(0.25, Number.isFinite(scale) ? scale : 1));
    this.scale = s;
    this.sceneViewW = Math.max(1, Math.min(this.width, Math.round(this.width * s)));
    this.sceneViewH = Math.max(1, Math.min(this.height, Math.round(this.height * s)));
    setViewport(this.sceneTarget, this.sceneViewW, this.sceneViewH);
    setViewport(this.ldrTarget, this.sceneViewW, this.sceneViewH);
    let vw = this.sceneViewW;
    let vh = this.sceneViewH;
    for (let i = 0; i < MAX_LEVELS; i++) {
      vw = Math.max(1, Math.min(this.levelW[i] as number, (vw + 1) >> 1));
      vh = Math.max(1, Math.min(this.levelH[i] as number, (vh + 1) >> 1));
      this.viewW[i] = vw;
      this.viewH[i] = vh;
      setViewport(this.down[i] as THREE.WebGLRenderTarget, vw, vh);
      if (i < MAX_LEVELS - 1) setViewport(this.up[i] as THREE.WebGLRenderTarget, vw, vh);
    }
  }

  /** Bind and clear the scene target; the caller then draws the world and the first-person layer. */
  beginScene(): void {
    this.renderer.setRenderTarget(this.sceneTarget);
    this.renderer.clear(true, true, false);
  }

  /** Bloom, final pass and FXAA onto the canvas. Returns the number of passes drawn. */
  render(): number {
    const frame = this.frame;
    const screen = this.screen;
    let passes = 0;
    const bloom = this.bloomAllocated && frame.bloom > 0;
    let bloomLevel = 0;
    let bloomTexture = (this.down[0] as THREE.WebGLRenderTarget).texture;

    if (bloom) {
      const n = this.levels;
      // Scene -> level 0.
      setRect(this.prefilterU.uUv, this.sceneViewW, this.sceneViewH, this.width, this.height);
      (this.prefilterU.uTexel as THREE.IUniform<THREE.Vector2>).value.set(1 / this.width, 1 / this.height);
      screen.draw(this.prefilter, this.down[0] as THREE.WebGLRenderTarget);
      passes++;
      // Down the pyramid.
      for (let i = 1; i < n; i++) {
        const src = i - 1;
        (this.downU.tSrc as THREE.IUniform).value = (this.down[src] as THREE.WebGLRenderTarget).texture;
        this.setLevelRect(this.downU.uUv, src);
        (this.downU.uTexel as THREE.IUniform<THREE.Vector2>).value.set(
          1 / (this.levelW[src] as number),
          1 / (this.levelH[src] as number),
        );
        screen.draw(this.downsample, this.down[i] as THREE.WebGLRenderTarget);
        passes++;
      }
      // And back up, adding each level on the way.
      let small = this.down[n - 1] as THREE.WebGLRenderTarget;
      let smallLevel = n - 1;
      for (let i = n - 2; i >= 0; i--) {
        (this.upU.tSmall as THREE.IUniform).value = small.texture;
        (this.upU.tLevel as THREE.IUniform).value = (this.down[i] as THREE.WebGLRenderTarget).texture;
        this.setLevelRect(this.upU.uSmallUv, smallLevel);
        this.setLevelRect(this.upU.uLevelUv, i);
        (this.upU.uTexel as THREE.IUniform<THREE.Vector3>).value.set(
          1 / (this.levelW[smallLevel] as number),
          1 / (this.levelH[smallLevel] as number),
          LEVEL_WEIGHTS[i] as number,
        );
        screen.draw(this.upsample, this.up[i] as THREE.WebGLRenderTarget);
        passes++;
        small = this.up[i] as THREE.WebGLRenderTarget;
        smallLevel = i;
      }
      bloomTexture = small.texture;
      bloomLevel = smallLevel;
    }

    // Final pass.
    const u = this.compositeU;
    (u.tBloom as THREE.IUniform).value = bloomTexture;
    setRect(u.uSceneUv, this.sceneViewW, this.sceneViewH, this.width, this.height);
    this.setLevelRect(u.uBloomUv, bloomLevel);
    (u.uResolution as THREE.IUniform<THREE.Vector2>).value.set(this.sceneViewW, this.sceneViewH);
    (u.uGrade as THREE.IUniform<THREE.Vector4>).value.set(
      frame.exposure,
      bloom ? frame.bloom / this.weightSum : 0,
      frame.contrast,
      frame.saturation,
    );
    (u.uTint as THREE.IUniform<THREE.Vector3>).value.copy(frame.tint);
    (u.uShadowTint as THREE.IUniform<THREE.Vector3>).value.copy(frame.shadowTint);
    (u.uFilm as THREE.IUniform<THREE.Vector4>).value.set(frame.vignette, frame.chromatic, frame.grain, frame.radialBlur);
    (u.uHurt as THREE.IUniform<THREE.Vector4>).value.set(frame.damage, frame.shield, frame.lowHealth, frame.heartbeat);
    (u.uState as THREE.IUniform<THREE.Vector4>).value.set(frame.overclock, frame.dash, frame.ads, frame.time);
    // The flash is mixed after sRGB encoding: its colour goes in as the display values of the hex.
    const flashHex = frame.flashColor & 0xffffff;
    (u.uFlash as THREE.IUniform<THREE.Vector4>).value.set(
      ((flashHex >> 16) & 255) / 255,
      ((flashHex >> 8) & 255) / 255,
      (flashHex & 255) / 255,
      frame.flash,
    );
    screen.draw(this.composite, this.ldrTarget);
    passes++;

    // FXAA, which also scales the rendered viewport up to the canvas.
    setRect(this.fxaaU.uUv, this.sceneViewW, this.sceneViewH, this.width, this.height);
    (this.fxaaU.uTexel as THREE.IUniform<THREE.Vector2>).value.set(1 / this.width, 1 / this.height);
    screen.draw(this.fxaa, null);
    passes++;
    return passes;
  }

  dispose(): void {
    this.sceneTarget.dispose();
    this.ldrTarget.dispose();
    for (const target of this.down) target.dispose();
    for (const target of this.up) target.dispose();
    for (const material of [this.prefilter, this.downsample, this.upsample, this.composite, this.fxaa]) material.dispose();
  }

  private setLevelRect(uniform: THREE.IUniform | undefined, level: number): void {
    setRect(
      uniform,
      this.viewW[level] as number,
      this.viewH[level] as number,
      this.levelW[level] as number,
      this.levelH[level] as number,
    );
  }
}
