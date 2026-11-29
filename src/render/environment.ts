/**
 * Image-based lighting from the sky: the sky dome is captured into a small cube and prefiltered into a
 * PMREM cube (GGX lobe per mip level, the layout three.js samples for scene.environment). The work is cut
 * into slices of one draw-sized step each, so a time-of-day blend can refresh it without a hitch.
 * Both cubes are allocated once; a refresh writes into the same textures.
 */
import * as THREE from 'three';
import { DIRECTION_VERTEX, directionUniforms, makeRawMaterial, setDirectionUniforms } from './gpu';
import type { ScreenPass, Uniforms } from './gpu';

/** Face size of both cubes. Mip levels of the PMREM: 128, 64, 32, 16, 8. */
const SIZE = 128;
/** Log2 of the face size of the roughest level (same as three's generator). */
const LOD_MIN = 3;
const SAMPLES = 48;
/** Slices of one full refresh: six sky faces, then the mirror level, the next level, the rough levels. */
export const ENVIRONMENT_STEPS = 9;

const PREFILTER_FRAGMENT = /* glsl */ `
precision highp float;
precision highp samplerCube;

in vec3 vDir;
out vec4 fragColor;

uniform samplerCube uEnv;
// x: roughness of the level being filtered, y: bias of the source mip level
uniform vec2 uFilter;

const uint SAMPLES = ${SAMPLES}u;

float radicalInverse(uint bits) {
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return float(bits) * 2.3283064365386963e-10;
}

void main() {
  vec3 N = normalize(vDir);
  if (uFilter.x < 0.001) {
    fragColor = vec4(textureLod(uEnv, N, 0.0).rgb, 1.0);
    return;
  }
  float alpha = uFilter.x * uFilter.x;
  float alpha2 = alpha * alpha;
  vec3 up = abs(N.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(up, N));
  vec3 B = cross(N, T);
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  // GGX visible-normal sampling with V = N; each sample reads the source mip that matches its solid angle.
  for (uint i = 0u; i < SAMPLES; i++) {
    vec2 xi = vec2((float(i) + 0.5) / float(SAMPLES), radicalInverse(i));
    float invQ = 1.0 / (1.0 - xi.x + alpha2 * xi.x);
    float NdotL = (1.0 - xi.x - alpha2 * xi.x) * invQ;
    if (NdotL > 0.0) {
      float phi = 6.28318530718 * xi.y;
      float sinTheta = 2.0 * alpha * sqrt(xi.x * (1.0 - xi.x)) * invQ;
      vec3 Ldir = N * NdotL + (T * cos(phi) + B * sin(phi)) * sinTheta;
      float lod = max(log2(alpha2 * invQ) + uFilter.y, 0.0);
      sum += textureLod(uEnv, Ldir, lod).rgb * NdotL;
      weight += NdotL;
    }
  }
  fragColor = vec4(sum / max(weight, 1e-4), 1.0);
}
`;

/** Roughness a PMREM mip level is filtered for (PMREMGenerator.lodToRoughness). */
export function lodToRoughness(lod: number, maxLod: number): number {
  return maxLod > 0 ? 1 - Math.sqrt(1 - lod / maxLod) : 0;
}

export class EnvironmentProbe {
  /** The PMREM cube: assign it to scene.environment. */
  readonly texture: THREE.CubeTexture;
  /** Slice the next step() will run (0 = a refresh starts). */
  cursor = 0;

  private readonly source: THREE.WebGLCubeRenderTarget;
  private readonly pmrem: THREE.WebGLCubeRenderTarget;
  private readonly rig: THREE.CubeCamera;
  private readonly prefilter: THREE.RawShaderMaterial;
  private readonly uniforms: Uniforms;
  private readonly maxLod = Math.log2(SIZE) - LOD_MIN;
  /** Per mip level: the roughness it is filtered for and the bias of the source mip level. */
  private readonly levelRoughness: Float64Array;
  private readonly levelBias: Float64Array;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly screen: ScreenPass,
    /** The sky dome variant drawn into the cube (see Sky.envMesh). */
    private readonly sky: THREE.Mesh,
    type: THREE.TextureDataType,
  ) {
    this.source = new THREE.WebGLCubeRenderTarget(SIZE, {
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      depthBuffer: false,
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    this.source.texture.name = 'render.skyCube';

    this.pmrem = new THREE.WebGLCubeRenderTarget(SIZE, {
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: false,
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    // Only the prefiltered levels exist; the renderer derives its roughness-to-mip mapping from them.
    const mipmaps = this.pmrem.texture.mipmaps as unknown as { width: number; height: number }[];
    for (let lod = 0; lod <= this.maxLod; lod++) mipmaps.push({ width: SIZE >> lod, height: SIZE >> lod });
    this.pmrem.texture.name = 'render.environment';
    this.pmrem.texture.isPMREMTexture = true;
    this.texture = this.pmrem.texture;

    this.rig = new THREE.CubeCamera(0.1, 10, this.source);
    this.rig.coordinateSystem = renderer.coordinateSystem;
    this.rig.updateCoordinateSystem();
    this.rig.updateMatrixWorld(true);

    this.uniforms = {
      ...directionUniforms(),
      uEnv: { value: this.source.texture },
      uFilter: { value: new THREE.Vector2() },
    };
    this.levelRoughness = new Float64Array(this.maxLod + 1);
    this.levelBias = new Float64Array(this.maxLod + 1);
    for (let lod = 0; lod <= this.maxLod; lod++) {
      const roughness = lodToRoughness(lod, this.maxLod);
      this.levelRoughness[lod] = roughness;
      // For V = N the pdf is D / 4: pick the source mip whose texel covers 1 / (samples * pdf), biased
      // half a level toward blur against sampling noise (the formula of three's own generator).
      this.levelBias[lod] =
        roughness > 0 ? Math.log2(SIZE) + 0.5 * Math.log2(6 / (SAMPLES * Math.pow(roughness, 4))) + 0.5 : 0;
    }
    this.prefilter = makeRawMaterial('render.prefilter', DIRECTION_VERTEX, PREFILTER_FRAGMENT, this.uniforms);
    screen.compile(this.prefilter);
  }

  /** Where the probe stands (the middle of the rig). */
  setPosition(x: number, y: number, z: number): void {
    this.rig.position.set(x, y, z);
    this.rig.updateMatrixWorld(true);
  }

  /** Start a refresh from its first slice. */
  restart(): void {
    this.cursor = 0;
  }

  /** Run one slice. Returns true when this slice completed a refresh. */
  step(): boolean {
    const c = this.cursor;
    if (c < 6) this.captureFace(c);
    else if (c === 6) this.filterLevel(0);
    else if (c === 7) this.filterLevel(1);
    else for (let lod = 2; lod <= this.maxLod; lod++) this.filterLevel(lod);
    this.cursor = (c + 1) % ENVIRONMENT_STEPS;
    return this.cursor === 0;
  }

  /** Run a whole refresh now (init, snaps, a restored context). */
  renderAll(): void {
    this.cursor = 0;
    for (let i = 0; i < ENVIRONMENT_STEPS; i++) this.step();
  }

  dispose(): void {
    this.source.dispose();
    this.pmrem.dispose();
    this.prefilter.dispose();
  }

  private camera(face: number): THREE.Camera {
    return this.rig.children[face] as THREE.Camera;
  }

  private captureFace(face: number): void {
    const renderer = this.renderer;
    // Mipmaps are generated once, after the last face.
    this.source.texture.mipmapsAutoUpdate = face === 5;
    renderer.setRenderTarget(this.source, face, 0);
    renderer.render(this.sky, this.camera(face));
    this.source.texture.mipmapsAutoUpdate = true;
  }

  private filterLevel(lod: number): void {
    const renderer = this.renderer;
    const filter = (this.uniforms.uFilter as THREE.IUniform<THREE.Vector2>).value;
    filter.x = this.levelRoughness[lod] as number;
    filter.y = this.levelBias[lod] as number;
    const size = SIZE >> lod;
    const mesh = this.screen.mesh;
    mesh.material = this.prefilter;
    // The renderer does not shrink the viewport to the mip it renders into.
    this.pmrem.viewport.set(0, 0, size, size);
    for (let face = 0; face < 6; face++) {
      const camera = this.camera(face);
      setDirectionUniforms(this.uniforms, camera);
      renderer.setRenderTarget(this.pmrem, face, lod);
      renderer.render(mesh, camera);
    }
    this.pmrem.viewport.set(0, 0, SIZE, SIZE);
  }
}
