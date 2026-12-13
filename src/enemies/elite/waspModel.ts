/**
 * The wasp's body: geometry and materials, built once and shared by every wasp (each actor clones the
 * materials it animates). Model space: forward = -Z, origin = the middle of the thorax.
 *
 * 6 draw calls: body, left wings, right wings, wing blur, eye, thruster plume.
 */
import * as THREE from 'three';
import { RENDER_ORDER } from '../../core/constants';
import { clamp, lerp } from '../../core/math';
import { PALETTE } from '../../core/palette';
import { MeshBuilder, at, makeChassisMaterial, makeGlowMaterial, shadeGlow } from '../shared/build';

// --- shape -------------------------------------------------------------------------------------
/** Where the wings hinge on the thorax (x is mirrored for the left side). */
export const WASP_WING_X = 0.17;
export const WASP_WING_Y = 0.13;
export const WASP_WING_Z = -0.02;
export const WASP_WING_SPAN = 0.86;
/** The eye strip in the face: the weak point. */
export const WASP_EYE_Y = 0.02;
export const WASP_EYE_Z = -0.52;
/** Muzzles of the twin guns under the head. */
export const WASP_GUN_X = 0.1;
export const WASP_GUN_Y = -0.15;
export const WASP_MUZZLE_Z = -0.72;
/** Nozzle of the thruster under the tail. */
export const WASP_NOZZLE_Y = -0.2;
export const WASP_NOZZLE_Z = 0.5;

// --- look --------------------------------------------------------------------------------------
export const WASP_CHASSIS_GLOW = 2.2;
export const WASP_EYE_GLOW = 3.6;
export const WASP_PLUME_GLOW = 3;
export const WASP_BLUR_GLOW = 0.55;

const STEEL = 0x5b626b;
const PLATE = 0x474e57;
const SHADOW = 0x15181c;
const WING = 0x2c3138;

export interface WaspAssets {
  body: THREE.BufferGeometry;
  /** The right pair of wings around its hinge; the left pair is the same mesh mirrored by scale. */
  wings: THREE.BufferGeometry;
  /** Ghost blades over the whole sweep of both wing pairs: what the eye sees of a wing too fast to follow. */
  blur: THREE.BufferGeometry;
  eye: THREE.BufferGeometry;
  plume: THREE.BufferGeometry;
  chassis: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
  blurGlow: THREE.MeshBasicMaterial;
}

function buildBody(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const half = Math.PI / 2;
  // Thorax: a faceted barrel, widest at the wing roots.
  b.hexa(
    [-0.15, -0.14, -0.26, 0.15, -0.14, -0.26, 0.13, -0.14, 0.22, -0.13, -0.14, 0.22, -0.2, 0.14, -0.22, 0.2, 0.14, -0.22, 0.16, 0.14, 0.2, -0.16, 0.14, 0.2],
    PALETTE.gunmetal,
  );
  b.hexa(
    [-0.15, 0.14, -0.18, 0.15, 0.14, -0.18, 0.11, 0.14, 0.16, -0.11, 0.14, 0.16, -0.09, 0.22, -0.12, 0.09, 0.22, -0.12, 0.06, 0.2, 0.12, -0.06, 0.2, 0.12],
    PLATE,
  );
  // Head: a wedge that narrows to the face, with a brow over the eye strip.
  b.hexa(
    [-0.13, -0.1, -0.5, 0.13, -0.1, -0.5, 0.14, -0.13, -0.26, -0.14, -0.13, -0.26, -0.11, 0.09, -0.5, 0.11, 0.09, -0.5, 0.17, 0.13, -0.24, -0.17, 0.13, -0.24],
    PALETTE.gunmetalLight,
  );
  b.hexa(
    [-0.14, 0.07, -0.56, 0.14, 0.07, -0.56, 0.14, 0.07, -0.42, -0.14, 0.07, -0.42, -0.1, 0.12, -0.5, 0.1, 0.12, -0.5, 0.13, 0.15, -0.4, -0.13, 0.15, -0.4],
    PLATE,
  );
  b.box(0.24, 0.1, 0.05, at(0, WASP_EYE_Y, -0.485), SHADOW);
  // Mandible guards either side of the guns.
  for (const s of [-1, 1]) {
    b.hexa(
      [
        s * 0.15, -0.2, -0.56, s * 0.19, -0.2, -0.56, s * 0.19, -0.2, -0.3, s * 0.15, -0.2, -0.3,
        s * 0.12, -0.08, -0.5, s * 0.16, -0.08, -0.5, s * 0.17, -0.08, -0.28, s * 0.13, -0.08, -0.28,
      ],
      STEEL,
    );
    // Guns: breech, barrel, hot bore.
    b.box(0.09, 0.09, 0.2, at(s * WASP_GUN_X, WASP_GUN_Y, -0.36), SHADOW);
    b.add(new THREE.CylinderGeometry(0.028, 0.034, 0.3, 6), at(s * WASP_GUN_X, WASP_GUN_Y, -0.57, half, 0, 0), STEEL, { smooth: true });
    b.add(new THREE.CylinderGeometry(0.04, 0.04, 0.05, 6), at(s * WASP_GUN_X, WASP_GUN_Y, WASP_MUZZLE_Z + 0.03, half, 0, 0), PALETTE.gunmetal);
    b.add(new THREE.CylinderGeometry(0.022, 0.022, 0.012, 6), at(s * WASP_GUN_X, WASP_GUN_Y, WASP_MUZZLE_Z + 0.002, half, 0, 0), 0xffffff, { glow: true });
    // Wing roots: the hinge housings on the shoulders, each with a running light.
    b.box(0.1, 0.09, 0.24, at(s * (WASP_WING_X + 0.02), WASP_WING_Y, WASP_WING_Z + 0.04), STEEL);
    b.box(0.02, 0.03, 0.14, at(s * (WASP_WING_X + 0.075), WASP_WING_Y + 0.01, WASP_WING_Z + 0.04), 0xffffff, { glow: true });
    // Antennae.
    b.hexa(
      [
        s * 0.05, 0.12, -0.44, s * 0.065, 0.12, -0.44, s * 0.065, 0.12, -0.42, s * 0.05, 0.12, -0.42,
        s * 0.15, 0.3, -0.7, s * 0.158, 0.3, -0.7, s * 0.158, 0.3, -0.69, s * 0.15, 0.3, -0.69,
      ],
      STEEL,
    );
  }
  // Abdomen: three segments curving down to the sting, a lit seam between each.
  const segments: [number, number, number, number, number][] = [
    // z0, z1, half width, y centre, half height
    [0.22, 0.42, 0.14, -0.02, 0.13],
    [0.44, 0.62, 0.115, -0.07, 0.105],
    [0.64, 0.8, 0.08, -0.13, 0.075],
  ];
  for (const [z0, z1, w, y, h] of segments) {
    b.hexa(
      [-w, y - h, z0, w, y - h, z0, w * 0.8, y - h * 0.9 - 0.03, z1, -w * 0.8, y - h * 0.9 - 0.03, z1, -w, y + h, z0, w, y + h, z0, w * 0.8, y + h * 0.8 - 0.03, z1, -w * 0.8, y + h * 0.8 - 0.03, z1],
      PALETTE.gunmetal,
    );
    b.box(w * 1.7, h * 1.5, 0.018, at(0, y - 0.01, z1 + 0.01), 0xffffff, { glow: true });
  }
  // Sting.
  b.hexa(
    [-0.04, -0.2, 0.8, 0.04, -0.2, 0.8, 0.008, -0.3, 1.02, -0.008, -0.3, 1.02, -0.04, -0.11, 0.8, 0.04, -0.11, 0.8, 0.008, -0.29, 1.02, -0.008, -0.29, 1.02],
    STEEL,
  );
  // Thruster bell under the tail.
  b.add(new THREE.CylinderGeometry(0.05, 0.075, 0.1, 6), at(0, WASP_NOZZLE_Y + 0.04, WASP_NOZZLE_Z, 0.5, 0, 0), STEEL);
  // Dorsal fin.
  b.hexa(
    [-0.012, 0.2, -0.04, 0.012, 0.2, -0.04, 0.012, 0.18, 0.2, -0.012, 0.18, 0.2, -0.008, 0.3, 0.1, 0.008, 0.3, 0.1, 0.008, 0.34, 0.26, -0.008, 0.34, 0.26],
    STEEL,
  );
  return b.build();
}

/** Corners of one blade lying flat (y = 0) from the hinge out along +X: [root fore, root aft, tip aft, tip fore]. */
const BLADES: [number, number, number, number, number, number, number, number][] = [
  // fore wing: long, swept slightly forward
  [0.02, -0.12, 0.04, 0.04, WASP_WING_SPAN, 0.1, WASP_WING_SPAN - 0.1, -0.2],
  // hind wing: shorter, swept back
  [0.02, 0.07, 0.03, 0.2, WASP_WING_SPAN * 0.72, 0.4, WASP_WING_SPAN * 0.76, 0.14],
];

/** The right wing pair around its hinge: two thin plates with a lit leading edge. */
function buildWings(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const t = 0.008;
  for (const [x0, z0, x1, z1, x2, z2, x3, z3] of BLADES) {
    b.hexa([x0, -t, z0, x3, -t, z3, x2, -t, z2, x1, -t, z1, x0, t, z0, x3, t, z3, x2, t, z2, x1, t, z1], WING);
    // Leading-edge spar.
    b.hexa(
      [x0, -t * 1.6, z0, x3, -t * 1.6, z3, x3, -t * 1.6, z3 + 0.03, x0, -t * 1.6, z0 + 0.03, x0, t * 1.6, z0, x3, t * 1.6, z3, x3, t * 1.6, z3 + 0.03, x0, t * 1.6, z0 + 0.03],
      0xffffff,
      { glow: true },
    );
  }
  return b.build();
}

/** Angles (radians above the horizontal) between which the wings beat. */
export const WASP_BEAT_LOW = -0.32;
export const WASP_BEAT_HIGH = 0.62;
const GHOSTS = 6;

/**
 * Both wing pairs as a fan of ghost blades over the whole beat, around the body origin. Brightness
 * falls toward the hinge and peaks where a beating wing turns around (where it spends most time).
 */
function buildBlur(): THREE.BufferGeometry {
  const positions: number[] = [];
  const shades: number[] = [];
  const push = (side: number, angle: number, x: number, z: number, shade: number): void => {
    positions.push(side * (WASP_WING_X + x * Math.cos(angle)), WASP_WING_Y + x * Math.sin(angle), WASP_WING_Z + z);
    shades.push(shade, shade, shade);
  };
  for (const side of [-1, 1]) {
    for (let g = 0; g < GHOSTS; g++) {
      const u = g / (GHOSTS - 1);
      const angle = lerp(WASP_BEAT_LOW, WASP_BEAT_HIGH, u);
      const dwell = 0.35 + 0.65 * Math.abs(u * 2 - 1);
      for (const [x0, z0, x1, z1, x2, z2, x3, z3] of BLADES) {
        const quad: [number, number][] = [[x0, z0], [x3, z3], [x2, z2], [x1, z1]];
        for (const i of [0, 1, 2, 0, 2, 3]) {
          const [x, z] = quad[i] as [number, number];
          push(side, angle, x, z, dwell * clamp(x / WASP_WING_SPAN, 0.05, 1));
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

let assets: WaspAssets | null = null;

export function waspAssets(accent: number): WaspAssets {
  if (!assets) {
    // The eye: a strip that wraps the face, hottest in the middle.
    const eye = new THREE.BoxGeometry(0.22, 0.07, 0.04, 6, 1, 1);
    shadeGlow(eye, (x) => lerp(1.5, 0.35, clamp(Math.abs(x) / 0.11, 0, 1)));
    // The plume: a cone with its base at the nozzle, pointing back and down.
    const plume = new THREE.ConeGeometry(0.06, 0.42, 6, 3, true);
    plume.rotateX(Math.PI);
    plume.translate(0, -0.21, 0);
    shadeGlow(plume, (_x, y) => lerp(1.5, 0.08, Math.pow(clamp(-y / 0.42, 0, 1), 0.7)));
    const blurGlow = makeGlowMaterial(accent, WASP_BLUR_GLOW, true);
    blurGlow.name = 'enemies:waspBlur';
    blurGlow.transparent = true;
    blurGlow.blending = THREE.AdditiveBlending;
    blurGlow.depthWrite = false;
    blurGlow.side = THREE.DoubleSide;
    assets = {
      body: buildBody(),
      wings: buildWings(),
      blur: buildBlur(),
      eye,
      plume,
      chassis: makeChassisMaterial(accent, WASP_CHASSIS_GLOW),
      glow: makeGlowMaterial(accent, WASP_EYE_GLOW, true),
      blurGlow,
    };
  }
  return assets;
}

export interface WaspParts {
  /** The whole machine: pitches, banks and bobs as one. */
  frame: THREE.Group;
  wingRight: THREE.Mesh;
  wingLeft: THREE.Mesh;
  blur: THREE.Mesh;
  eye: THREE.Mesh;
  plume: THREE.Mesh;
  chassis: THREE.MeshStandardMaterial;
  eyeGlow: THREE.MeshBasicMaterial;
  plumeGlow: THREE.MeshBasicMaterial;
  blurGlow: THREE.MeshBasicMaterial;
}

/** One wasp's meshes under `root`, with its own clones of the materials it animates. */
export function buildWasp(root: THREE.Group, accent: number): WaspParts {
  const shared = waspAssets(accent);
  const chassis = shared.chassis.clone();
  const eyeGlow = shared.glow.clone();
  const plumeGlow = shared.glow.clone();
  const blurGlow = shared.blurGlow.clone();
  const frame = new THREE.Group();
  frame.rotation.order = 'YXZ';
  const body = new THREE.Mesh(shared.body, chassis);
  body.castShadow = true;
  const wingRight = new THREE.Mesh(shared.wings, chassis);
  wingRight.position.set(WASP_WING_X, WASP_WING_Y, WASP_WING_Z);
  wingRight.castShadow = true;
  const wingLeft = new THREE.Mesh(shared.wings, chassis);
  wingLeft.position.set(-WASP_WING_X, WASP_WING_Y, WASP_WING_Z);
  // The same blades mirrored through the hinge (the renderer flips the winding of a mirrored mesh).
  wingLeft.scale.x = -1;
  wingLeft.castShadow = true;
  const blur = new THREE.Mesh(shared.blur, blurGlow);
  blur.renderOrder = RENDER_ORDER.ENEMY_SHIELD;
  const eye = new THREE.Mesh(shared.eye, eyeGlow);
  eye.position.set(0, WASP_EYE_Y, WASP_EYE_Z + 0.02);
  const plume = new THREE.Mesh(shared.plume, plumeGlow);
  plume.position.set(0, WASP_NOZZLE_Y, WASP_NOZZLE_Z);
  plume.rotation.x = -1.05;
  frame.add(body, wingRight, wingLeft, blur, eye, plume);
  root.add(frame);
  return { frame, wingRight, wingLeft, blur, eye, plume, chassis, eyeGlow, plumeGlow, blurGlow };
}
