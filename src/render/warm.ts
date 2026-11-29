/**
 * Texture upload for RenderSystem.warm: compiling a program does not upload the textures it samples, so
 * the first frame that shows a pooled object would still stall on them.
 */
import type * as THREE from 'three';

/** Material slots that may hold a texture. */
const MAP_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'displacementMap',
  'specularMap',
  'gradientMap',
  'matcap',
] as const;

type TextureLike = THREE.Texture & { isRenderTargetTexture?: boolean };

function isUploadable(value: unknown): value is TextureLike {
  const texture = value as TextureLike | null;
  return !!texture && texture.isTexture === true && texture.isRenderTargetTexture !== true && texture.image != null;
}

/** Upload every texture the materials below `object` reference (also of hidden and detached objects). */
export function uploadTextures(renderer: THREE.WebGLRenderer, object: THREE.Object3D): void {
  const seen = new Set<THREE.Texture>();
  const visit = (value: unknown): void => {
    if (!isUploadable(value) || seen.has(value)) return;
    seen.add(value);
    renderer.initTexture(value);
  };
  object.traverse((node) => {
    const material = (node as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    const list = Array.isArray(material) ? material : [material];
    for (const item of list) {
      const slots = item as unknown as Record<string, unknown>;
      for (const slot of MAP_SLOTS) visit(slots[slot]);
      const uniforms = (item as THREE.ShaderMaterial).uniforms as Record<string, THREE.IUniform> | undefined;
      if (uniforms) for (const name in uniforms) visit((uniforms[name] as THREE.IUniform).value);
    }
  });
}
