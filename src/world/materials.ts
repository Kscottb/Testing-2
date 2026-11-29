/**
 * Materials of the rig: one shared MeshStandardMaterial per surface family, the instanced prop
 * materials, the stencil paint, and three small custom shaders (emissive lights, molten slag, gate
 * field). Custom shaders output linear scene-referred colour with fog and no tone mapping; everything
 * animated runs through shared uniforms — nothing here is recompiled after init().
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import type { MatKey, PaintColor } from './defs';
import { BEACON_PERIOD } from './logic';
import type { SurfaceMaps, WorldTextures } from './textures';

/** Metres covered by one repeat of each surface texture (constant texel density through world-scaled UVs). */
export const TILE: Readonly<Record<MatKey, number>> = {
  hull: 4,
  hullDark: 4,
  deck: 2,
  plate: 2,
  spire: 2,
  grate: 1,
  trim: 4,
  hazard: 1,
  steel: 4,
  dark: 4,
  glass: 4,
  tank: 4,
  core: 4,
};

interface SurfaceSpec {
  maps: keyof Pick<WorldTextures, 'panel' | 'plate' | 'grate' | 'hazard'> | null;
  color: number;
  roughness: number;
  metalness: number;
  normal: number;
}

const SURFACES: Readonly<Record<MatKey, SurfaceSpec>> = {
  hull: { maps: 'panel', color: PALETTE.hullWhite, roughness: 1, metalness: 0.08, normal: 1 },
  hullDark: { maps: 'panel', color: 0x66727c, roughness: 0.95, metalness: 0.2, normal: 1 },
  deck: { maps: 'plate', color: 0x8f989e, roughness: 1, metalness: 0.25, normal: 1 },
  plate: { maps: 'plate', color: 0xa3a9ab, roughness: 0.95, metalness: 0.25, normal: 1 },
  spire: { maps: 'plate', color: 0x626a7c, roughness: 0.85, metalness: 0.4, normal: 0.9 },
  grate: { maps: 'grate', color: 0x9aa0a6, roughness: 1, metalness: 0.4, normal: 1 },
  trim: { maps: 'panel', color: PALETTE.safetyOrange, roughness: 0.9, metalness: 0.08, normal: 0.8 },
  hazard: { maps: 'hazard', color: 0xffffff, roughness: 1, metalness: 0.08, normal: 1 },
  steel: { maps: 'panel', color: 0x9aa3aa, roughness: 0.7, metalness: 0.55, normal: 0.8 },
  dark: { maps: 'panel', color: 0x2a3138, roughness: 1, metalness: 0.2, normal: 1 },
  glass: { maps: null, color: 0x10242b, roughness: 0.16, metalness: 0.7, normal: 0 },
  tank: { maps: 'panel', color: 0xd4d1c7, roughness: 0.8, metalness: 0.15, normal: 0.8 },
  core: { maps: 'panel', color: 0x4a4f5a, roughness: 0.75, metalness: 0.5, normal: 1.2 },
};

/** Stencil paint colours (plain pigment, never emissive). */
export const PAINT: Readonly<Record<PaintColor, number>> = {
  white: 0xdedbd0,
  yellow: PALETTE.hazardStripe,
  orange: PALETTE.safetyOrange,
  cyan: 0x3fbfd6,
  red: 0xb0382c,
  dark: 0x2b3036,
};

const GLOW_VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute vec2 aAnim;
uniform float uTime;
uniform float uBlink;
varying vec3 vColor;
#include <common>
#include <fog_pars_vertex>
void main() {
  float mode = aAnim.x;
  float phase = aAnim.y;
  float level = 1.0;
  if (mode > 2.5) {
    level = 0.72 + 0.28 * sin(6.2831853 * (uTime * 0.4 + phase));
  } else if (mode > 1.5) {
    float f = fract(uTime / ${BEACON_PERIOD.toFixed(3)} + phase);
    float b = f < 0.14 ? 1.0 : clamp(1.0 - (f - 0.14) * 5.0, 0.0, 1.0) * 0.35;
    level = mix(1.0, 0.04 + 0.96 * b, uBlink);
  } else if (mode > 0.5) {
    float f = fract(uTime * 0.5 - phase);
    level = 0.32 + 0.68 * smoothstep(0.62, 0.96, f) * (1.0 - smoothstep(0.96, 1.0, f));
  }
  vColor = aColor * level;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const GLOW_FRAGMENT = /* glsl */ `
uniform vec3 uTint;
varying vec3 vColor;
#include <common>
#include <fog_pars_fragment>
void main() {
  gl_FragColor = vec4(vColor * uTint, 1.0);
  #include <fog_fragment>
}`;

const NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  return vnoise(p) * 0.55 + vnoise(p * 2.13 + 7.1) * 0.3 + vnoise(p * 4.37 + 3.7) * 0.15;
}`;

const SLAG_VERTEX = /* glsl */ `
attribute vec3 aFlow;
varying vec2 vFlowUv;
varying float vAcross;
varying float vFall;
#include <common>
#include <fog_pars_vertex>
void main() {
  vFlowUv = aFlow.xy;
  vAcross = aFlow.z;
  vFall = step(1.5, abs(aFlow.z));
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const SLAG_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uHot;
uniform vec3 uGlow;
uniform vec3 uEmber;
uniform vec3 uCrust;
varying vec2 vFlowUv;
varying float vAcross;
varying float vFall;
#include <common>
#include <fog_pars_fragment>
${NOISE_GLSL}
void main() {
  // vFlowUv: x across the channel, y along the flow (metres). The falls run several times faster.
  float speed = mix(0.5, 2.8, vFall);
  vec2 p = vec2(vFlowUv.x, vFlowUv.y * 0.42 - uTime * speed * 0.36);
  float warp = fbm(p * 0.45 + vec2(0.0, uTime * 0.04));
  vec2 q = p * 0.85 + warp * 1.3;
  float n = fbm(q);
  float across = vFall > 0.5 ? 0.0 : abs(vAcross);
  // Dark crust plates drift on the melt and thicken toward the banks; a network of cracks glows
  // through them and open pools of melt run down the middle.
  float melt = 1.0 - smoothstep(0.34, 0.54, n + across * across * 0.24);
  float ridge = 1.0 - abs(2.0 * fbm(q * 2.1 + 11.0) - 1.0);
  float cracks = pow(ridge, 7.0);
  float heat = clamp(melt * (0.5 + 0.5 * warp) + cracks * (0.3 + 0.5 * (1.0 - melt)), 0.0, 1.0);
  float pulse = 0.9 + 0.1 * sin(uTime * 1.7 + vFlowUv.y * 0.4);
  vec3 color = uCrust * (0.25 + 0.75 * n);
  color = mix(color, uEmber, smoothstep(0.04, 0.4, heat));
  color += uGlow * smoothstep(0.28, 0.92, heat) * 1.9 * pulse;
  color += uHot * pow(heat, 6.0) * 1.2;
  color *= mix(1.0, 1.3, vFall);
  gl_FragColor = vec4(color, 1.0);
  #include <fog_fragment>
}`;

const GATE_VERTEX = /* glsl */ `
varying vec2 vP;
#include <common>
#include <fog_pars_vertex>
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vP = world.zy;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const GATE_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uOpen;
uniform float uPulse;
uniform vec2 uHit;
uniform vec4 uRect;
varying vec2 vP;
#include <common>
#include <fog_pars_fragment>
${NOISE_GLSL}
// Distance to the nearest hexagon edge (0 on the edge) for a cell size of 1.
float hexEdge(vec2 p) {
  const vec2 s = vec2(1.0, 1.7320508);
  vec2 a = mod(p, s) - s * 0.5;
  vec2 b = mod(p - s * 0.5, s) - s * 0.5;
  vec2 g = dot(a, a) < dot(b, b) ? a : b;
  g = abs(g);
  return 0.5 - max(g.x, dot(g, s * 0.5));
}
void main() {
  // Unstable while it dissolves: the pattern tears sideways in bands.
  float unstable = uOpen * (1.0 - uOpen) * 4.0;
  float band = floor(vP.y * 3.0 + uTime * 9.0);
  vec2 p = vP + vec2((hash21(vec2(band, floor(uTime * 24.0))) - 0.5) * 0.7 * unstable, 0.0);
  float edge = hexEdge(p * 1.7 + vec2(0.0, uTime * 0.22));
  float lines = 1.0 - smoothstep(0.0, 0.07, edge);
  float cells = smoothstep(0.1, 0.5, edge);
  float scan = 0.5 + 0.5 * sin(p.y * 15.0 - uTime * 3.2);
  float sweep = pow(0.5 + 0.5 * sin(p.y * 0.9 - uTime * 1.4), 6.0);
  // Brighter toward the frame.
  vec2 r = (vP - uRect.xy) / uRect.zw;
  float rim = 1.0 - smoothstep(0.0, 0.09, min(min(r.x, 1.0 - r.x) * uRect.z / uRect.w, min(r.y, 1.0 - r.y)));
  // Dissolve from the top down through a noise threshold; a white-hot front eats the field.
  float n = fbm(vP * 0.9 + vec2(3.0, uTime * 0.35)) * 0.75 + (1.0 - r.y) * 0.25;
  float threshold = uOpen * 1.08 - 0.04;
  if (n < threshold) discard;
  float front = 1.0 - smoothstep(threshold, threshold + 0.07, n);
  // Where the player touched the closed field: an expanding ripple.
  float d = distance(vP, uHit);
  float ripple = uPulse * exp(-abs(d - (1.0 - uPulse) * 2.6) * 3.5);
  float flicker = 1.0 - unstable * 0.45 * step(0.5, hash21(vec2(floor(uTime * 30.0), 3.0)));
  float alpha = (0.2 + lines * 0.5 + cells * scan * 0.07 + sweep * 0.12 + rim * 0.4) * flicker;
  alpha = clamp(alpha + front * 0.6 * step(0.001, uOpen) + ripple * 0.7, 0.0, 0.95);
  vec3 color = uColor * (0.85 + lines * 2.6 + rim * 1.8 + sweep * 0.9 + scan * 0.15);
  color += vec3(1.0, 0.92, 0.85) * (front * 4.0 * step(0.001, uOpen) + ripple * 3.0);
  gl_FragColor = vec4(color, alpha);
  #include <fog_fragment>
}`;

export interface GateMaterial {
  field: THREE.ShaderMaterial;
  frame: THREE.ShaderMaterial;
}

export interface WorldMaterials {
  surface(key: MatKey, overlay: boolean): THREE.MeshStandardMaterial;
  container: THREE.MeshStandardMaterial;
  crate: THREE.MeshStandardMaterial;
  member: THREE.MeshStandardMaterial;
  paint: THREE.MeshStandardMaterial;
  glow: THREE.ShaderMaterial;
  slag: THREE.ShaderMaterial;
  /** One field + one frame-light material per gate (same programs, own uniforms). */
  gate(): GateMaterial;
  /** A glow material with its own tint (hazard indicators, pad flashes). */
  indicator(): THREE.ShaderMaterial;
  /** Advance the shared shader clock. */
  setTime(seconds: number): void;
  dispose(): void;
}

export function createWorldMaterials(textures: WorldTextures): WorldMaterials {
  const time = { value: 0 };
  const created: THREE.Material[] = [];
  const track = <T extends THREE.Material>(m: T): T => {
    created.push(m);
    return m;
  };
  const surfaces = new Map<string, THREE.MeshStandardMaterial>();

  const standard = (maps: SurfaceMaps | null, spec: Omit<SurfaceSpec, 'maps'>): THREE.MeshStandardMaterial => {
    const m = new THREE.MeshStandardMaterial({
      color: spec.color,
      roughness: spec.roughness,
      metalness: spec.metalness,
      vertexColors: true,
    });
    if (maps) {
      m.map = maps.map;
      m.normalMap = maps.normalMap;
      m.roughnessMap = maps.roughnessMap;
      m.normalScale.set(spec.normal, spec.normal);
    }
    return track(m);
  };

  const glowUniforms = (tint: THREE.Color, blink: number): Record<string, THREE.IUniform> => ({
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    uTime: time,
    uTint: { value: tint },
    uBlink: { value: blink },
  });
  const makeGlow = (tint: THREE.Color, blink: number): THREE.ShaderMaterial =>
    track(
      new THREE.ShaderMaterial({
        name: 'world-glow',
        uniforms: glowUniforms(tint, blink),
        vertexShader: GLOW_VERTEX,
        fragmentShader: GLOW_FRAGMENT,
        fog: true,
      }),
    );

  const materials: WorldMaterials = {
    surface(key: MatKey, overlay: boolean): THREE.MeshStandardMaterial {
      const id = overlay ? `${key}+overlay` : key;
      let m = surfaces.get(id);
      if (!m) {
        const spec = SURFACES[key];
        m = standard(spec.maps ? textures[spec.maps] : null, spec);
        m.name = `world-${id}`;
        if (overlay) {
          // Flush paint: same surface, pulled toward the camera so it never z-fights its floor.
          m.polygonOffset = true;
          m.polygonOffsetFactor = -1;
          m.polygonOffsetUnits = -1;
        }
        surfaces.set(id, m);
      }
      return m;
    },
    container: standard(textures.container, { color: 0xffffff, roughness: 1, metalness: 0.2, normal: 1 }),
    crate: standard(textures.crate, { color: 0xffffff, roughness: 1, metalness: 0.15, normal: 1 }),
    member: standard(null, { color: 0xffffff, roughness: 0.6, metalness: 0.5, normal: 0 }),
    paint: track(
      new THREE.MeshStandardMaterial({
        name: 'world-paint',
        map: textures.atlas,
        alphaTest: 0.4,
        vertexColors: true,
        roughness: 0.85,
        metalness: 0,
        polygonOffset: true,
        polygonOffsetFactor: -1.5,
        polygonOffsetUnits: -1.5,
      }),
    ),
    glow: makeGlow(new THREE.Color(1, 1, 1), 1),
    slag: track(
      new THREE.ShaderMaterial({
        name: 'world-slag',
        uniforms: {
          ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
          uTime: time,
          uHot: { value: new THREE.Color(0xfff0c0) },
          uGlow: { value: new THREE.Color(PALETTE.hazard) },
          uEmber: { value: new THREE.Color(0x7a3206) },
          uCrust: { value: new THREE.Color(0x24130a) },
        },
        vertexShader: SLAG_VERTEX,
        fragmentShader: SLAG_FRAGMENT,
        fog: true,
        side: THREE.DoubleSide,
      }),
    ),
    gate(): GateMaterial {
      const field = track(
        new THREE.ShaderMaterial({
          name: 'world-gate',
          uniforms: {
            ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
            uTime: time,
            uColor: { value: new THREE.Color(PALETTE.enemy) },
            uOpen: { value: 0 },
            uPulse: { value: 0 },
            uHit: { value: new THREE.Vector2() },
            uRect: { value: new THREE.Vector4(0, 0, 1, 1) },
          },
          vertexShader: GATE_VERTEX,
          fragmentShader: GATE_FRAGMENT,
          fog: true,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      return { field, frame: makeGlow(new THREE.Color(PALETTE.enemy), 1) };
    },
    indicator(): THREE.ShaderMaterial {
      return makeGlow(new THREE.Color(0, 0, 0), 1);
    },
    setTime(seconds: number): void {
      time.value = seconds;
    },
    dispose(): void {
      for (const m of created) m.dispose();
      created.length = 0;
      surfaces.clear();
    },
  };
  materials.container.name = 'world-container';
  materials.crate.name = 'world-crate';
  materials.member.name = 'world-member';
  return materials;
}
