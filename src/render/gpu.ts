/**
 * Small GPU plumbing shared by the sky, the environment probe and the post chain: one screen-covering
 * triangle, raw GLSL ES 3 materials and a helper that draws one into a target.
 *
 * Every material here is a RawShaderMaterial: its program does not depend on the lights, fog or shadow
 * settings of whatever scene it is drawn in, so it compiles exactly once.
 */
import * as THREE from 'three';

/** Vertex stage of a screen-space pass: vUv runs 0..1 over the viewport. */
export const SCREEN_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Vertex stage of a pass that needs the world direction through every pixel (sky, cube prefilter).
 * uInvProj / uCamRot are filled from the camera that draws the mesh (see directionUniforms).
 */
export const DIRECTION_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 uInvProj;
uniform mat3 uCamRot;
out vec3 vDir;
void main() {
  vec4 v = uInvProj * vec4(position.xy, 1.0, 1.0);
  vDir = uCamRot * (v.xyz / v.w);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

/** One triangle that covers the whole viewport. */
export function makeScreenGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  // Never culled: the triangle is defined in clip space.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  return geometry;
}

export type Uniforms = Record<string, THREE.IUniform>;

/** A raw GLSL ES 3 material for a screen pass: no depth, no blending. */
export function makeRawMaterial(
  name: string,
  vertexShader: string,
  fragmentShader: string,
  uniforms: Uniforms,
  defines: Record<string, string | number> = {},
): THREE.RawShaderMaterial {
  const material = new THREE.RawShaderMaterial({
    name,
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    defines,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    fog: false,
    lights: false,
    toneMapped: false,
  });
  return material;
}

/** The two camera uniforms DIRECTION_VERTEX needs. */
export function directionUniforms(): { uInvProj: THREE.IUniform<THREE.Matrix4>; uCamRot: THREE.IUniform<THREE.Matrix3> } {
  return { uInvProj: { value: new THREE.Matrix4() }, uCamRot: { value: new THREE.Matrix3() } };
}

/** Copy the camera into the uniforms of DIRECTION_VERTEX (call from onBeforeRender). */
export function setDirectionUniforms(uniforms: Uniforms, camera: THREE.Camera): void {
  (uniforms.uInvProj as THREE.IUniform<THREE.Matrix4>).value.copy(camera.projectionMatrixInverse);
  (uniforms.uCamRot as THREE.IUniform<THREE.Matrix3>).value.setFromMatrix4(camera.matrixWorld);
}

/**
 * Draws screen passes: one mesh whose material is swapped per pass, rendered without a scene so no
 * light, fog or background state is involved.
 */
export class ScreenPass {
  readonly geometry = makeScreenGeometry();
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  private readonly camera = new THREE.Camera();

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(this.geometry);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
  }

  /** Draw `material` into `target` (null = the canvas). The viewport is the target's own. */
  draw(material: THREE.Material, target: THREE.WebGLRenderTarget | null): void {
    this.mesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.mesh, this.camera);
  }

  /** Compile `material` now (init), so its first real use never stalls a frame. */
  compile(material: THREE.Material): void {
    this.mesh.material = material;
    this.renderer.compile(this.mesh, this.camera);
  }

  dispose(): void {
    this.geometry.dispose();
  }
}

/** Colour buffer type for HDR targets: half float where the GPU can render to it, else 8 bit. */
export function pickHdrType(renderer: THREE.WebGLRenderer): THREE.TextureDataType {
  const ext = renderer.extensions;
  if (ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float')) return THREE.HalfFloatType;
  return THREE.UnsignedByteType;
}
