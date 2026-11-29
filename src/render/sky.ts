/**
 * The sky dome: one screen-covering triangle in ctx.scene that shades the view direction, a twin for the
 * environment probe (same uniforms, a leaner shader) and the baked noise texture both read.
 */
import * as THREE from 'three';
import { RENDER_ORDER } from '../core/constants';
import { PALETTE } from '../core/palette';
import type { Vec3Like } from '../core/types';
import type { LightningFlash } from './flash';
import { DIRECTION_VERTEX, SCREEN_VERTEX, directionUniforms, makeRawMaterial, setDirectionUniforms } from './gpu';
import type { ScreenPass, Uniforms } from './gpu';
import { L } from './looks';
import type { Look } from './looks';
import { NOISE_FRAGMENT, SKY_FRAGMENT } from './skyShader';

const NOISE_SIZE = 512;
/** Height of the vortex deck above the arena floor in metres. */
const VORTEX_HEIGHT = 700;
/** Drift of the three cloud systems in texture repeats per second. */
const BANK_DRIFT = 0.00016;
const SEA_DRIFT = 0.0009;
const DECK_DRIFT = 0.0011;
/** The shader clock wraps here so its float precision never degrades (a multiple of every period used). */
const CLOCK_WRAP = 3600;

const cameraPosition = new THREE.Vector3();

function v3(): THREE.IUniform<THREE.Vector3> {
  return { value: new THREE.Vector3() };
}

function v4(): THREE.IUniform<THREE.Vector4> {
  return { value: new THREE.Vector4() };
}

/** Copy the three numbers at `offset` of a look (a colour or a direction) into a vec3 uniform (plain field writes: nothing is boxed). */
function setVec3(uniform: THREE.IUniform | undefined, look: Look, offset: number): void {
  const v = (uniform as THREE.IUniform<THREE.Vector3>).value;
  v.x = look[offset] as number;
  v.y = look[offset + 1] as number;
  v.z = look[offset + 2] as number;
}

export class Sky {
  /** The dome drawn in the world scene. */
  readonly mesh: THREE.Mesh;
  /** The dome the environment probe draws into its cube. */
  readonly envMesh: THREE.Mesh;
  readonly uniforms: Uniforms;
  /** Called right before the dome is drawn in the world scene (it is the first object of the main pass). */
  onWorldDraw: ((renderer: THREE.WebGLRenderer) => void) | null = null;

  private readonly material: THREE.RawShaderMaterial;
  private readonly envMaterial: THREE.RawShaderMaterial;
  private readonly noiseMaterial: THREE.RawShaderMaterial;
  private readonly noiseTarget: THREE.WebGLRenderTarget;
  private readonly flashColor = new THREE.Color(PALETTE.lightning);
  private seconds = 0;
  private bank = 0;
  private sea = 0;
  private deck = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    private readonly screen: ScreenPass,
  ) {
    this.noiseTarget = new THREE.WebGLRenderTarget(NOISE_SIZE, NOISE_SIZE, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      anisotropy: Math.min(4, renderer.capabilities.getMaxAnisotropy()),
      colorSpace: THREE.NoColorSpace,
    });
    this.noiseTarget.texture.name = 'render.skyNoise';
    this.noiseMaterial = makeRawMaterial('render.skyNoise', SCREEN_VERTEX, NOISE_FRAGMENT, {});

    this.uniforms = {
      ...directionUniforms(),
      uNoise: { value: this.noiseTarget.texture },
      uCamPos: v3(),
      uClock: v4(),
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uDiscColor: v3(),
      uSun: v4(),
      uStarDir: { value: new THREE.Vector3(0, 1, 0) },
      uZenith: v3(),
      uMid: v3(),
      uHorizon: v3(),
      uGlow: v3(),
      uSeaLit: v3(),
      uSeaShade: v3(),
      uCloudLit: v3(),
      uCloudShade: v3(),
      uAmounts: v4(),
      uRingColor: v3(),
      uCloud: v4(),
      uVortexPos: { value: new THREE.Vector3(0, VORTEX_HEIGHT, 0) },
      uFlash: v4(),
      uFlashColor: { value: new THREE.Vector3(this.flashColor.r, this.flashColor.g, this.flashColor.b) },
    };
    this.material = makeRawMaterial('render.sky', DIRECTION_VERTEX, SKY_FRAGMENT, this.uniforms);
    this.envMaterial = makeRawMaterial('render.skyEnv', DIRECTION_VERTEX, SKY_FRAGMENT, this.uniforms, { SKY_ENV: 1 });

    const uniforms = this.uniforms;
    const bind = (_renderer: THREE.WebGLRenderer, _scene: THREE.Scene, camera: THREE.Camera): void => {
      setDirectionUniforms(uniforms, camera);
      cameraPosition.setFromMatrixPosition(camera.matrixWorld);
      (uniforms.uCamPos as THREE.IUniform<THREE.Vector3>).value.copy(cameraPosition);
    };

    this.mesh = new THREE.Mesh(screen.geometry, this.material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = RENDER_ORDER.SKY;
    this.mesh.onBeforeRender = (r, scene, camera): void => {
      if (this.onWorldDraw) this.onWorldDraw(r);
      bind(r, scene, camera);
    };

    this.envMesh = new THREE.Mesh(screen.geometry, this.envMaterial);
    this.envMesh.frustumCulled = false;
    this.envMesh.matrixAutoUpdate = false;
    this.envMesh.onBeforeRender = bind;

    this.bakeNoise();
    screen.compile(this.material);
    screen.compile(this.envMaterial);
  }

  /** Fill the noise texture (init, and again after a restored context). */
  bakeNoise(): void {
    this.screen.draw(this.noiseMaterial, this.noiseTarget);
  }

  /** Let the clouds drift by `dt` seconds of real time. */
  update(dt: number): void {
    if (!(dt > 0)) return;
    this.seconds = (this.seconds + dt) % CLOCK_WRAP;
    this.bank = (this.bank + dt * BANK_DRIFT) % 1;
    this.sea = (this.sea + dt * SEA_DRIFT) % 1;
    this.deck = (this.deck + dt * DECK_DRIFT) % 1;
  }

  /**
   * Copy the look into the uniforms. `tod` supplies the look and the travel dimming of the key light,
   * `vortex` is the point on the floor the storm vortex stands above.
   */
  apply(tod: { readonly current: Look; readonly sunDim: number }, flash: LightningFlash, vortex: Vec3Like): void {
    const u = this.uniforms;
    const look = tod.current;
    const sunDim = tod.sunDim;
    const clock = (u.uClock as THREE.IUniform<THREE.Vector4>).value;
    clock.x = this.seconds;
    clock.y = this.bank;
    clock.z = this.sea;
    clock.w = this.deck;
    setVec3(u.uSunDir, look, L.SUN_DIR);
    setVec3(u.uStarDir, look, L.STAR_DIR);
    setVec3(u.uDiscColor, look, L.DISC_COLOR);
    const sun = (u.uSun as THREE.IUniform<THREE.Vector4>).value;
    sun.x = (look[L.SUN_DISC] as number) * sunDim;
    sun.y = look[L.ECLIPSE] as number;
    sun.z = 0.35 + 0.65 * sunDim;
    setVec3(u.uZenith, look, L.ZENITH);
    setVec3(u.uMid, look, L.MID);
    setVec3(u.uHorizon, look, L.FOG_COLOR);
    setVec3(u.uGlow, look, L.GLOW);
    setVec3(u.uSeaLit, look, L.SEA_LIT);
    setVec3(u.uSeaShade, look, L.SEA_SHADE);
    setVec3(u.uCloudLit, look, L.CLOUD_LIT);
    setVec3(u.uCloudShade, look, L.CLOUD_SHADE);
    const amounts = (u.uAmounts as THREE.IUniform<THREE.Vector4>).value;
    amounts.x = look[L.STARS] as number;
    amounts.y = look[L.RING] as number;
    amounts.z = look[L.MOONS] as number;
    amounts.w = look[L.STORM] as number;
    setVec3(u.uRingColor, look, L.RING_COLOR);
    const cloud = (u.uCloud as THREE.IUniform<THREE.Vector4>).value;
    cloud.x = look[L.COVER] as number;
    cloud.y = look[L.OVERCAST] as number;
    cloud.z = look[L.VORTEX] as number;
    cloud.w = look[L.NIGHT] as number;
    const axis = (u.uVortexPos as THREE.IUniform<THREE.Vector3>).value;
    axis.x = vortex.x;
    axis.z = vortex.z;
    const f = (u.uFlash as THREE.IUniform<THREE.Vector4>).value;
    const aimed = flash.directional;
    f.x = aimed ? flash.dirX : 0;
    f.y = aimed ? flash.dirY : 0;
    f.z = aimed ? flash.dirZ : 0;
    f.w = flash.value;
  }

  dispose(): void {
    this.material.dispose();
    this.envMaterial.dispose();
    this.noiseMaterial.dispose();
    this.noiseTarget.dispose();
  }
}
