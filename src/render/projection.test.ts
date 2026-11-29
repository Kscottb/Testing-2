import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { makeScreenPoint } from '../core/make';
import { projectToScreen, viewPointToWorld } from './projection';

function camera(fov = 78, aspect = 16 / 9): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(fov, aspect, 0.1, 3000);
  cam.rotation.order = 'YXZ';
  cam.position.set(4, 1.65, -3);
  cam.rotation.set(0.1, 0.8, 0);
  cam.updateMatrixWorld();
  return cam;
}

describe('projectToScreen', () => {
  const W = 1280;
  const H = 720;

  it('puts the point straight ahead in the middle of the canvas with its distance as depth', () => {
    const cam = camera();
    const ahead = new THREE.Vector3(0, 0, -12).applyMatrix4(cam.matrixWorld);
    const out = makeScreenPoint();
    expect(projectToScreen(ahead, cam, W, H, out)).toBe(true);
    expect(out.x).toBeCloseTo(W / 2, 3);
    expect(out.y).toBeCloseTo(H / 2, 3);
    expect(out.depth).toBeCloseTo(12, 4);
    expect(out.visible).toBe(true);
  });

  it('uses CSS pixels from the top-left: right is +x, up is -y', () => {
    const cam = camera();
    const out = makeScreenPoint();
    projectToScreen(new THREE.Vector3(1, 0.5, -10).applyMatrix4(cam.matrixWorld), cam, W, H, out);
    expect(out.x).toBeGreaterThan(W / 2);
    expect(out.y).toBeLessThan(H / 2);
    // The top edge of the frustum at 10 m.
    const top = Math.tan((78 * Math.PI) / 360) * 10;
    projectToScreen(new THREE.Vector3(0, top, -10).applyMatrix4(cam.matrixWorld), cam, W, H, out);
    expect(out.y).toBeCloseTo(0, 2);
    projectToScreen(new THREE.Vector3(top * (16 / 9), 0, -10).applyMatrix4(cam.matrixWorld), cam, W, H, out);
    expect(out.x).toBeCloseTo(W, 2);
  });

  it('reports points outside the viewport as not visible but still gives their coordinates', () => {
    const cam = camera();
    const out = makeScreenPoint();
    expect(projectToScreen(new THREE.Vector3(40, 0, -10).applyMatrix4(cam.matrixWorld), cam, W, H, out)).toBe(false);
    expect(out.x).toBeGreaterThan(W);
    expect(out.depth).toBeCloseTo(10, 4);
  });

  it('gives a negative depth behind the camera and keeps the side the point is on', () => {
    const cam = camera();
    const out = makeScreenPoint();
    expect(projectToScreen(new THREE.Vector3(3, 0, 8).applyMatrix4(cam.matrixWorld), cam, W, H, out)).toBe(false);
    expect(out.depth).toBeCloseTo(-8, 4);
    expect(out.x).toBeGreaterThan(W / 2);
    projectToScreen(new THREE.Vector3(-3, 2, 8).applyMatrix4(cam.matrixWorld), cam, W, H, out);
    expect(out.x).toBeLessThan(W / 2);
    expect(out.y).toBeLessThan(H / 2);
  });

  it('never writes NaN', () => {
    const cam = camera();
    const out = makeScreenPoint();
    for (const p of [cam.position, new THREE.Vector3(Number.NaN, 0, 0), new THREE.Vector3(Infinity, 1, 1)]) {
      projectToScreen(p, cam, W, H, out);
      expect(Number.isFinite(out.x)).toBe(true);
      expect(Number.isFinite(out.y)).toBe(true);
      expect(Number.isFinite(out.depth)).toBe(true);
    }
  });
});

describe('viewPointToWorld', () => {
  it('is camera.matrixWorld * (x k, y k, z) with k = tan(fov / 2) / tan(viewFov / 2)', () => {
    const cam = camera(90);
    const view = { x: 0.2, y: -0.15, z: -0.8 };
    const k = Math.tan((90 * Math.PI) / 360) / Math.tan((58 * Math.PI) / 360);
    const expected = new THREE.Vector3(0.2 * k, -0.15 * k, -0.8).applyMatrix4(cam.matrixWorld);
    const out = viewPointToWorld(view, cam, 58, new THREE.Vector3());
    expect(out.distanceTo(expected)).toBeLessThan(1e-6);
  });

  it('lands on the same pixel as the view-layer point', () => {
    for (const fov of [60, 78, 100, 31.2]) {
      const cam = camera(fov);
      const viewCam = new THREE.PerspectiveCamera(58, 16 / 9, 0.01, 20);
      viewCam.updateMatrixWorld();
      const view = new THREE.Vector3(0.22, -0.2, -0.55);
      const world = viewPointToWorld(view, cam, 58, new THREE.Vector3());
      const a = makeScreenPoint();
      const b = makeScreenPoint();
      projectToScreen(world, cam, 1280, 720, a);
      projectToScreen(view, viewCam, 1280, 720, b);
      expect(a.x).toBeCloseTo(b.x, 2);
      expect(a.y).toBeCloseTo(b.y, 2);
    }
  });
});
