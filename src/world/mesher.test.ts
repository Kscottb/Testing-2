/**
 * Mesh generation checks (no WebGL needed): every face looks outward, the batches stay inside the
 * world budgets of the brief, shadows are cast by the big structures only.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildCinematicPath, sampleCinematicPath } from './cinematic';
import { ARENA, BOSS_VOLUME } from './defs';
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

/**
 * The clearances the contract promises (victory orbit, boss volume, menu camera tube) checked against
 * every TRIANGLE the mesher emits — also set dressing that has no collision box and that nobody
 * remembered to register as dressing.
 */
describe('clearances at triangle level', () => {
  const level = buildLevel();
  const { root } = buildWorldMeshes(level, fakeMaterials());
  interface Tri {
    a: THREE.Vector3;
    b: THREE.Vector3;
    c: THREE.Vector3;
    box: THREE.Box3;
    name: string;
  }
  const tris: Tri[] = [];
  const matrix = new THREE.Matrix4();
  for (const mesh of root.children as THREE.Mesh[]) {
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    const count = index ? index.count : position.count;
    const instanced = mesh as THREE.InstancedMesh;
    const instances = instanced.isInstancedMesh ? instanced.count : 1;
    for (let k = 0; k < instances; k++) {
      if (instanced.isInstancedMesh) instanced.getMatrixAt(k, matrix);
      else matrix.identity();
      for (let i = 0; i < count; i += 3) {
        const at = (n: number): THREE.Vector3 => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(n) : n).applyMatrix4(matrix);
        const a = at(i);
        const b = at(i + 1);
        const c = at(i + 2);
        tris.push({ a, b, c, box: new THREE.Box3().setFromPoints([a, b, c]), name: mesh.name });
      }
    }
  }
  const triangle = new THREE.Triangle();
  const closest = new THREE.Vector3();
  /** Distance from `p` to the nearest triangle, ignoring everything further than `limit`. */
  const nearest = (p: THREE.Vector3, limit: number): { distance: number; name: string } => {
    let distance = Infinity;
    let name = '';
    for (const t of tris) {
      if (t.box.distanceToPoint(p) >= Math.min(distance, limit)) continue;
      triangle.set(t.a, t.b, t.c);
      const d = triangle.closestPointToPoint(p, closest).distanceTo(p);
      if (d < distance) {
        distance = d;
        name = t.name;
      }
    }
    return { distance, name };
  };

  it('sees the whole rig', () => {
    expect(tris.length).toBeGreaterThan(20000);
  });

  it('keeps every triangle at least 1.5 m away from the victory orbit ring', () => {
    const radius = ARENA.radius * 1.25;
    const p = new THREE.Vector3();
    for (let k = 0; k < 720; k++) {
      const angle = (k / 720) * Math.PI * 2;
      p.set(ARENA.x + Math.cos(angle) * radius, ARENA.hoverHeight * 0.8, ARENA.z + Math.sin(angle) * radius);
      const hit = nearest(p, 1.5);
      expect(hit.distance, `${hit.name} near the ring at (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('keeps every triangle at least 1 m away from the menu camera curve', () => {
    let samples = 0;
    sampleCinematicPath(buildCinematicPath(), 0.25, (p, shot) => {
      samples++;
      const hit = nearest(p, 1);
      expect(hit.distance, `${hit.name} in shot ${shot} at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`).toBeGreaterThanOrEqual(1);
    });
    expect(samples).toBeGreaterThan(400);
  });

  it('draws nothing inside the boss cylinder', () => {
    const { radius, fromY, toY } = BOSS_VOLUME;
    const region = new THREE.Box3(new THREE.Vector3(ARENA.x - radius, fromY, ARENA.z - radius), new THREE.Vector3(ARENA.x + radius, toY, ARENA.z + radius));
    const inside = (p: THREE.Vector3): boolean => p.y > fromY + 1e-3 && p.y < toY - 1e-3 && Math.hypot(p.x - ARENA.x, p.z - ARENA.z) < radius - 1e-3;
    const p = new THREE.Vector3();
    // The scan does see the arena: the cradle stands right under the cylinder.
    const under = new THREE.Box3(new THREE.Vector3(region.min.x, 0.5, region.min.z), new THREE.Vector3(region.max.x, fromY, region.max.z));
    expect(tris.filter((t) => t.box.intersectsBox(under)).length).toBeGreaterThan(100);
    for (const t of tris) {
      if (!t.box.intersectsBox(region)) continue;
      // Sample the triangle's surface densely enough that nothing crosses the cylinder unseen.
      const size = Math.max(t.a.distanceTo(t.b), t.b.distanceTo(t.c), t.c.distanceTo(t.a));
      const steps = Math.max(1, Math.ceil(size / 0.4));
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps - i; j++) {
          const u = i / steps;
          const v = j / steps;
          p.set(0, 0, 0).addScaledVector(t.a, 1 - u - v).addScaledVector(t.b, u).addScaledVector(t.c, v);
          expect(inside(p), `${t.name} at (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`).toBe(false);
        }
      }
    }
  });
});
