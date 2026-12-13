/**
 * The bulwark's body: geometry and materials, built once and shared by every bulwark (each actor
 * clones the materials it animates). Model space: forward = -Z, origin = the floor between its feet.
 *
 * 8 draw calls: hull, mortar tubes, two thighs, two shins, reactor vents, shield.
 */
import * as THREE from 'three';
import { RENDER_ORDER } from '../../core/constants';
import { clamp, lerp } from '../../core/math';
import { PALETTE } from '../../core/palette';
import { MeshBuilder, at, makeChassisMaterial, makeGlowMaterial } from '../shared/build';

// --- shape -------------------------------------------------------------------------------------
/** Hips: height over the floor when it stands, and half the distance between them. */
export const BULWARK_HIP_Y = 1.55;
export const BULWARK_HIP_X = 0.55;
export const BULWARK_THIGH = 0.95;
export const BULWARK_SHIN = 0.95;
/** The ankle sits this far above the sole. */
export const BULWARK_ANKLE = 0.2;
/** Feet stand this far either side of the centre line. */
export const BULWARK_STANCE = 0.64;
/** Pitch of the shin when it stands: the foot is modelled level for that pose. */
const FOOT_PITCH = 0.78;
/** The mortar tubes' pivot in hull space (origin = between the hips), and their mouths from that pivot. */
export const BULWARK_TUBE_Y = 1.22;
export const BULWARK_TUBE_Z = 0.3;
export const BULWARK_TUBE_X = 0.78;
export const BULWARK_TUBE_LENGTH = 0.72;
/** Elevation of the tubes above the horizontal at rest, radians (they fire forward and up). */
export const BULWARK_TUBE_REST = 0.95;
/** Reactor vents on the back, in hull space: the weak points. */
export const BULWARK_VENT_X = 0.42;
export const BULWARK_VENT_Y = 0.92;
export const BULWARK_VENT_Z = 0.93;
/** The shield: a cap of a sphere of this radius around this height, in front of the frame. */
export const BULWARK_SHIELD_RADIUS = 2.15;
export const BULWARK_SHIELD_Y = 1.75;

// --- look --------------------------------------------------------------------------------------
export const BULWARK_CHASSIS_GLOW = 2.2;
export const BULWARK_VENT_GLOW = 3.4;
export const BULWARK_SHIELD_GLOW = 0.5;
/** Share of a shield panel's width left open as a seam on each side. */
const SHIELD_SEAM = 0.07;

const STEEL = 0x5b626b;
const PLATE = 0x474e57;
const HEAVY = 0x30353c;
const SHADOW = 0x121418;

export interface BulwarkAssets {
  hull: THREE.BufferGeometry;
  tubes: THREE.BufferGeometry;
  thigh: THREE.BufferGeometry;
  shin: THREE.BufferGeometry;
  vents: THREE.BufferGeometry;
  shield: THREE.BufferGeometry;
  chassis: THREE.MeshStandardMaterial;
  ventGlow: THREE.MeshBasicMaterial;
  shieldGlow: THREE.MeshBasicMaterial;
}

/** Hull space: origin between the hips. Pelvis, waist, a broad chest with a visor slit, pauldrons, the reactor pack. */
function buildHull(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  // Pelvis and the hip trunnions.
  b.hexa(
    [-0.5, -0.3, -0.4, 0.5, -0.3, -0.4, 0.5, -0.3, 0.42, -0.5, -0.3, 0.42, -0.72, 0.18, -0.46, 0.72, 0.18, -0.46, 0.72, 0.18, 0.5, -0.72, 0.18, 0.5],
    HEAVY,
  );
  b.add(new THREE.CylinderGeometry(0.27, 0.27, 1.5, 10), at(0, 0, 0, 0, 0, Math.PI / 2), STEEL, { smooth: true });
  b.hexa(
    [-0.22, -0.52, -0.5, 0.22, -0.52, -0.5, 0.26, -0.3, -0.38, -0.26, -0.3, -0.38, -0.3, 0.1, -0.56, 0.3, 0.1, -0.56, 0.3, 0.14, -0.44, -0.3, 0.14, -0.44],
    PLATE,
  );
  // Waist.
  b.add(new THREE.CylinderGeometry(0.46, 0.52, 0.3, 8), at(0, 0.3, 0.02), SHADOW);
  // Chest: wider at the shoulders, with a sloped glacis.
  b.hexa(
    [-0.8, 0.42, -0.62, 0.8, 0.42, -0.62, 0.86, 0.42, 0.7, -0.86, 0.42, 0.7, -1.02, 1.28, -0.5, 1.02, 1.28, -0.5, 1.02, 1.28, 0.72, -1.02, 1.28, 0.72],
    PALETTE.gunmetal,
  );
  b.hexa(
    [-0.62, 0.48, -0.84, 0.62, 0.48, -0.84, 0.78, 0.48, -0.6, -0.78, 0.48, -0.6, -0.74, 1.02, -0.74, 0.74, 1.02, -0.74, 0.96, 1.2, -0.5, -0.96, 1.2, -0.5],
    PALETTE.gunmetalLight,
  );
  // Centre keel plate with the unit's hazard chevron, lit.
  b.hexa(
    [-0.16, 0.5, -0.9, 0.16, 0.5, -0.9, 0.2, 0.5, -0.82, -0.2, 0.5, -0.82, -0.2, 0.98, -0.8, 0.2, 0.98, -0.8, 0.24, 1.0, -0.72, -0.24, 1.0, -0.72],
    PLATE,
  );
  b.box(0.05, 0.36, 0.02, at(0, 0.74, -0.875), 0xffffff, { glow: true });
  // Head: a low armoured cowl sunk between the shoulders, one visor slit.
  b.hexa(
    [-0.36, 1.2, -0.66, 0.36, 1.2, -0.66, 0.4, 1.28, -0.1, -0.4, 1.28, -0.1, -0.28, 1.46, -0.58, 0.28, 1.46, -0.58, 0.32, 1.5, -0.12, -0.32, 1.5, -0.12],
    HEAVY,
  );
  b.box(0.52, 0.11, 0.04, at(0, 1.33, -0.655, 0.14, 0, 0), SHADOW);
  b.box(0.44, 0.05, 0.03, at(0, 1.33, -0.672, 0.14, 0, 0), 0xffffff, { glow: true });
  // Collar plates behind the head.
  b.hexa(
    [-0.7, 1.28, -0.1, 0.7, 1.28, -0.1, 0.8, 1.28, 0.6, -0.8, 1.28, 0.6, -0.5, 1.42, 0, 0.5, 1.42, 0, 0.6, 1.4, 0.56, -0.6, 1.4, 0.56],
    PLATE,
  );
  for (const s of [-1, 1]) {
    // Pauldrons: slabs over the shoulders, sloping out and down.
    b.hexa(
      [
        s * 0.92, 0.84, -0.6, s * 1.34, 0.72, -0.52, s * 1.34, 0.72, 0.56, s * 0.92, 0.84, 0.64,
        s * 0.9, 1.4, -0.5, s * 1.26, 1.22, -0.44, s * 1.26, 1.22, 0.5, s * 0.9, 1.4, 0.56,
      ],
      PLATE,
    );
    b.box(0.03, 0.05, 0.7, at(s * 1.335, 0.98, 0.02, 0, 0, s * -0.22), 0xffffff, { glow: true });
    // Shield projector arms: stubs that carry the emitter plates forward of the chest.
    b.hexa(
      [
        s * 0.94, 0.36, -0.98, s * 1.2, 0.36, -0.98, s * 1.2, 0.36, -0.3, s * 0.94, 0.36, -0.3,
        s * 0.98, 0.74, -0.94, s * 1.24, 0.74, -0.94, s * 1.24, 0.78, -0.3, s * 0.98, 0.78, -0.3,
      ],
      HEAVY,
    );
    b.hexa(
      [
        s * 0.9, 0.3, -1.06, s * 1.28, 0.3, -1.06, s * 1.28, 0.3, -0.98, s * 0.9, 0.3, -0.98,
        s * 0.9, 0.84, -1.06, s * 1.28, 0.84, -1.06, s * 1.28, 0.84, -0.98, s * 0.9, 0.84, -0.98,
      ],
      STEEL,
    );
    b.box(0.26, 0.4, 0.02, at(s * 1.09, 0.57, -1.068), 0xffffff, { glow: true });
    // Tube cradles on the shoulders.
    b.box(0.5, 0.18, 0.5, at(s * BULWARK_TUBE_X, BULWARK_TUBE_Y - 0.02, BULWARK_TUBE_Z + 0.04), HEAVY);
    // Vent housings on the reactor pack: dark recesses that the vent grilles glow in.
    b.box(0.42, 0.66, 0.1, at(s * BULWARK_VENT_X, BULWARK_VENT_Y, BULWARK_VENT_Z - 0.06), SHADOW);
    b.hexa(
      [
        s * (BULWARK_VENT_X - 0.25), BULWARK_VENT_Y + 0.33, 0.78, s * (BULWARK_VENT_X + 0.25), BULWARK_VENT_Y + 0.33, 0.78,
        s * (BULWARK_VENT_X + 0.25), BULWARK_VENT_Y + 0.33, 1.04, s * (BULWARK_VENT_X - 0.25), BULWARK_VENT_Y + 0.33, 1.04,
        s * (BULWARK_VENT_X - 0.25), BULWARK_VENT_Y + 0.4, 0.78, s * (BULWARK_VENT_X + 0.25), BULWARK_VENT_Y + 0.4, 0.78,
        s * (BULWARK_VENT_X + 0.25), BULWARK_VENT_Y + 0.37, 1.08, s * (BULWARK_VENT_X - 0.25), BULWARK_VENT_Y + 0.37, 1.08,
      ],
      STEEL,
    );
  }
  // Reactor pack on the back, between and around the vents.
  b.hexa(
    [-0.78, 0.5, 0.66, 0.78, 0.5, 0.66, 0.7, 0.56, 0.92, -0.7, 0.56, 0.92, -0.8, 1.3, 0.66, 0.8, 1.3, 0.66, 0.72, 1.24, 0.9, -0.72, 1.24, 0.9],
    HEAVY,
  );
  b.box(0.14, 0.7, 0.14, at(0, 0.92, 0.93), STEEL);
  return b.build();
}

/** Both pairs of mortar tubes around their pivot, pointing along -Z (the mesh is pitched up to its elevation). */
function buildTubes(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const half = Math.PI / 2;
  for (const s of [-1, 1]) {
    for (const dx of [-0.13, 0.13]) {
      const x = s * BULWARK_TUBE_X + dx;
      b.add(new THREE.CylinderGeometry(0.115, 0.125, BULWARK_TUBE_LENGTH, 8), at(x, 0.02, -BULWARK_TUBE_LENGTH / 2 + 0.1, half, 0, 0), PALETTE.gunmetalLight, { smooth: true });
      b.add(new THREE.CylinderGeometry(0.135, 0.135, 0.08, 8), at(x, 0.02, -BULWARK_TUBE_LENGTH + 0.14, half, 0, 0), STEEL);
      b.add(new THREE.CylinderGeometry(0.085, 0.085, 0.02, 8), at(x, 0.02, -BULWARK_TUBE_LENGTH + 0.098, half, 0, 0), 0xffffff, { glow: true });
    }
    // Breech block and recoil sleeve.
    b.box(0.56, 0.3, 0.3, at(s * BULWARK_TUBE_X, 0.02, 0.2), HEAVY);
    b.box(0.6, 0.06, 0.12, at(s * BULWARK_TUBE_X, 0.19, -0.2), PLATE);
    b.box(0.3, 0.035, 0.02, at(s * BULWARK_TUBE_X, 0.02, 0.352), 0xffffff, { glow: true });
  }
  return b.build();
}

/** A thigh hanging from the hip along -Y (front = +Z): a slab of armour over a thick strut, the knee at its end. */
function buildThigh(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  b.hexa(
    [-0.19, -BULWARK_THIGH, -0.17, 0.19, -BULWARK_THIGH, -0.17, 0.19, -BULWARK_THIGH, 0.17, -0.19, -BULWARK_THIGH, 0.17, -0.24, 0.05, -0.22, 0.24, 0.05, -0.22, 0.24, 0.05, 0.24, -0.24, 0.05, 0.24],
    PALETTE.gunmetal,
  );
  // Armour on the outside of the knee-ward face.
  b.hexa(
    [-0.25, -BULWARK_THIGH + 0.1, 0.16, 0.25, -BULWARK_THIGH + 0.1, 0.16, 0.25, -BULWARK_THIGH + 0.16, 0.3, -0.25, -BULWARK_THIGH + 0.16, 0.3, -0.28, -0.08, 0.22, 0.28, -0.08, 0.22, 0.28, -0.02, 0.34, -0.28, -0.02, 0.34],
    PLATE,
  );
  b.box(0.08, 0.5, 0.02, at(0, -0.46, 0.335, -0.15, 0, 0), 0xffffff, { glow: true });
  b.add(new THREE.CylinderGeometry(0.22, 0.22, 0.52, 10), at(0, -BULWARK_THIGH, 0, 0, 0, Math.PI / 2), STEEL, { smooth: true });
  return b.build();
}

/** A shin hanging from the knee along -Y (front = +Z, the machine's forward): the strut, its guard, and the foot. */
function buildShin(): THREE.BufferGeometry {
  const b = new MeshBuilder();
  b.hexa(
    [-0.13, -BULWARK_SHIN, -0.12, 0.13, -BULWARK_SHIN, -0.12, 0.13, -BULWARK_SHIN, 0.12, -0.13, -BULWARK_SHIN, 0.12, -0.17, 0, -0.16, 0.17, 0, -0.16, 0.17, 0, 0.16, -0.17, 0, 0.16],
    PALETTE.gunmetalLight,
  );
  // Shin guard on the front face.
  b.hexa(
    [-0.2, -BULWARK_SHIN + 0.06, 0.1, 0.2, -BULWARK_SHIN + 0.06, 0.1, 0.2, -BULWARK_SHIN + 0.1, 0.24, -0.2, -BULWARK_SHIN + 0.1, 0.24, -0.23, -0.16, 0.14, 0.23, -0.16, 0.14, 0.23, -0.1, 0.27, -0.23, -0.1, 0.27],
    PLATE,
  );
  b.add(new THREE.CylinderGeometry(0.15, 0.15, 0.4, 8), at(0, -BULWARK_SHIN, 0, 0, 0, Math.PI / 2), STEEL, { smooth: true });
  // The foot, level when the machine stands: a broad sole with two toes and a heel spur.
  const foot = new THREE.Matrix4().makeRotationX(FOOT_PITCH).setPosition(0, -BULWARK_SHIN, 0);
  b.hexa(
    [-0.3, -BULWARK_ANKLE, -0.42, 0.3, -BULWARK_ANKLE, -0.42, 0.34, -BULWARK_ANKLE, 0.5, -0.34, -BULWARK_ANKLE, 0.5, -0.22, -0.02, -0.32, 0.22, -0.02, -0.32, 0.24, 0.02, 0.36, -0.24, 0.02, 0.36],
    HEAVY,
    undefined,
    foot,
  );
  for (const s of [-1, 1]) {
    b.hexa(
      [
        s * 0.06, -BULWARK_ANKLE, 0.46, s * 0.33, -BULWARK_ANKLE, 0.46, s * 0.27, -BULWARK_ANKLE, 0.86, s * 0.1, -BULWARK_ANKLE, 0.86,
        s * 0.08, -0.06, 0.46, s * 0.3, -0.06, 0.46, s * 0.25, -0.13, 0.8, s * 0.12, -0.13, 0.8,
      ],
      STEEL,
      undefined,
      foot,
    );
  }
  b.hexa(
    [-0.12, -BULWARK_ANKLE, -0.62, 0.12, -BULWARK_ANKLE, -0.62, 0.16, -BULWARK_ANKLE, -0.4, -0.16, -BULWARK_ANKLE, -0.4, -0.08, -0.13, -0.56, 0.08, -0.13, -0.56, 0.12, -0.06, -0.38, -0.12, -0.06, -0.38],
    STEEL,
    undefined,
    foot,
  );
  return b.build();
}

/** Both vent grilles in hull space: slats that glow, brightest in the middle. */
function buildVents(): THREE.BufferGeometry {
  const positions: number[] = [];
  const shades: number[] = [];
  for (const s of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const slat = new THREE.BoxGeometry(0.34, 0.075, 0.05).toNonIndexed();
      slat.rotateX(-0.5);
      slat.translate(s * BULWARK_VENT_X, BULWARK_VENT_Y - 0.24 + i * 0.12, BULWARK_VENT_Z);
      const pos = slat.getAttribute('position');
      const shade = lerp(1.5, 0.7, Math.abs(i - 2) / 2);
      for (let v = 0; v < pos.count; v++) {
        positions.push(pos.getX(v), pos.getY(v), pos.getZ(v));
        shades.push(shade, shade, shade);
      }
      slat.dispose();
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}

/**
 * The shield: the part of a sphere that lies within `arc` radians either side of straight ahead, as
 * panels with their own brightness (a faceted energy wall, not a soap bubble) and a bright rim.
 */
function buildShield(arc: number): THREE.BufferGeometry {
  const cols = 14;
  const rows = 9;
  const top = 0.42;
  const bottom = 2.42;
  const positions: number[] = [];
  const shades: number[] = [];
  const point = (u: number, v: number): [number, number, number] => {
    const azimuth = lerp(-arc, arc, u);
    const polar = lerp(top, bottom, v);
    const ring = Math.sin(polar) * BULWARK_SHIELD_RADIUS;
    return [Math.sin(azimuth) * ring, Math.cos(polar) * BULWARK_SHIELD_RADIUS * 0.9, -Math.cos(azimuth) * ring];
  };
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const u0 = c / cols;
      const u1 = (c + 1) / cols;
      const v0 = r / rows;
      const v1 = (r + 1) / rows;
      // Panels with a seam between them: a faint base (the frame must stay readable through it), every
      // other one a little brighter, brightest toward the rim of the cap.
      const edge = Math.max(Math.abs((u0 + u1) - 1), Math.abs((v0 + v1) - 1));
      const shade = 0.05 + ((c + r) & 1) * 0.04 + Math.pow(clamp(edge, 0, 1), 4) * 0.9;
      const ua = lerp(u0, u1, SHIELD_SEAM);
      const ub = lerp(u1, u0, SHIELD_SEAM);
      const va = lerp(v0, v1, SHIELD_SEAM);
      const vb = lerp(v1, v0, SHIELD_SEAM);
      const quad = [point(ua, va), point(ub, va), point(ub, vb), point(ua, vb)];
      for (const i of [0, 1, 2, 0, 2, 3]) {
        const p = quad[i] as [number, number, number];
        positions.push(p[0], p[1], p[2]);
        shades.push(shade, shade, shade);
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

let assets: BulwarkAssets | null = null;

export function bulwarkAssets(accent: number, arc: number): BulwarkAssets {
  if (!assets) {
    const ventGlow = makeGlowMaterial(accent, BULWARK_VENT_GLOW, true);
    const shieldGlow = makeGlowMaterial(accent, BULWARK_SHIELD_GLOW, true);
    shieldGlow.name = 'enemies:bulwarkShield';
    shieldGlow.transparent = true;
    shieldGlow.blending = THREE.AdditiveBlending;
    shieldGlow.depthWrite = false;
    shieldGlow.side = THREE.DoubleSide;
    assets = {
      hull: buildHull(),
      tubes: buildTubes(),
      thigh: buildThigh(),
      shin: buildShin(),
      vents: buildVents(),
      shield: buildShield(arc),
      chassis: makeChassisMaterial(accent, BULWARK_CHASSIS_GLOW),
      ventGlow,
      shieldGlow,
    };
  }
  return assets;
}

export interface BulwarkParts {
  /** Hull, tubes and vents: rides on the hips, sways and leans as one. */
  frame: THREE.Group;
  tubes: THREE.Mesh;
  vents: THREE.Mesh;
  shield: THREE.Mesh;
  /** [left, right] */
  thighs: THREE.Mesh[];
  shins: THREE.Mesh[];
  chassis: THREE.MeshStandardMaterial;
  ventGlow: THREE.MeshBasicMaterial;
  shieldGlow: THREE.MeshBasicMaterial;
}

/** One bulwark's meshes under `root`, with its own clones of the materials it animates. */
export function buildBulwark(root: THREE.Group, accent: number, arc: number): BulwarkParts {
  const shared = bulwarkAssets(accent, arc);
  const chassis = shared.chassis.clone();
  const ventGlow = shared.ventGlow.clone();
  const shieldGlow = shared.shieldGlow.clone();
  const frame = new THREE.Group();
  frame.rotation.order = 'YXZ';
  frame.position.y = BULWARK_HIP_Y;
  const hull = new THREE.Mesh(shared.hull, chassis);
  hull.castShadow = true;
  const tubes = new THREE.Mesh(shared.tubes, chassis);
  tubes.castShadow = true;
  tubes.position.set(0, BULWARK_TUBE_Y, BULWARK_TUBE_Z);
  tubes.rotation.x = BULWARK_TUBE_REST;
  const vents = new THREE.Mesh(shared.vents, ventGlow);
  frame.add(hull, tubes, vents);
  const shield = new THREE.Mesh(shared.shield, shieldGlow);
  shield.position.y = BULWARK_SHIELD_Y;
  shield.renderOrder = RENDER_ORDER.ENEMY_SHIELD;
  const thighs: THREE.Mesh[] = [];
  const shins: THREE.Mesh[] = [];
  for (let i = 0; i < 2; i++) {
    const thigh = new THREE.Mesh(shared.thigh, chassis);
    thigh.castShadow = true;
    const shin = new THREE.Mesh(shared.shin, chassis);
    shin.castShadow = true;
    thighs.push(thigh);
    shins.push(shin);
    root.add(thigh, shin);
  }
  root.add(frame, shield);
  return { frame, tubes, vents, shield, thighs, shins, chassis, ventGlow, shieldGlow };
}
