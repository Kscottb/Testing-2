/**
 * The four guns and the gauntlets, built from primitives. Every gun is one merged body plus a few rigid
 * moving parts (magazine, bolt, pump, coils, power cell, missile rack), an on-model muzzle flash, a small
 * ammo screen and — for the rail rifle — a charge glow. Gun space: origin at the top of the pistol grip
 * on the centre line, x right, y up, -z down the barrel.
 */
import * as THREE from 'three';
import { RENDER_ORDER } from '../../core/constants';
import type { WeaponId } from '../../core/types';
import { FINISH as F, Sculpt } from './build';
import { TONE as T } from './materials';
import type { ViewMaterials } from './materials';

/** Where a hand sits: palm position, the direction its forearm leaves in and where the back of the hand faces. */
export interface HandPose {
  x: number;
  y: number;
  z: number;
  /** Forearm direction (from the wrist toward the elbow). */
  fx: number;
  fy: number;
  fz: number;
  /** Direction from the gripped object toward the palm. */
  nx: number;
  ny: number;
  nz: number;
}

export interface GunModel {
  readonly id: WeaponId;
  readonly group: THREE.Group;
  /** Rigid moving parts; their rest transform is the identity (the rack: its own axis). */
  readonly partA: THREE.Mesh;
  readonly partB: THREE.Mesh | null;
  readonly flash: THREE.Mesh;
  readonly readout: THREE.Mesh;
  readonly glow: THREE.Mesh | null;
  /** Gun-space points: barrel tip, ejection port, rear vent, and a point on the sight line. */
  readonly muzzle: THREE.Vector3;
  readonly eject: THREE.Vector3;
  readonly rear: THREE.Vector3;
  readonly sight: THREE.Vector3;
  /** Hip pose of the gun in view space (for a 16:9 view) and how far ahead of the eye it is held when aimed. */
  readonly hip: readonly [number, number, number, number, number, number];
  readonly aimDistance: number;
  readonly right: HandPose;
  readonly left: HandPose;
  /** Recoil feel of the model: metres back, radians up, per shot. */
  readonly kickBack: number;
  readonly kickPitch: number;
  /** Flash size multiplier. */
  readonly flashScale: number;
}

function mesh(name: string, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.name = name;
  m.frustumCulled = false;
  m.matrixAutoUpdate = true;
  return m;
}

/** Two crossed blades down the barrel and a star facing the shooter; unit size, scaled per gun. */
function flashGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]): void => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
  };
  const L = 0.34;
  const W = 0.11;
  // Blades start a little behind the muzzle so the bright core sits on it.
  quad([-W, 0, 0.06], [W, 0, 0.06], [W, 0, -L], [-W, 0, -L]);
  quad([0, -W, 0.06], [0, W, 0.06], [0, W, -L], [0, -W, -L]);
  const S = 0.15;
  quad([-S, -S, -0.02], [S, -S, -0.02], [S, S, -0.02], [-S, S, -0.02]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return g;
}

const screenEuler = new THREE.Euler();
const screenNormal = new THREE.Vector3();
const quarterTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

/** Housing of the ammo screen: thickness, edge chamfer and how far the pane floats above its top face (metres). */
const SCREEN_THICKNESS = 0.014;
const SCREEN_CHAMFER = 0.004;
const SCREEN_GAP = 0.0007;

/** The ammo screen: sculpts its housing (tilted back by `rx`, rolled by `rz`) and returns the lit pane on top of it. */
function screen(s: Sculpt, mats: ViewMaterials, w: number, x: number, y: number, z: number, rx: number, rz = 0): THREE.Mesh {
  const h = w / 2;
  s.paint(T.dark, F.polymer).slab(w + 0.008, SCREEN_THICKNESS, h + 0.022, SCREEN_CHAMFER, x, y, z, rx, 0, rz);
  const m = mesh('readout', new THREE.PlaneGeometry(w, h), mats.readout);
  m.quaternion.setFromEuler(screenEuler.set(rx, 0, rz, 'YXZ'));
  screenNormal.set(0, 1, 0).applyQuaternion(m.quaternion);
  m.position.set(x, y, z).addScaledVector(screenNormal, SCREEN_THICKNESS / 2 + Sculpt.swell(SCREEN_CHAMFER) + SCREEN_GAP);
  m.quaternion.multiply(quarterTurn);
  return m;
}

function assemble(
  id: WeaponId,
  mats: ViewMaterials,
  flashGeo: THREE.BufferGeometry,
  body: THREE.BufferGeometry,
  partA: THREE.BufferGeometry,
  partB: THREE.BufferGeometry | null,
  readout: THREE.Mesh,
  glow: THREE.Mesh | null,
  spec: Omit<GunModel, 'id' | 'group' | 'partA' | 'partB' | 'flash' | 'readout' | 'glow'>,
): GunModel {
  const group = new THREE.Group();
  group.name = id;
  group.rotation.order = 'YXZ';
  const a = mesh(`${id}:a`, partA, mats.body);
  const b = partB ? mesh(`${id}:b`, partB, mats.body) : null;
  const flash = mesh(`${id}:flash`, flashGeo, mats.flash);
  flash.position.copy(spec.muzzle);
  flash.renderOrder = RENDER_ORDER.FX_ADDITIVE;
  flash.visible = false;
  group.add(mesh(`${id}:body`, body, mats.body), a, readout, flash);
  if (b) group.add(b);
  if (glow) group.add(glow);
  group.visible = false;
  return { id, group, partA: a, partB: b, flash, readout, glow, ...spec };
}

function buildVector(s: Sculpt, mats: ViewMaterials, flashGeo: THREE.BufferGeometry): GunModel {
  s.paint(T.slate, F.polymer).prism([[-0.12, -0.006], [0.2, -0.006], [0.225, 0.012], [0.225, 0.062], [-0.02, 0.062], [-0.05, 0.05], [-0.12, 0.05]], 0.05, 0.007, 0, 0, 0);
  s.paint(T.shell, F.shell).slab(0.058, 0.064, 0.25, 0.013, 0, 0.034, -0.335);
  s.paint(T.shell, F.shell).slab(0.054, 0.02, 0.1, 0.006, 0, 0.066, -0.13);
  s.paint(T.dark, F.polymer).slab(0.022, 0.012, 0.3, 0.003, 0, 0.07, -0.32);
  for (let i = 0; i < 4; i++) s.paint(T.dark, F.polymer).box(0.0605, 0.011, 0.026, 0, 0.044, -0.25 - 0.048 * i);
  s.paint(T.glow, F.glow).box(0.0595, 0.004, 0.2, 0, 0.016, -0.335);
  s.paint(T.steel, F.metal).tube(0.0115, 0.12, 10, 0, 0.034, -0.5);
  s.paint(T.dark, F.metal).tube(0.02, 0.06, 8, 0, 0.034, -0.552);
  s.paint(T.glow, F.glow).tube(0.0206, 0.005, 8, 0, 0.034, -0.528);
  s.paint(T.dark, F.metal).tube(0.008, 0.2, 6, 0, 0.004, -0.31);
  s.paint(T.graphite, F.polymer).prism([[-0.23, -0.03], [-0.12, -0.004], [-0.12, 0.048], [-0.21, 0.052], [-0.23, 0.042]], 0.036, 0.007, 0, 0, 0);
  s.paint(T.shell, F.shell).slab(0.04, 0.014, 0.07, 0.005, 0, 0.054, 0.165);
  s.paint(T.rubber, F.rubber).slab(0.042, 0.085, 0.02, 0.007, 0, 0.008, 0.238);
  s.paint(T.rubber, F.rubber).slab(0.034, 0.11, 0.046, 0.009, 0, -0.06, 0.032, 0.28);
  s.paint(T.dark, F.polymer).box(0.01, 0.005, 0.075, 0, -0.05, -0.035).box(0.01, 0.045, 0.005, 0, -0.028, -0.072);
  s.paint(T.dark, F.polymer).slab(0.042, 0.034, 0.066, 0.006, 0, -0.02, -0.11);
  // Reflex sight: a frame, a pane and the dot the aim lines up with.
  s.paint(T.dark, F.polymer).slab(0.034, 0.012, 0.06, 0.003, 0, 0.074, -0.03);
  s.box(0.004, 0.04, 0.008, -0.016, 0.098, -0.052).box(0.004, 0.04, 0.008, 0.016, 0.098, -0.052).box(0.036, 0.004, 0.008, 0, 0.12, -0.052);
  s.paint(T.glow, F.glow).box(0.0028, 0.0028, 0.001, 0, 0.1, -0.052);
  const readout = screen(s, mats, 0.044, 0, 0.066, 0.064, 0.55);
  s.paint(T.steel, F.metal).box(0.004, 0.03, 0.07, 0.027, 0.036, -0.04);
  const body = s.build();

  s.paint(T.dark, F.polymer).slab(0.03, 0.14, 0.05, 0.007, 0, -0.095, -0.108, 0.1);
  s.paint(T.glow, F.glow).box(0.0315, 0.06, 0.006, 0, -0.085, -0.082, 0.1);
  s.paint(T.steel, F.metal).slab(0.034, 0.014, 0.054, 0.004, 0, -0.166, -0.115, 0.1);
  const magazine = s.build();

  s.paint(T.steel, F.metal).slab(0.014, 0.012, 0.032, 0.003, 0.033, 0.04, -0.062);
  s.tube(0.006, 0.02, 6, 0.044, 0.04, -0.07, 0.006, 0, Math.PI / 2);
  const bolt = s.build();

  return assemble('vector', mats, flashGeo, body, magazine, bolt, readout, null, {
    muzzle: new THREE.Vector3(0, 0.034, -0.585),
    eject: new THREE.Vector3(0.036, 0.042, -0.04),
    rear: new THREE.Vector3(0, 0.03, 0.23),
    sight: new THREE.Vector3(0, 0.1, 0),
    hip: [0.2, -0.186, -0.6, 0.03, 0.1, -0.03],
    aimDistance: 0.3,
    right: { x: 0, y: -0.062, z: 0.034, fx: 0.42, fy: -0.5, fz: 0.76, nx: 1, ny: 0, nz: 0.1 },
    left: { x: 0, y: 0.008, z: -0.3, fx: -0.5, fy: -0.6, fz: 0.62, nx: 0.77, ny: -0.64, nz: 0 },
    kickBack: 0.022,
    kickPitch: 0.022,
    flashScale: 0.72,
  });
}

function buildBreaker(s: Sculpt, mats: ViewMaterials, flashGeo: THREE.BufferGeometry): GunModel {
  s.paint(T.slate, F.polymer).prism([[-0.1, -0.012], [0.17, -0.012], [0.19, 0.004], [0.19, 0.072], [-0.04, 0.072], [-0.1, 0.046]], 0.074, 0.01, 0, 0, 0);
  s.paint(T.steel, F.metal).tube(0.0205, 0.43, 10, -0.0215, 0.042, -0.39).tube(0.0205, 0.43, 10, 0.0215, 0.042, -0.39);
  s.paint(T.dark, F.metal).tube(0.0135, 0.01, 10, -0.0215, 0.042, -0.602).tube(0.0135, 0.01, 10, 0.0215, 0.042, -0.602);
  s.paint(T.dark, F.metal).slab(0.094, 0.052, 0.03, 0.01, 0, 0.04, -0.565).slab(0.094, 0.052, 0.02, 0.01, 0, 0.04, -0.4);
  s.paint(T.dark, F.metal).tube(0.016, 0.37, 8, 0, 0.0, -0.36);
  s.paint(T.shell, F.shell).slab(0.084, 0.016, 0.33, 0.006, 0, 0.07, -0.35);
  for (let i = 0; i < 5; i++) s.paint(T.dark, F.polymer).box(0.052, 0.0175, 0.02, 0, 0.07, -0.23 - 0.055 * i);
  s.paint(T.glow, F.glow).box(0.007, 0.01, 0.007, 0, 0.083, -0.575);
  s.paint(T.dark, F.polymer).box(0.008, 0.012, 0.014, -0.012, 0.079, 0.0).box(0.008, 0.012, 0.014, 0.012, 0.079, 0.0);
  s.paint(T.shell, F.shell).prism([[-0.26, -0.052], [-0.1, -0.008], [-0.1, 0.046], [-0.18, 0.044], [-0.26, 0.016]], 0.046, 0.009, 0, 0, 0);
  s.paint(T.rubber, F.rubber).slab(0.05, 0.08, 0.02, 0.007, 0, -0.018, 0.266, 0.27);
  s.paint(T.rubber, F.rubber).slab(0.036, 0.105, 0.048, 0.009, 0, -0.062, 0.03, 0.3);
  s.paint(T.dark, F.polymer).box(0.01, 0.005, 0.07, 0, -0.05, -0.035).box(0.01, 0.04, 0.005, 0, -0.032, -0.07);
  // Shell holder on the left flank.
  s.paint(T.dark, F.polymer).box(0.012, 0.022, 0.13, -0.041, 0.022, 0.03);
  for (let i = 0; i < 4; i++) {
    s.paint(T.brass, F.brass).tube(0.0095, 0.022, 8, -0.05, 0.016, -0.015 + 0.03 * i, 0.0095, Math.PI / 2);
    s.paint(T.shell, F.shell).tube(0.0093, 0.036, 8, -0.05, 0.044, -0.015 + 0.03 * i, 0.0093, Math.PI / 2);
  }
  const readout = screen(s, mats, 0.046, 0, 0.057, 0.08, 0.5);
  const body = s.build();

  s.paint(T.rubber, F.rubber).slab(0.068, 0.054, 0.15, 0.014, 0, 0.004, -0.3);
  for (let i = 0; i < 4; i++) s.paint(T.graphite, F.polymer).box(0.071, 0.034, 0.012, 0, 0.002, -0.25 - 0.034 * i);
  s.paint(T.steel, F.metal).box(0.004, 0.012, 0.2, 0.031, 0.02, -0.18).box(0.004, 0.012, 0.2, -0.031, 0.02, -0.18);
  const pump = s.build();

  s.paint(T.steel, F.metal).slab(0.006, 0.03, 0.075, 0.002, 0.0375, 0.046, -0.02);
  const port = s.build();

  return assemble('breaker', mats, flashGeo, body, pump, port, readout, null, {
    muzzle: new THREE.Vector3(0, 0.042, -0.615),
    eject: new THREE.Vector3(0.045, 0.05, -0.02),
    rear: new THREE.Vector3(0, 0.03, 0.27),
    sight: new THREE.Vector3(0, 0.087, 0),
    hip: [0.205, -0.19, -0.58, 0.03, 0.105, -0.04],
    aimDistance: 0.32,
    right: { x: 0, y: -0.064, z: 0.032, fx: 0.42, fy: -0.5, fz: 0.76, nx: 1, ny: 0, nz: 0.1 },
    left: { x: 0, y: -0.01, z: -0.3, fx: -0.5, fy: -0.6, fz: 0.62, nx: 0.77, ny: -0.64, nz: 0 },
    kickBack: 0.075,
    kickPitch: 0.13,
    flashScale: 1.25,
  });
}

function buildLance(s: Sculpt, mats: ViewMaterials, flashGeo: THREE.BufferGeometry): GunModel {
  s.paint(T.slate, F.polymer).prism([[-0.14, -0.022], [0.14, -0.022], [0.165, 0.0], [0.165, 0.072], [-0.14, 0.072]], 0.056, 0.009, 0, 0, 0);
  s.paint(T.shell, F.shell).slab(0.036, 0.024, 0.58, 0.008, 0, 0.06, -0.45).slab(0.036, 0.024, 0.58, 0.008, 0, 0.0, -0.45);
  s.paint(T.dark, F.metal).slab(0.03, 0.016, 0.07, 0.005, 0, 0.06, -0.765).slab(0.03, 0.016, 0.07, 0.005, 0, 0.0, -0.765);
  s.paint(T.dark, F.metal).box(0.007, 0.036, 0.52, 0, 0.03, -0.44);
  s.paint(T.glow, F.glow).box(0.0372, 0.003, 0.5, 0, 0.0465, -0.45).box(0.0372, 0.003, 0.5, 0, 0.0135, -0.45);
  for (let i = 0; i < 3; i++) s.paint(T.gunmetal, F.metal).slab(0.048, 0.094, 0.018, 0.008, 0, 0.03, -0.2 - 0.18 * i);
  // Scope.
  s.paint(T.dark, F.polymer).box(0.016, 0.03, 0.022, 0, 0.086, -0.06).box(0.016, 0.03, 0.022, 0, 0.086, 0.06);
  s.paint(T.graphite, F.polymer).tube(0.02, 0.2, 12, 0, 0.118, 0.0, 0.021);
  s.tube(0.028, 0.05, 12, 0, 0.118, -0.12, 0.021).tube(0.022, 0.03, 12, 0, 0.118, 0.108, 0.024);
  s.paint(T.shell, F.shell).tube(0.0215, 0.05, 12, 0, 0.118, 0.02, 0.0222);
  s.paint(T.lens, F.lens).tube(0.025, 0.003, 12, 0, 0.118, -0.146);
  s.paint(T.glow, F.ember).tube(0.02, 0.003, 12, 0, 0.118, 0.1245);
  s.paint(T.steel, F.metal).tube(0.009, 0.018, 8, 0, 0.148, 0.0, 0.009, Math.PI / 2).tube(0.009, 0.018, 8, 0.03, 0.118, 0.0, 0.009, 0, 0, Math.PI / 2);
  s.paint(T.glow, F.glow).tube(0.0285, 0.004, 12, 0, 0.118, -0.1);
  s.paint(T.graphite, F.polymer).prism([[-0.3, -0.055], [-0.14, -0.022], [-0.14, 0.0], [-0.26, -0.024], [-0.26, 0.034], [-0.14, 0.05], [-0.14, 0.072], [-0.3, 0.064]], 0.034, 0.007, 0, 0, 0);
  s.paint(T.shell, F.shell).slab(0.042, 0.016, 0.11, 0.005, 0, 0.074, 0.215);
  s.paint(T.rubber, F.rubber).slab(0.036, 0.085, 0.02, 0.006, 0, 0.004, 0.308);
  s.paint(T.rubber, F.rubber).slab(0.034, 0.11, 0.046, 0.009, 0, -0.072, 0.04, 0.25);
  s.paint(T.dark, F.polymer).box(0.01, 0.005, 0.07, 0, -0.058, -0.03).box(0.01, 0.04, 0.005, 0, -0.04, -0.066);
  const readout = screen(s, mats, 0.036, -0.027, 0.066, 0.1, 0.35, 0.6);
  const body = s.build();

  for (let i = 0; i < 4; i++) {
    s.paint(T.gunmetal, F.metal).slab(0.052, 0.03, 0.05, 0.01, 0, 0.03, -0.29 - 0.115 * i);
    s.paint(T.glow, F.glow).box(0.0535, 0.007, 0.03, 0, 0.03, -0.29 - 0.115 * i);
  }
  const coils = s.build();

  s.paint(T.dark, F.polymer).slab(0.046, 0.07, 0.11, 0.009, 0, -0.056, -0.075);
  s.paint(T.glow, F.glow).box(0.0475, 0.026, 0.07, 0, -0.056, -0.075);
  s.paint(T.steel, F.metal).slab(0.05, 0.012, 0.12, 0.004, 0, -0.094, -0.075);
  const cell = s.build();

  const glow = mesh('lance:glow', new THREE.BoxGeometry(0.012, 0.03, 0.5), mats.glow);
  glow.position.set(0, 0.03, -0.45);
  glow.renderOrder = RENDER_ORDER.FX_ADDITIVE;

  return assemble('lance', mats, flashGeo, body, coils, cell, readout, glow, {
    muzzle: new THREE.Vector3(0, 0.03, -0.8),
    eject: new THREE.Vector3(0.04, 0.03, -0.1),
    rear: new THREE.Vector3(0, 0.03, 0.2),
    sight: new THREE.Vector3(0, 0.118, 0),
    hip: [0.205, -0.2, -0.54, 0.03, 0.105, -0.03],
    aimDistance: 0.17,
    right: { x: 0, y: -0.074, z: 0.042, fx: 0.42, fy: -0.5, fz: 0.76, nx: 1, ny: 0, nz: 0.1 },
    left: { x: 0, y: -0.006, z: -0.27, fx: -0.5, fy: -0.6, fz: 0.62, nx: 0.77, ny: -0.64, nz: 0 },
    kickBack: 0.09,
    kickPitch: 0.1,
    flashScale: 1.1,
  });
}

function buildHornet(s: Sculpt, mats: ViewMaterials, flashGeo: THREE.BufferGeometry): GunModel {
  s.paint(T.slate, F.polymer).prism([[-0.17, -0.034], [0.07, -0.034], [0.09, -0.014], [0.09, 0.104], [-0.17, 0.104]], 0.104, 0.014, 0, 0, 0);
  s.paint(T.shell, F.shell).slab(0.124, 0.03, 0.27, 0.011, 0, 0.112, -0.1);
  s.paint(T.shell, F.shell).slab(0.014, 0.05, 0.14, 0.005, 0.064, 0.05, -0.16).slab(0.014, 0.05, 0.14, 0.005, -0.064, 0.05, -0.16);
  s.paint(T.dark, F.polymer).slab(0.05, 0.012, 0.22, 0.004, 0, 0.13, -0.1);
  s.paint(T.glow, F.glow).box(0.1255, 0.004, 0.2, 0, 0.1, -0.11);
  s.paint(T.dark, F.metal).box(0.012, 0.136, 0.014, 0.058, 0.04, -0.4).box(0.012, 0.136, 0.014, -0.058, 0.04, -0.4).box(0.128, 0.012, 0.014, 0, -0.028, -0.4);
  s.paint(T.dark, F.metal).slab(0.094, 0.094, 0.06, 0.024, 0, 0.04, 0.195);
  for (let i = 0; i < 3; i++) s.paint(T.glow, F.ember).box(0.06, 0.007, 0.062, 0, 0.018 + 0.022 * i, 0.197);
  s.paint(T.rubber, F.rubber).slab(0.036, 0.085, 0.042, 0.009, 0, -0.07, -0.2, -0.16);
  s.paint(T.dark, F.polymer).slab(0.05, 0.02, 0.09, 0.006, 0, -0.036, -0.2);
  s.paint(T.rubber, F.rubber).slab(0.036, 0.105, 0.048, 0.009, 0, -0.088, 0.04, 0.25);
  s.paint(T.dark, F.polymer).box(0.01, 0.005, 0.07, 0, -0.075, -0.03).box(0.01, 0.04, 0.005, 0, -0.056, -0.066);
  s.paint(T.rubber, F.rubber).slab(0.07, 0.06, 0.05, 0.012, 0, 0.06, 0.25);
  // Ring sight.
  s.paint(T.dark, F.polymer).box(0.006, 0.022, 0.006, 0, 0.141, -0.08).ring(0.017, 0.003, 0.005, 12, 0, 0.166, -0.08);
  s.paint(T.glow, F.glow).box(0.0025, 0.0025, 0.001, 0, 0.166, -0.08);
  const readout = screen(s, mats, 0.05, 0, 0.124, 0.068, 0.5);
  const body = s.build();

  // The rack is built around its own axis and placed on the gun by the mesh position.
  for (let i = 0; i < 4; i++) {
    const x = i % 2 === 0 ? -0.029 : 0.029;
    const y = i < 2 ? 0.029 : -0.029;
    s.paint(T.steel, F.metal).ring(0.0275, 0.005, 0.37, 10, x, y, -0.105);
    s.paint(T.dark, F.metal).tube(0.0225, 0.3, 8, x, y, -0.07);
    s.paint(T.shell, F.shell).tube(0.004, 0.045, 8, x, y, -0.245, 0.02);
    s.paint(T.glow, F.glow).tube(0.0205, 0.006, 8, x, y, -0.218);
  }
  s.paint(T.dark, F.metal).tube(0.012, 0.4, 8, 0, 0, -0.1).slab(0.112, 0.112, 0.012, 0.03, 0, 0, 0.06);
  const rack = s.build();
  const model = assemble('hornet', mats, flashGeo, body, rack, null, readout, null, {
    muzzle: new THREE.Vector3(0.029, 0.069, -0.5),
    eject: new THREE.Vector3(0.07, 0.05, -0.05),
    rear: new THREE.Vector3(0, 0.04, 0.26),
    sight: new THREE.Vector3(0, 0.166, 0),
    hip: [0.22, -0.225, -0.56, 0.03, 0.11, -0.04],
    aimDistance: 0.26,
    right: { x: 0, y: -0.09, z: 0.042, fx: 0.42, fy: -0.5, fz: 0.76, nx: 1, ny: 0, nz: 0.1 },
    left: { x: 0, y: -0.072, z: -0.2, fx: -0.6, fy: -0.55, fz: 0.58, nx: -1, ny: 0, nz: 0.2 },
    kickBack: 0.085,
    kickPitch: 0.09,
    flashScale: 1.15,
  });
  model.partA.position.set(0, 0.04, -0.19);
  return model;
}

/** A gauntlet gripping a bar that runs along its local y; the forearm leaves along +z. Right hand; mirror for the left. */
function buildHand(s: Sculpt, mirrored: boolean): THREE.BufferGeometry {
  s.paint(T.rubber, F.rubber).slab(0.036, 0.094, 0.088, 0.011, 0.03, 0, 0.004);
  s.paint(T.shell, F.shell).slab(0.014, 0.076, 0.072, 0.009, 0.054, 0.004, 0.004);
  s.paint(T.glow, F.glow).box(0.0145, 0.008, 0.034, 0.0545, 0.004, 0.004);
  for (let i = 0; i < 4; i++) {
    const y = 0.035 - i * 0.0225;
    s.paint(T.rubber, F.rubber).slab(0.07, 0.02, 0.03, 0.007, 0.0, y, -0.047);
    s.slab(0.022, 0.02, 0.046, 0.007, -0.032, y, -0.022);
    s.paint(T.gunmetal, F.metal).slab(0.024, 0.021, 0.026, 0.007, 0.036, y, -0.05);
  }
  s.paint(T.rubber, F.rubber).slab(0.024, 0.024, 0.074, 0.008, -0.014, 0.056, -0.012, 0, 0.22);
  s.paint(T.gunmetal, F.metal).tube(0.041, 0.05, 10, 0.03, 0, 0.076, 0.045);
  s.paint(T.glow, F.glow).tube(0.0462, 0.007, 10, 0.03, 0, 0.1, 0.0462);
  s.paint(T.graphite, F.polymer).tube(0.042, 0.7, 10, 0.03, 0, 0.45, 0.064);
  s.paint(T.shell, F.shell).slab(0.016, 0.058, 0.17, 0.008, 0.076, 0, 0.25).slab(0.054, 0.016, 0.15, 0.008, 0.03, 0.052, 0.25);
  s.paint(T.dark, F.polymer).box(0.0165, 0.016, 0.1, 0.077, 0, 0.25);
  return s.build(mirrored);
}

function buildGrenade(s: Sculpt): THREE.BufferGeometry {
  s.paint(T.graphite, F.polymer).tube(0.026, 0.07, 10, 0, 0, 0, 0.026, Math.PI / 2);
  s.paint(T.shell, F.shell).tube(0.0275, 0.02, 10, 0, 0, 0, 0.0275, Math.PI / 2);
  s.paint(T.glow, F.glow).tube(0.028, 0.006, 10, 0, 0.022, 0, 0.028, Math.PI / 2);
  s.paint(T.steel, F.metal).tube(0.012, 0.02, 8, 0, 0.044, 0, 0.012, Math.PI / 2);
  return s.build();
}

export interface ViewModels {
  readonly guns: Readonly<Record<WeaponId, GunModel>>;
  readonly rightHand: THREE.Mesh;
  readonly leftHand: THREE.Mesh;
  /** Shown in the left hand between the pin and the release. */
  readonly grenade: THREE.Mesh;
  dispose(): void;
}

export function buildViewModels(mats: ViewMaterials): ViewModels {
  const s = new Sculpt();
  const flashGeo = flashGeometry();
  const guns: Record<WeaponId, GunModel> = {
    vector: buildVector(s, mats, flashGeo),
    breaker: buildBreaker(s, mats, flashGeo),
    lance: buildLance(s, mats, flashGeo),
    hornet: buildHornet(s, mats, flashGeo),
  };
  const rightHand = mesh('handRight', buildHand(s, false), mats.body);
  const leftHand = mesh('handLeft', buildHand(s, true), mats.body);
  const grenade = mesh('grenade', buildGrenade(s), mats.body);
  grenade.visible = false;
  leftHand.add(grenade);
  const all: THREE.Mesh[] = [rightHand, leftHand, grenade];
  for (const gun of Object.values(guns)) gun.group.traverse((o) => (o as THREE.Mesh).isMesh && all.push(o as THREE.Mesh));
  return {
    guns,
    rightHand,
    leftHand,
    grenade,
    dispose(): void {
      const seen = new Set<THREE.BufferGeometry>();
      for (const m of all) {
        if (seen.has(m.geometry)) continue;
        seen.add(m.geometry);
        m.geometry.dispose();
      }
    },
  };
}
