/**
 * Helpers of RenderSystem.warm. Texture upload: compiling a program does not upload the textures it
 * samples, so the first frame that shows a pooled object would still stall on them. Light census: which
 * objects cannot be compiled on their own because their lights are already part of the scene.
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

/**
 * True when `object` hangs below `scene` (and is not the scene itself) and holds a visible light.
 * WebGLRenderer.compile(object, camera, scene) gathers the lights of the scene and then those below the
 * object, so the lights of such an object would be counted twice.
 */
export function carriesSceneLights(object: THREE.Object3D, scene: THREE.Object3D): boolean {
  if (object === scene) return false;
  let inside = false;
  for (let node = object.parent; node; node = node.parent) {
    if (node === scene) {
      inside = true;
      break;
    }
  }
  if (!inside) return false;
  let found = false;
  object.traverseVisible((node) => {
    if ((node as THREE.Light).isLight === true) found = true;
  });
  return found;
}
