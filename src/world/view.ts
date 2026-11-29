/**
 * The drawn rig: static batches from the mesher plus the few things that change at runtime — gate
 * fields and their frame lights, hazard indicators, jump-pad flashes. update() only copies numbers from
 * the world logic into uniforms and toggles visibility: no allocation, no recompiles.
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { BAND_EAST, BAND_WEST, GATE_BEACON_HEIGHT, GATE_HEAD_TOP, GATE_HEIGHT, GATE_PILLAR } from './defs';
import type { LevelData } from './defs';
import type { GateState, HazardState, PadState, WorldLogic } from './logic';
import { createWorldMaterials } from './materials';
import type { WorldMaterials } from './materials';
import { GlowBuffer, WORLD_TRANSPARENT_ORDER, buildWorldMeshes } from './mesher';
import { createWorldTextures } from './textures';
import type { WorldTextures } from './textures';

interface GateView {
  state: GateState;
  field: THREE.Mesh;
  fieldMaterial: THREE.ShaderMaterial;
  frameMaterial: THREE.ShaderMaterial;
}

interface HazardView {
  state: HazardState;
  material: THREE.ShaderMaterial;
  color: THREE.Color;
}

interface PadView {
  state: PadState;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

export interface WorldView {
  readonly root: THREE.Group;
  /** Copy the logic's animation state into the materials. */
  update(): void;
  dispose(): void;
}

const FRAME_INTENSITY = 3.4;
const PILLAR = GATE_PILLAR;

export function createWorldView(level: LevelData, logic: WorldLogic): WorldView {
  const textures: WorldTextures = createWorldTextures(PALETTE.hazardStripe);
  const materials: WorldMaterials = createWorldMaterials(textures);
  const { root, geometries } = buildWorldMeshes(level, materials);
  const locked = new THREE.Color(PALETTE.enemy);
  const unlocked = new THREE.Color(PALETTE.player);
  const hazardYellow = new THREE.Color(PALETTE.hazard);
  const lightning = new THREE.Color(PALETTE.lightning);
  const padCyan = new THREE.Color(PALETTE.player);

  const addGlow = (buffer: GlowBuffer, material: THREE.ShaderMaterial, name: string): THREE.Mesh => {
    const geometry = buffer.build();
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    root.add(mesh);
    return mesh;
  };

  // --- gates: a double energy membrane on both faces of the blocking slab, and the frame lights ---
  const gates: GateView[] = logic.gateStates.map((state) => {
    const a = state.info.aabb;
    const mats = materials.gate();
    const position: number[] = [];
    const index: number[] = [];
    [a.minX, a.maxX].forEach((x, i) => {
      position.push(x, a.minY + 0.02, a.minZ, x, a.minY + 0.02, a.maxZ, x, a.maxY, a.maxZ, x, a.maxY, a.minZ);
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setIndex(index);
    geometry.computeBoundingSphere();
    geometries.push(geometry);
    const field = new THREE.Mesh(geometry, mats.field);
    field.name = `world-gate-${state.info.id}`;
    field.renderOrder = WORLD_TRANSPARENT_ORDER;
    (mats.field.uniforms.uRect as THREE.IUniform<THREE.Vector4>).value.set(a.minZ, a.minY, a.maxZ - a.minZ, a.maxY - a.minY);
    root.add(field);

    // Frame lights: strips up both pillars on both faces, a strip under each header edge, a line on
    // each sill and two beacons on the header. White in the buffer; the material tint is the state.
    const glow = new GlowBuffer();
    const white = 0xffffff;
    const band = state.desc.x < 0 ? BAND_WEST : BAND_EAST;
    const fx0 = band.x0 - 0.35;
    const fx1 = band.x1 + 0.35;
    for (const z of [a.minZ - PILLAR * 0.5, a.maxZ + PILLAR * 0.5]) {
      glow.box(fx0 - 0.03, 0.7, z - 0.11, fx0, GATE_HEIGHT - 0.5, z + 0.11, white, 1, 'steady', 0);
      glow.box(fx1, 0.7, z - 0.11, fx1 + 0.03, GATE_HEIGHT - 0.5, z + 0.11, white, 1, 'steady', 0);
    }
    for (const z of [a.minZ - 0.03, a.maxZ]) {
      // Inner faces of the doorway.
      glow.box(band.x0 + 0.3, 0.4, z, band.x1 - 0.3, 0.52, z + 0.03, white, 0.8, 'steady', 0);
      glow.box(band.x0 + 0.3, GATE_HEIGHT - 0.6, z, band.x1 - 0.3, GATE_HEIGHT - 0.48, z + 0.03, white, 0.8, 'steady', 0);
    }
    glow.box(fx0 + 0.1, GATE_HEIGHT - 0.035, a.minZ, fx0 + 0.26, GATE_HEIGHT, a.maxZ, white, 1, 'steady', 0);
    glow.box(fx1 - 0.26, GATE_HEIGHT - 0.035, a.minZ, fx1 - 0.1, GATE_HEIGHT, a.maxZ, white, 1, 'steady', 0);
    glow.box(a.minX - 0.14, 0, a.minZ, a.minX - 0.04, 0.03, a.maxZ, white, 0.9, 'steady', 0);
    glow.box(a.maxX + 0.04, 0, a.minZ, a.maxX + 0.14, 0.03, a.maxZ, white, 0.9, 'steady', 0);
    const headTop = GATE_HEAD_TOP[state.desc.kind];
    for (const z of [a.minZ - PILLAR * 0.5, a.maxZ + PILLAR * 0.5]) {
      glow.box(state.desc.x - 0.22, headTop, z - 0.22, state.desc.x + 0.22, headTop + GATE_BEACON_HEIGHT, z + 0.22, white, 1.8, 'blink', 0);
    }
    addGlow(glow, mats.frame, `world-gate-frame-${state.info.id}`);
    return { state, field, fieldMaterial: mats.field, frameMaterial: mats.frame };
  });

  // --- hazard indicators: studs around steam vents, emitter heads of arc gaps ---
  const hazards: HazardView[] = [];
  for (const state of logic.hazardStates) {
    const desc = state.desc;
    if (desc.kind === 'slag') continue;
    const a = desc.aabb;
    const glow = new GlowBuffer();
    if (desc.kind === 'steam') {
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const x = desc.fx.x + sx * 1.12;
          const z = desc.fx.z + sz * 1.12;
          glow.box(x - 0.09, a.minY + 0.05, z - 0.09, x + 0.09, a.minY + 0.13, z + 0.09, 0xffffff, 1, 'steady', 0);
        }
      }
    } else {
      const alongX = a.maxX - a.minX > a.maxZ - a.minZ;
      for (const s of [-1, 1]) {
        const x = alongX ? desc.fx.x + s * ((a.maxX - a.minX) / 2 + 0.45) : desc.fx.x;
        const z = alongX ? desc.fx.z : desc.fx.z + s * ((a.maxZ - a.minZ) / 2 + 0.45);
        const y = a.minY + 0.05;
        glow.box(x - 0.27, y + 2.9, z - 0.27, x + 0.27, y + 3.02, z + 0.27, 0xffffff, 1, 'steady', 0);
        glow.box(x - 0.47, y + 1.95, z - 0.47, x + 0.47, y + 2.05, z + 0.47, 0xffffff, 0.6, 'steady', 0);
      }
    }
    const material = materials.indicator();
    addGlow(glow, material, `world-hazard-${desc.kind}`);
    hazards.push({ state, material, color: desc.kind === 'steam' ? hazardYellow : lightning });
  }

  // --- jump-pad launch flash ---
  const pads: PadView[] = logic.padStates.map((state, i) => {
    const p = state.info.position;
    const glow = new GlowBuffer();
    glow.box(p.x - 0.55, p.y + 0.04, p.z - 0.55, p.x + 0.55, p.y + 0.09, p.z + 0.55, 0xffffff, 1, 'steady', 0);
    const material = materials.indicator();
    const mesh = addGlow(glow, material, `world-pad-flash-${i}`);
    mesh.visible = false;
    return { state, mesh, material };
  });

  const tint = (material: THREE.ShaderMaterial): THREE.Color => (material.uniforms.uTint as THREE.IUniform<THREE.Color>).value;

  const view: WorldView = {
    root,
    update(): void {
      const time = logic.animTime;
      materials.setTime(time);
      for (let i = 0; i < gates.length; i++) {
        const gate = gates[i] as GateView;
        const amount = gate.state.amount;
        const u = gate.fieldMaterial.uniforms;
        (u.uOpen as THREE.IUniform<number>).value = amount;
        (u.uPulse as THREE.IUniform<number>).value = gate.state.pulse;
        (u.uHit as THREE.IUniform<THREE.Vector2>).value.set(gate.state.hitZ, gate.state.hitY);
        gate.field.visible = amount < 1;
        // Frame lights: enemy red while locked, player cyan once the way is open.
        tint(gate.frameMaterial).copy(locked).lerp(unlocked, amount).multiplyScalar(FRAME_INTENSITY * (1 + gate.state.pulse * 1.5));
        (gate.frameMaterial.uniforms.uBlink as THREE.IUniform<number>).value = 1 - amount;
      }
      for (let i = 0; i < hazards.length; i++) {
        const hazard = hazards[i] as HazardView;
        // Idle: a dim marker. Warning: a fast strobe. Active: full glow.
        const strobe = hazard.state.warning ? (Math.sin(time * 28) > 0 ? 2.6 : 0.3) : 0;
        tint(hazard.material)
          .copy(hazard.color)
          .multiplyScalar(0.35 + hazard.state.level * 4.2 + strobe);
      }
      for (let i = 0; i < pads.length; i++) {
        const pad = pads[i] as PadView;
        const flash = pad.state.flash;
        pad.mesh.visible = flash > 0.01;
        if (pad.mesh.visible) tint(pad.material).copy(padCyan).multiplyScalar(flash * flash * 7);
      }
    },
    dispose(): void {
      root.removeFromParent();
      root.traverse((object) => {
        const batch = object as THREE.InstancedMesh;
        if (batch.isInstancedMesh) batch.dispose();
      });
      for (const geometry of geometries) geometry.dispose();
      geometries.length = 0;
      materials.dispose();
      textures.dispose();
      root.clear();
    },
  };
  view.update();
  return view;
}
