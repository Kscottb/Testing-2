/**
 * Render's lights: the shadow-casting sun and the hemisphere in the world scene, and the small fixed rig
 * of the first-person layer (sun copy, hemisphere, rim, muzzle light). Every light is created once and
 * stays visible for good; only colours, intensities and positions change.
 */
import * as THREE from 'three';
import { clamp01 } from '../core/math';
import { PALETTE } from '../core/palette';
import type { QualityParams } from '../core/types';
import { makeRawMaterial } from './gpu';
import { L } from './looks';
import type { Look } from './looks';

/** Half size of the shadow box around the focus point in metres: gameplay, and wide shots. */
export const SHADOW_EXTENT_NEAR = 46;
export const SHADOW_EXTENT_WIDE = 112;
/** The light sits this far up-sun of the focus; the box reaches as far behind it. */
const SHADOW_DISTANCE = 190;
const SHADOW_DEPTH = 380;
/** Share of the def's ambient intensity that goes to the hemisphere light (the rest comes from the sky probe). */
const HEMI_SHARE = 0.75;
/** Added sun intensity and hemisphere gain at a full lightning flash. */
const FLASH_SUN = 3.4;
const FLASH_HEMI = 1.7;
/** Muzzle light: candela at intensity 1, and the seconds it takes to go dark. */
const MUZZLE_CANDELA = 1.6;
export const MUZZLE_SECONDS = 0.06;
/** How dark the weapon gets when the player stands in the shadow of the rig. */
const SHADE_FLOOR = 0.12;
/** Layer of the shadow primer: seen by the shadow camera only, never by a scene camera. */
const PRIMER_LAYER = 1;
/** Rendered frames the primer stays in the shadow pass. */
const PRIMER_FRAMES = 2;

const PRIMER_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
void main() {
  gl_Position = vec4(position, 1.0);
}
`;
const PRIMER_FRAGMENT = /* glsl */ `
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
}
`;

/**
 * Snap a shadow focus point to the texel grid of the shadow map so the shadow edges do not crawl when
 * the focus follows the camera. `toSun` is the unit vector toward the light; `texel` the world size of
 * one shadow texel. Writes the snapped point into `out` and returns it.
 */
export function snapShadowFocus(
  focus: THREE.Vector3,
  toSun: THREE.Vector3,
  texel: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  texelHolder.texelSize = texel;
  return snapShadowFocusTo(focus, toSun, texelHolder, out);
}

/** snapShadowFocus with the texel size handed over in a field (the per-frame path passes no bare numbers). */
function snapShadowFocusTo(
  focus: THREE.Vector3,
  toSun: THREE.Vector3,
  holder: { readonly texelSize: number },
  out: THREE.Vector3,
): THREE.Vector3 {
  // The basis three's lookAt builds for a camera looking down -toSun with +Y up.
  axisZ.copy(toSun);
  axisX.crossVectors(THREE.Object3D.DEFAULT_UP, axisZ);
  if (axisX.lengthSq() < 1e-8) axisX.copy(AXIS_X);
  axisX.normalize();
  axisY.crossVectors(axisZ, axisX);
  const t = holder.texelSize > 0 ? holder.texelSize : 1;
  const x = Math.round((focus.x * axisX.x + focus.y * axisX.y + focus.z * axisX.z) / t) * t;
  const y = Math.round((focus.x * axisY.x + focus.y * axisY.y + focus.z * axisY.z) / t) * t;
  const z = focus.x * axisZ.x + focus.y * axisZ.y + focus.z * axisZ.z;
  out.x = axisX.x * x + axisY.x * y + axisZ.x * z;
  out.y = axisX.y * x + axisY.y * y + axisZ.y * z;
  out.z = axisX.z * x + axisY.z * y + axisZ.z * z;
  return out;
}

const axisX = new THREE.Vector3();
const axisY = new THREE.Vector3();
const axisZ = new THREE.Vector3();
const forward = new THREE.Vector3();
const focus = new THREE.Vector3();
const snapped = new THREE.Vector3();
const sunDir = new THREE.Vector3();
const viewDir = new THREE.Vector3();
const rotation = new THREE.Matrix4();
const lightning = new THREE.Color(PALETTE.lightning);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const ORIGIN = new THREE.Vector3(0, 0, 0);
const DEFAULT_FORWARD = new THREE.Vector3(0, 0, -1);
// A field that only ever holds numbers is written in place. (Not `{ value }`: every uniform has that shape
// and holds objects in it, which makes the engine box each number stored there.)
const texelHolder = { texelSize: 0.5 };

export class LightRig {
  /** World scene. */
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  /** View scene. */
  readonly viewSun = new THREE.DirectionalLight(0xffffff, 1);
  readonly viewHemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  readonly viewRim = new THREE.DirectionalLight(0xffffff, 0);
  readonly muzzle = new THREE.PointLight(0xffffff, 0, 3.5, 2);

  /** 0..1 level of the muzzle light (decays by itself). */
  private muzzleLevel = 0;
  /** 1 = the eye is in sunlight, 0 = in the shadow of the rig (smoothed). */
  private sunlit = 1;
  private extent = SHADOW_EXTENT_NEAR;
  private mapSize = 2048;
  /** World size of one shadow texel (the snap reads it from here). */
  texelSize = 0.5;
  /**
   * Eighteen invisible casters: mesh / instanced mesh / instanced mesh with instance colours, each
   * front, double and back sided, each with and without a colour map. While shown they make the shadow
   * pass compile the depth-program variants ordinary casters use, so the first enemy that walks into
   * the sun does not compile one mid-fight. (Casters with an alpha-tested or displaced material, morph
   * targets or a second uv set get a depth program of their own from three.js the first time they are
   * inside the shadow box; nothing generic can prime those.)
   */
  private readonly primer = new THREE.Group();
  private readonly primerGeometry = new THREE.BufferGeometry();
  private readonly primerMaterials: THREE.Material[] = [];
  private readonly primerTexture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  private primerFrames = 0;

  constructor(worldRoot: THREE.Object3D, viewRoot: THREE.Object3D) {
    const sun = this.sun;
    sun.name = 'sun';
    sun.castShadow = true;
    sun.shadow.bias = -0.0002;
    sun.shadow.radius = 2.2;
    const cam = sun.shadow.camera;
    cam.near = 1;
    cam.far = SHADOW_DEPTH;
    this.setExtent(SHADOW_EXTENT_NEAR);
    this.hemi.name = 'hemisphere';
    worldRoot.add(sun, sun.target, this.hemi);

    // A degenerate speck: it rasterises nothing, but drawing it builds the depth programs. It carries
    // normals and uvs like every real mesh (the attributes a geometry has are part of the program key).
    this.primerGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    this.primerGeometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(9), 3));
    this.primerGeometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
    this.primerGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
    this.primerTexture.needsUpdate = true;
    cam.layers.enable(PRIMER_LAYER);
    const white = new THREE.Color(1, 1, 1);
    for (const side of [THREE.FrontSide, THREE.DoubleSide, THREE.BackSide]) {
      for (const mapped of [false, true]) {
        const material = makeRawMaterial('render.shadowPrimer', PRIMER_VERTEX, PRIMER_FRAGMENT, {});
        material.side = side;
        // The shadow pass hands the caster's colour map to its depth material: with / without a map
        // are two programs.
        if (mapped) (material as unknown as { map: THREE.Texture }).map = this.primerTexture;
        this.primerMaterials.push(material);
        const mesh = new THREE.Mesh(this.primerGeometry, material);
        const instanced = new THREE.InstancedMesh(this.primerGeometry, material, 1);
        // Per-instance colours are part of the vertex stage, hence a variant of their own.
        const tinted = new THREE.InstancedMesh(this.primerGeometry, material, 1);
        tinted.setColorAt(0, white);
        for (const caster of [mesh, instanced, tinted]) {
          caster.castShadow = true;
          caster.frustumCulled = false;
          caster.layers.set(PRIMER_LAYER);
          this.primer.add(caster);
        }
      }
    }
    this.primer.name = 'shadowPrimer';
    this.primer.visible = false;
    worldRoot.add(this.primer);

    this.viewSun.name = 'viewSun';
    this.viewHemi.name = 'viewHemisphere';
    this.viewRim.name = 'viewRim';
    // A kicker from the left, a little above and ahead: it draws the weapon's upper-left edges out of the dark.
    this.viewRim.position.set(-1, 0.7, -0.45);
    this.muzzle.name = 'muzzle';
    this.muzzle.position.set(0.16, -0.07, -0.9);
    viewRoot.add(this.viewSun, this.viewSun.target, this.viewHemi, this.viewRim, this.viewRim.target, this.muzzle);
  }

  /** Apply the shadow settings of a preset (map size; the on/off switch is the renderer's). */
  setQuality(params: Readonly<QualityParams>): void {
    this.mapSize = Math.max(256, params.shadowMapSize | 0);
    this.sun.shadow.mapSize.set(this.mapSize, this.mapSize);
    this.setExtent(this.extent);
  }

  /** Show the shadow primer for the next rendered frames (init, shadows switched on, restored context). */
  armPrimer(): void {
    this.primerFrames = PRIMER_FRAMES;
    this.primer.visible = true;
  }

  /** Call after a frame that rendered the shadow pass. */
  shadowPassDone(): void {
    if (this.primerFrames > 0 && --this.primerFrames === 0) this.primer.visible = false;
  }

  /** WEAPONS: light the weapon for one shot (strongest wins). */
  flashMuzzle(color: number, intensity: number): void {
    const level = clamp01(Number.isFinite(intensity) ? intensity : 0);
    if (level <= 0 || level < this.muzzleLevel) return;
    this.muzzleLevel = level;
    this.muzzle.color.setHex((Number.isFinite(color) ? color : 0xffffff) & 0xffffff);
  }

  /** Decay of the muzzle light; `sunlit` is this frame's answer to "does the sun reach the eye". */
  update(dt: number, sunlit: boolean): void {
    if (dt > 0) {
      this.muzzleLevel = Math.max(0, this.muzzleLevel - dt / MUZZLE_SECONDS);
      // Exponential approach, sharpness 9 per second.
      this.sunlit += ((sunlit ? 1 : 0) - this.sunlit) * (1 - Math.exp(-9 * dt));
    }
  }

  /** Silent restore of everything transient. */
  reset(): void {
    this.muzzleLevel = 0;
    this.sunlit = 1;
  }

  /**
   * Write the look into the lights. `tod` supplies the look and the travel dimming of the key light,
   * `flash` the lightning boost 0..1, `camera` is the world camera (the view-scene rig is expressed in its
   * space). Numbers reach the lights as plain field writes: a call with fractional arguments that the
   * engine does not inline would box every one of them, every frame.
   */
  apply(tod: { readonly current: Look; readonly sunDim: number }, flash: { readonly value: number }, camera: THREE.Camera): void {
    const look = tod.current;
    const f = flash.value > 0 ? flash.value : 0;
    const baseSun = (look[L.SUN_INTENSITY] as number) * tod.sunDim;
    const baseHemi = (look[L.HEMI_INTENSITY] as number) * HEMI_SHARE;
    sunDir.x = look[L.SUN_DIR] as number;
    sunDir.y = look[L.SUN_DIR + 1] as number;
    sunDir.z = look[L.SUN_DIR + 2] as number;

    // A flash shifts the key toward lightning white-violet and lifts both lights.
    const sunIntensity = baseSun + f * FLASH_SUN;
    const mixToFlash = sunIntensity > 1e-4 ? (f * FLASH_SUN) / sunIntensity : 0;
    const sun = this.sun.color;
    sun.r = (look[L.SUN_COLOR] as number) + (lightning.r - (look[L.SUN_COLOR] as number)) * mixToFlash;
    sun.g = (look[L.SUN_COLOR + 1] as number) + (lightning.g - (look[L.SUN_COLOR + 1] as number)) * mixToFlash;
    sun.b = (look[L.SUN_COLOR + 2] as number) + (lightning.b - (look[L.SUN_COLOR + 2] as number)) * mixToFlash;
    this.sun.intensity = sunIntensity;

    const hemiMix = clamp01(f * 0.7);
    const sky = this.hemi.color;
    sky.r = (look[L.HEMI_SKY] as number) + (lightning.r - (look[L.HEMI_SKY] as number)) * hemiMix;
    sky.g = (look[L.HEMI_SKY + 1] as number) + (lightning.g - (look[L.HEMI_SKY + 1] as number)) * hemiMix;
    sky.b = (look[L.HEMI_SKY + 2] as number) + (lightning.b - (look[L.HEMI_SKY + 2] as number)) * hemiMix;
    const groundMix = hemiMix * 0.4;
    const ground = this.hemi.groundColor;
    ground.r = (look[L.HEMI_GROUND] as number) + (lightning.r - (look[L.HEMI_GROUND] as number)) * groundMix;
    ground.g = (look[L.HEMI_GROUND + 1] as number) + (lightning.g - (look[L.HEMI_GROUND + 1] as number)) * groundMix;
    ground.b = (look[L.HEMI_GROUND + 2] as number) + (lightning.b - (look[L.HEMI_GROUND + 2] as number)) * groundMix;
    this.hemi.intensity = baseHemi * (1 + f * FLASH_HEMI) + f * 0.5;

    // First-person rig: the same light, expressed in view space (the view camera never moves).
    rotation.extractRotation(camera.matrixWorldInverse);
    viewDir.copy(sunDir).applyMatrix4(rotation);
    this.viewSun.position.copy(viewDir);
    this.viewSun.color.copy(sun);
    // In the shade of the rig the weapon loses the direct sun but never the lightning.
    const shade = SHADE_FLOOR + (1 - SHADE_FLOOR) * this.sunlit;
    this.viewSun.intensity = baseSun * shade + f * FLASH_SUN;
    viewDir.copy(THREE.Object3D.DEFAULT_UP).applyMatrix4(rotation);
    this.viewHemi.position.copy(viewDir);
    this.viewHemi.color.copy(sky);
    this.viewHemi.groundColor.copy(ground);
    this.viewHemi.intensity = this.hemi.intensity * 1.15;
    this.viewRim.color.copy(sky);
    this.viewRim.intensity = 0.55 + 0.6 * (look[L.NIGHT] as number) + f * 1.5;
    this.muzzle.intensity = this.muzzleLevel * MUZZLE_CANDELA;
  }

  /**
   * Centre the shadow box on what the camera looks at, snapped to shadow texels. `floor` is a point on
   * the floor the camera stands above (null = height 0), `wide` selects the larger box of the cinematic
   * and free cameras.
   */
  aimShadow(look: Look, camera: THREE.Camera, floor: { readonly y: number } | null, wide: boolean): void {
    sunDir.x = look[L.SUN_DIR] as number;
    sunDir.y = look[L.SUN_DIR + 1] as number;
    sunDir.z = look[L.SUN_DIR + 2] as number;
    const m = camera.matrixWorld.elements;
    forward.x = -(m[8] as number);
    forward.y = -(m[9] as number);
    forward.z = -(m[10] as number);
    if (forward.lengthSq() > 1e-8) forward.normalize();
    else forward.copy(DEFAULT_FORWARD);
    const cx = m[12] as number;
    const cy = m[13] as number;
    const cz = m[14] as number;
    // Where the view axis meets the floor, kept between "just ahead" and "the far end of the box".
    const floorY = floor && Number.isFinite(floor.y) ? floor.y : 0;
    const height = cy - floorY;
    let reach = forward.y < -0.02 && height > 0 ? height / -forward.y : Infinity;
    const want = wide ? SHADOW_EXTENT_WIDE : SHADOW_EXTENT_NEAR;
    reach = Math.min(reach, want * (wide ? 1.4 : 0.5));
    if (wide !== (this.extent === SHADOW_EXTENT_WIDE)) this.setExtent(want);
    focus.x = cx + forward.x * reach;
    focus.y = cy + forward.y * reach;
    focus.z = cz + forward.z * reach;
    if (!Number.isFinite(focus.x + focus.y + focus.z)) focus.copy(ORIGIN);
    this.texelSize = (2 * this.extent) / this.mapSize;
    snapShadowFocusTo(focus, sunDir, this, snapped);
    this.sun.target.position.copy(snapped);
    snapped.x += sunDir.x * SHADOW_DISTANCE;
    snapped.y += sunDir.y * SHADOW_DISTANCE;
    snapped.z += sunDir.z * SHADOW_DISTANCE;
    this.sun.position.copy(snapped);
    this.primer.position.copy(this.sun.target.position);
  }

  dispose(): void {
    for (const light of [this.sun, this.hemi, this.viewSun, this.viewHemi, this.viewRim, this.muzzle]) {
      light.removeFromParent();
      light.dispose();
    }
    this.sun.target.removeFromParent();
    this.viewSun.target.removeFromParent();
    this.viewRim.target.removeFromParent();
    this.primer.removeFromParent();
    for (const child of this.primer.children) {
      const instanced = child as THREE.InstancedMesh;
      if (instanced.isInstancedMesh) instanced.dispose();
    }
    this.primerGeometry.dispose();
    this.primerTexture.dispose();
    for (const material of this.primerMaterials) material.dispose();
  }

  private setExtent(extent: number): void {
    this.extent = extent;
    const cam = this.sun.shadow.camera;
    cam.left = -extent;
    cam.right = extent;
    cam.top = extent;
    cam.bottom = -extent;
    cam.updateProjectionMatrix();
    // Wider texels need a wider offset along the normal to stay free of acne.
    this.sun.shadow.normalBias = ((2 * extent) / this.mapSize) * 1.4;
  }
}
