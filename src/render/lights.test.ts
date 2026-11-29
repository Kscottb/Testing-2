import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SHADOW_EXTENT_NEAR, snapShadowFocus } from './lights';

/** The light-space axes three.js builds for a shadow camera looking down -toSun. */
function lightBasis(toSun: THREE.Vector3): { x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3 } {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.copy(toSun);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const x = new THREE.Vector3();
  const y = new THREE.Vector3();
  const z = new THREE.Vector3();
  camera.matrixWorld.extractBasis(x, y, z);
  return { x, y, z };
}

const SUNS = [
  new THREE.Vector3(-0.9, 0.36, 0.25).normalize(),
  new THREE.Vector3(0.2, 0.62, -0.76).normalize(),
  new THREE.Vector3(0.64, 0.77, 0).normalize(),
];

describe('snapShadowFocus', () => {
  const texel = (2 * SHADOW_EXTENT_NEAR) / 2048;

  it('lands on the texel grid of the shadow camera three.js builds', () => {
    for (const sun of SUNS) {
      const { x, y } = lightBasis(sun);
      const out = new THREE.Vector3();
      for (const focus of [new THREE.Vector3(12.345, 1.65, -7.89), new THREE.Vector3(-66, 0, 0.001), new THREE.Vector3(140.2, 9, 33.3)]) {
        snapShadowFocus(focus, sun, texel, out);
        const gx = out.dot(x) / texel;
        const gy = out.dot(y) / texel;
        expect(Math.abs(gx - Math.round(gx))).toBeLessThan(1e-3);
        expect(Math.abs(gy - Math.round(gy))).toBeLessThan(1e-3);
      }
    }
  });

  it('moves the focus by less than a texel and keeps its depth along the light', () => {
    for (const sun of SUNS) {
      const { z } = lightBasis(sun);
      const focus = new THREE.Vector3(31.337, 2.5, -18.2);
      const out = snapShadowFocus(focus, sun, texel, new THREE.Vector3());
      expect(out.distanceTo(focus)).toBeLessThan(texel);
      expect(out.dot(z)).toBeCloseTo(focus.dot(z), 4);
    }
  });

  it('does not move at all while the camera moves less than the rounding step', () => {
    const sun = SUNS[0] as THREE.Vector3;
    const { x } = lightBasis(sun);
    // Start in the middle of a texel, then creep sideways in light space by a tenth of a texel.
    const base = snapShadowFocus(new THREE.Vector3(5, 0, 5), sun, texel, new THREE.Vector3()).clone();
    const a = snapShadowFocus(base.clone().addScaledVector(x, texel * 0.1), sun, texel, new THREE.Vector3()).clone();
    const b = snapShadowFocus(base.clone().addScaledVector(x, texel * 0.4), sun, texel, new THREE.Vector3()).clone();
    expect(a.distanceTo(base)).toBeLessThan(1e-4);
    expect(b.distanceTo(base)).toBeLessThan(1e-4);
    const c = snapShadowFocus(base.clone().addScaledVector(x, texel * 0.6), sun, texel, new THREE.Vector3());
    expect(c.distanceTo(base)).toBeCloseTo(texel, 4);
  });

  it('survives a light straight overhead and a zero texel', () => {
    const out = snapShadowFocus(new THREE.Vector3(1.23, 4.56, 7.89), new THREE.Vector3(0, 1, 0), texel, new THREE.Vector3());
    expect(Number.isFinite(out.x + out.y + out.z)).toBe(true);
    const zero = snapShadowFocus(new THREE.Vector3(1.23, 4.56, 7.89), SUNS[1] as THREE.Vector3, 0, new THREE.Vector3());
    expect(Number.isFinite(zero.x + zero.y + zero.z)).toBe(true);
  });
});
