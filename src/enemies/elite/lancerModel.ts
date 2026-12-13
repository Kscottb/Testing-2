/**
 * The lancer's body: geometry and materials, built once and shared by every lancer (each actor clones
 * the materials it animates). Model space: forward = -Z, origin = the floor under the hub.
 *
 * 6 draw calls: hub, head, lens, three legs.
 */
import * as THREE from 'three';
import { clamp, lerp, TAU } from '../../core/math';
import { PALETTE } from '../../core/palette';
import { MeshBuilder, at, makeChassisMaterial, makeGlowMaterial, shadeGlow } from '../shared/build';

// --- shape -------------------------------------------------------------------------------------
/** Height of the hub's centre over the floor while it walks, and how far it sinks when it plants. */
export const LANCER_HUB_Y = 1.5;
export const LANCER_PLANT_DROP = 0.22;
/** The head's pivot above the hub centre, and the lens in front of that pivot. */
export const LANCER_HEAD_Y = 0.45;
export const LANCER_LENS_Z = -0.92;
export const LANCER_LENS_RADIUS = 0.13;
/** Hips: on the hub at this radius, this far below its centre. */
export const LANCER_HIP_RADIUS = 0.4;
export const LANCER_HIP_Y = -0.04;
/** Modelled length of a leg from hip to toe (it is stretched a little to reach its foot). */
export const LANCER_LEG_LENGTH = 1.7;
/** Feet stand on a circle of this radius while it walks, and of this one when it has planted. */
export const LANCER_STANCE = 1.15;
export const LANCER_STANCE_PLANTED = 1.42;
/**
 * Unit XZ directions of the three legs in model space: one straight back (it takes the recoil), two
 * splayed to the front.
 */
export const LANCER_LEG_DIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [0.866, -0.5],
  [-0.866, -0.5],
];

// --- look --------------------------------------------------------------------------------------
export const LANCER_CHASSIS_GLOW = 2.2;
export const LANCER_LENS_GLOW = 3.2;

const STEEL = 0x5b626b;
const PLATE = 0x474e57;
const SHADOW = 0x14171b;

export interface LancerAssets {
  hub: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  lens: THREE.BufferGeometry;
  leg: THREE.BufferGeometry;
  chassis: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
}

/** The hub around its own centre: a hexagonal drum, the turret collar, and the capacitor slung below. */
function buildHub(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  b.add(new THREE.CylinderGeometry(0.4, 0.5, 0.34, 6), at(0, 0, 0, 0, Math.PI / 6, 0), PALETTE.gunmetal);
  b.add(new THREE.CylinderGeometry(0.3, 0.4, 0.12, 6), at(0, 0.23, 0, 0, Math.PI / 6, 0), PLATE);
  b.add(new THREE.CylinderGeometry(0.24, 0.24, 0.07, 10), at(0, 0.32, 0), STEEL);
  b.add(new THREE.CylinderGeometry(0.265, 0.265, 0.025, 10), at(0, 0.3, 0), 0xffffff, { glow: true });
  // Belly plate and the capacitor: three charged bands and a discharge spike.
  b.add(new THREE.CylinderGeometry(0.44, 0.3, 0.12, 6), at(0, -0.23, 0, 0, Math.PI / 6, 0), PLATE);
  b.add(new THREE.CylinderGeometry(0.19, 0.22, 0.46, 8), at(0, -0.5, 0), PALETTE.gunmetalLight, { smooth: true });
  for (const y of [-0.36, -0.5, -0.64]) {
    b.add(new THREE.CylinderGeometry(0.228, 0.228, 0.03, 8), at(0, y, 0), 0xffffff, { glow: true });
  }
  b.add(new THREE.ConeGeometry(0.17, 0.26, 8), at(0, -0.85, 0, Math.PI, 0, 0), STEEL);
  // Hip housings, one per leg, each with a lit status bar.
  for (const [dx, dz] of LANCER_LEG_DIRS) {
    const yaw = Math.atan2(dx, dz);
    b.box(0.26, 0.22, 0.3, at(dx * 0.4, LANCER_HIP_Y, dz * 0.4, 0, yaw, 0), PALETTE.gunmetalLight);
    b.box(0.12, 0.03, 0.02, at(dx * 0.555, LANCER_HIP_Y + 0.06, dz * 0.555, 0, yaw, 0), 0xffffff, { glow: true });
  }
  return b.build();
}

/** The head around its pivot: a long emitter housing with the lens in its muzzle. */
function buildHead(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const half = Math.PI / 2;
  // Neck.
  b.add(new THREE.CylinderGeometry(0.13, 0.17, 0.16, 8), at(0, -0.1, 0.04), STEEL);
  // Core housing, tapering to the barrel.
  b.hexa(
    [-0.17, -0.1, -0.28, 0.17, -0.1, -0.28, 0.19, -0.12, 0.38, -0.19, -0.12, 0.38, -0.13, 0.17, -0.26, 0.13, 0.17, -0.26, 0.15, 0.2, 0.36, -0.15, 0.2, 0.36],
    PALETTE.gunmetal,
  );
  // Barrel shroud and the hood around the lens.
  b.add(new THREE.CylinderGeometry(0.1, 0.125, 0.5, 8), at(0, 0.02, -0.52, half, 0, 0), PALETTE.gunmetalLight, { smooth: true });
  b.add(new THREE.CylinderGeometry(0.17, 0.12, 0.16, 8), at(0, 0.02, -0.82, half, 0, 0), STEEL);
  b.add(new THREE.CylinderGeometry(0.145, 0.145, 0.03, 8), at(0, 0.02, -0.885, half, 0, 0), SHADOW);
  // Focusing rails along the barrel, lit.
  for (const s of [-1, 1]) {
    b.box(0.025, 0.03, 0.46, at(s * 0.125, 0.02, -0.52), 0xffffff, { glow: true });
    // Charge cells strapped to the flanks.
    b.add(new THREE.CylinderGeometry(0.065, 0.065, 0.42, 6), at(s * 0.235, 0, 0.1, half, 0, 0), PLATE, { smooth: true });
    b.add(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 6), at(s * 0.235, 0, -0.12, half, 0, 0), 0xffffff, { glow: true });
  }
  // Sight rail on top, cooling fins at the back, a whip antenna.
  b.box(0.06, 0.06, 0.5, at(0, 0.215, -0.06), STEEL);
  b.box(0.035, 0.035, 0.03, at(0, 0.215, -0.32), 0xffffff, { glow: true });
  for (const z of [0.4, 0.46, 0.52]) b.box(0.36, 0.3, 0.02, at(0, 0.04, z), PLATE);
  b.hexa(
    [0.09, 0.2, 0.2, 0.11, 0.2, 0.2, 0.11, 0.2, 0.22, 0.09, 0.2, 0.22, 0.13, 0.62, 0.4, 0.14, 0.62, 0.4, 0.14, 0.62, 0.41, 0.13, 0.62, 0.41],
    STEEL,
  );
  return b.build();
}

/**
 * One leg hanging from its hip along -Y (front = +Z): a thigh that rises to a high knee, then a long
 * shin down to a spiked toe.
 */
function buildLeg(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const side = new THREE.Vector3(1, 0, 0);
  const hip = new THREE.Vector3(0, 0, 0);
  const knee = new THREE.Vector3(0, -0.34, 0.62);
  const toe = new THREE.Vector3(0, -LANCER_LEG_LENGTH, 0);
  b.add(new THREE.CylinderGeometry(0.1, 0.1, 0.2, 8), at(0, 0, 0, 0, 0, Math.PI / 2), STEEL, { smooth: true });
  b.strut(hip, knee, side, 0.13, 0.12, 0.1, 0.1, PALETTE.gunmetal);
  b.add(new THREE.CylinderGeometry(0.085, 0.085, 0.17, 8), at(knee.x, knee.y, knee.z, 0, 0, Math.PI / 2), STEEL, { smooth: true });
  b.strut(knee, toe, side, 0.1, 0.11, 0.03, 0.03, PALETTE.gunmetalLight);
  // Shin guard over the upper shin and a lit strip down its front.
  const guardTop = new THREE.Vector3().lerpVectors(knee, toe, 0.04).add(new THREE.Vector3(0, 0.02, 0.05));
  const guardEnd = new THREE.Vector3().lerpVectors(knee, toe, 0.45).add(new THREE.Vector3(0, 0, 0.045));
  b.strut(guardTop, guardEnd, side, 0.14, 0.05, 0.08, 0.03, PLATE);
  const stripTop = new THREE.Vector3().lerpVectors(knee, toe, 0.5).add(new THREE.Vector3(0, 0, 0.04));
  const stripEnd = new THREE.Vector3().lerpVectors(knee, toe, 0.82).add(new THREE.Vector3(0, 0, 0.025));
  b.strut(stripTop, stripEnd, side, 0.03, 0.02, 0.02, 0.02, 0xffffff, { glow: true });
  // Spur above the toe.
  b.hexa(
    [-0.02, -1.5, -0.03, 0.02, -1.5, -0.03, 0.02, -1.5, 0.02, -0.02, -1.5, 0.02, -0.006, -1.62, -0.16, 0.006, -1.62, -0.16, 0.006, -1.6, -0.15, -0.006, -1.6, -0.15],
    STEEL,
  );
  return b.build();
}

/** Brightness of the lens by the angle from its pole (0..1 = pole..rim): a hot core in a dimmer ring. */
function lensShade(t: number): number {
  if (t < 0.3) return lerp(1.9, 1.3, t / 0.3);
  if (t < 0.5) return lerp(1.3, 0.25, (t - 0.3) / 0.2);
  return lerp(0.25, 0.9, (t - 0.5) / 0.5);
}

let assets: LancerAssets | null = null;

export function lancerAssets(accent: number): LancerAssets {
  if (!assets) {
    // The front half of a sphere with its pole forward, shaded in rings around the pole.
    const lens = new THREE.SphereGeometry(LANCER_LENS_RADIUS, 16, 7, 0, TAU, 0, Math.PI * 0.5);
    lens.rotateX(-Math.PI / 2);
    shadeGlow(lens, (_x, _y, z) => lensShade(Math.acos(clamp(-z / LANCER_LENS_RADIUS, -1, 1)) / (Math.PI * 0.5)));
    assets = {
      hub: buildHub(),
      head: buildHead(),
      lens,
      leg: buildLeg(),
      chassis: makeChassisMaterial(accent, LANCER_CHASSIS_GLOW),
      glow: makeGlowMaterial(accent, LANCER_LENS_GLOW, true),
    };
  }
  return assets;
}

export interface LancerParts {
  /** Hub + head: rides up and down on the legs. */
  rig: THREE.Group;
  /** Turns (yaw, then pitch) on the hub; the lens is its child. */
  head: THREE.Mesh;
  lens: THREE.Mesh;
  legs: THREE.Mesh[];
  chassis: THREE.MeshStandardMaterial;
  lensGlow: THREE.MeshBasicMaterial;
}

/** One lancer's meshes under `root`, with its own clones of the materials it animates. */
export function buildLancer(root: THREE.Group, accent: number): LancerParts {
  const shared = lancerAssets(accent);
  const chassis = shared.chassis.clone();
  const lensGlow = shared.glow.clone();
  const rig = new THREE.Group();
  rig.position.y = LANCER_HUB_Y;
  const hub = new THREE.Mesh(shared.hub, chassis);
  hub.castShadow = true;
  const head = new THREE.Mesh(shared.head, chassis);
  head.castShadow = true;
  head.position.y = LANCER_HEAD_Y;
  head.rotation.order = 'YXZ';
  const lens = new THREE.Mesh(shared.lens, lensGlow);
  lens.position.set(0, 0.02, LANCER_LENS_Z + 0.06);
  head.add(lens);
  rig.add(hub, head);
  const legs: THREE.Mesh[] = [];
  for (let i = 0; i < LANCER_LEG_DIRS.length; i++) {
    const leg = new THREE.Mesh(shared.leg, chassis);
    leg.castShadow = true;
    legs.push(leg);
    root.add(leg);
  }
  root.add(rig);
  return { rig, head, lens, legs, chassis, lensGlow };
}
