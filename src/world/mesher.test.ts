/**
 * Mesh generation checks (no WebGL needed): every face looks outward, the batches stay inside the
 * world budgets of the brief, shadows are cast by the big structures only.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { MatKey } from './defs';
import { buildLevel } from './layout';
import type { WorldMaterials } from './materials';
import { buildWorldMeshes } from './mesher';

function fakeMaterials(): WorldMaterials {
  const surfaces = new Map<string, THREE.MeshStandardMaterial>();
  const plain = (name: string): THREE.MeshStandardMaterial => {
    const m = new THREE.MeshStandardMaterial();
    m.name = name;
    return m;
  };
  const shader = (): THREE.ShaderMaterial => new THREE.ShaderMaterial();
  return {
    surface(key: MatKey, overlay: boolean): THREE.MeshStandardMaterial {
      const id = `${key}${overlay ? '+overlay' : ''}`;
      let m = surfaces.get(id);
      if (!m) surfaces.set(id, (m = plain(id)));
      return m;
    },
    container: plain('container'),
    crate: plain('crate'),
    member: plain('member'),
    paint: plain('paint'),
    glow: shader(),
    slag: shader(),
    gate: () => ({ field: shader(), frame: shader() }),
    indicator: shader,
    setTime(): void {},
    dispose(): void {},
  };
}

function triangles(mesh: THREE.Mesh): number {
  const index = mesh.geometry.getIndex();
  const count = index ? index.count : mesh.geometry.getAttribute('position').count;
  const instances = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
  return (count / 3) * instances;
}

describe('world meshes', () => {
  const level = buildLevel();
  const { root } = buildWorldMeshes(level, fakeMaterials());
  const meshes = root.children as THREE.Mesh[];

  it('stays inside the draw-call and triangle budgets of the static world', () => {
    // Gates, hazard indicators and pad flashes add at most 30 more draw calls at runtime.
    expect(meshes.length).toBeGreaterThan(20);
    expect(meshes.length).toBeLessThanOrEqual(115);
    const total = meshes.reduce((sum, m) => sum + triangles(m), 0);
    expect(total).toBeGreaterThan(20000);
    expect(total).toBeLessThanOrEqual(340000);
    expect(root.name).toBe('world');
  });

  it('writes finite vertices and consistent attributes into every batch', () => {
    for (const mesh of meshes) {
      const position = mesh.geometry.getAttribute('position');
      expect(position.count).toBeGreaterThan(0);
      for (let i = 0; i < position.array.length; i++) expect(Number.isFinite(position.array[i])).toBe(true);
      for (const name of ['normal', 'uv', 'color']) {
        const attribute = mesh.geometry.getAttribute(name);
        if (attribute) expect(attribute.count).toBe(position.count);
      }
      const index = mesh.geometry.getIndex();
      if (index) for (let i = 0; i < index.count; i++) expect(index.getX(i)).toBeLessThan(position.count);
    }
  });

  it('winds every lit triangle the way its normal points', () => {
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const face = new THREE.Vector3();
    for (const mesh of meshes) {
      if ((mesh as THREE.InstancedMesh).isInstancedMesh) continue;
      const position = mesh.geometry.getAttribute('position');
      const normal = mesh.geometry.getAttribute('normal');
      const index = mesh.geometry.getIndex();
      if (!normal || !index) continue;
      for (let i = 0; i < index.count; i += 3) {
        a.fromBufferAttribute(position, index.getX(i));
        b.fromBufferAttribute(position, index.getX(i + 1));
        c.fromBufferAttribute(position, index.getX(i + 2));
        face.subVectors(b, a).cross(c.sub(a));
        if (face.lengthSq() < 1e-10) continue;
        n.fromBufferAttribute(normal, index.getX(i));
        expect(face.normalize().dot(n), `${mesh.name} triangle ${i / 3}`).toBeGreaterThan(0.2);
      }
    }
  });

  it('closes boxes, wedges and cylinders: faces look away from their solid', () => {
    // Spot-check on isolated shapes: build each one alone and compare every face with the centroid.
    const check = (data: Partial<ReturnType<typeof buildLevel>>, centre: THREE.Vector3): void => {
      const empty = buildLevel();
      const only = {
        ...empty,
        boxes: [],
        wedges: [],
        cylinders: [],
        rings: [],
        signs: [],
        lights: [],
        slag: [],
        instances: { container: [], crate: [], post: [], mast: [], pipe: [] },
        ...data,
      };
      const built = buildWorldMeshes(only, fakeMaterials());
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      const face = new THREE.Vector3();
      let count = 0;
      for (const mesh of built.root.children as THREE.Mesh[]) {
        const position = mesh.geometry.getAttribute('position');
        const index = mesh.geometry.getIndex()!;
        for (let i = 0; i < index.count; i += 3) {
          a.fromBufferAttribute(position, index.getX(i));
          b.fromBufferAttribute(position, index.getX(i + 1));
          c.fromBufferAttribute(position, index.getX(i + 2));
          face.subVectors(b, a).cross(c.clone().sub(a));
          const mid = a.clone().add(b).add(c).divideScalar(3).sub(centre);
          expect(face.dot(mid), `${mesh.name} triangle ${i / 3}`).toBeGreaterThan(0);
          count++;
        }
      }
      expect(count).toBeGreaterThan(3);
    };
    const base = { side: 'hull' as MatKey, top: 'hull' as MatKey, cast: true, chunk: 0, tint: 1 };
    check({ boxes: [{ ...base, x0: 1, y0: 2, z0: 3, x1: 4, y1: 9, z1: 5, faces: 63, ao: true, overlay: false }] }, new THREE.Vector3(2.5, 5.5, 4));
    for (const dir of ['x+', 'x-', 'z+', 'z-'] as const) {
      check({ wedges: [{ ...base, x0: 0, z0: 0, x1: 4, z1: 3, y0: 0, yLow: 1, yHigh: 3, dir }] }, new THREE.Vector3(2, 0.9, 1.5));
      check({ wedges: [{ ...base, x0: 0, z0: 0, x1: 4, z1: 3, y0: 0, yLow: 0, yHigh: 2, dir }] }, new THREE.Vector3(2, 0.4, 1.5));
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      const cyl = { x: 0, z: 0, y0: 1, y1: axis === 'y' ? 5 : 4, r0: 1, r1: 0.6, axis, segments: 12, mat: 'hull' as MatKey, capTop: true, capBottom: true, cast: true, chunk: 0, tint: 1 };
      const centre = axis === 'y' ? new THREE.Vector3(0, 3, 0) : axis === 'x' ? new THREE.Vector3(2, 1, 0) : new THREE.Vector3(0, 1, 2);
      check({ cylinders: [cyl] }, centre);
    }
    check({ lights: [{ x0: 0, y0: 0, z0: 0, x1: 1, y1: 2, z1: 3, color: 0xffffff, intensity: 1, mode: 'steady', phase: 0, chunk: 0 }] }, new THREE.Vector3(0.5, 1, 1.5));
  });

  it('lets only substantial structures cast shadows', () => {
    const casters = meshes.filter((m) => m.castShadow);
    expect(casters.length).toBeGreaterThan(5);
    for (const mesh of meshes) {
      if (mesh.name.includes('-paint') || mesh.name.includes('lights') || mesh.name.includes('slag')) expect(mesh.castShadow).toBe(false);
    }
  });
});
