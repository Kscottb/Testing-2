/**
 * Menu camera path: three shots (arrival over the Landing Deck, a run down the slag channel, a high arc
 * around the Core Spire), plus the reference sampler for the curve the contract prescribes
 * (CinematicShot): the layout test flies exactly what render will fly.
 */
import * as THREE from 'three';
import type { CinematicShot } from '../core/types';
import { ARENA } from './defs';

const key = (
  px: number,
  py: number,
  pz: number,
  tx: number,
  ty: number,
  tz: number,
  seconds: number,
  fov: number,
  cut = false,
): CinematicShot => ({
  position: new THREE.Vector3(px, py, pz),
  target: new THREE.Vector3(tx, ty, tz),
  seconds,
  fov,
  cut,
});

export function buildCinematicPath(): CinematicShot[] {
  return [
    // Shot 1 — arrival: in from beyond the west edge, over the dropship's shoulder, down the centre
    // line toward pad 07 and the main gate.
    key(-87, 13.5, -13, -40, 3, 0, 12, 50),
    key(-63, 7.2, 9.5, -30, 3, -1, 10, 54),
    key(-47, 4.6, 4.5, -24, 3.6, 0, 6, 56, true),
    // Shot 2 — the refinery: low along the slag channel, under the pipe rack and over both bridges.
    key(2.5, 3.3, -39, 2.5, 0.2, -12, 12, 62),
    key(2.5, 3.1, -5, 3.6, 0.6, 24, 6, 62, true),
    // Shot 3 — the Core Spire: a slow high arc around the arena, the cradle below, the vortex above.
    key(34, 12.5, -31, ARENA.x, 4.5, ARENA.z, 12, 48),
    key(27.5, 15.5, 0, ARENA.x, 6, ARENA.z, 12, 46),
    key(34, 13, 31, ARENA.x, 6.5, ARENA.z, 6, 48, true),
  ];
}

export interface CinematicCurve {
  /** Indices into the path, in flight order. */
  keys: number[];
  closed: boolean;
  position: THREE.CatmullRomCurve3;
  target: THREE.CatmullRomCurve3;
  /** Number of segments of the curve (keys of a closed curve, keys - 1 of an open one). */
  segments: number;
}

/**
 * Split a path into its shots and build the curves exactly as CinematicShot defines them: closed over
 * all keys when no key cuts, otherwise one open centripetal Catmull-Rom curve per shot. A shot of one
 * key (a static hold) has no curve and is returned with `segments` 0.
 */
export function cinematicCurves(path: readonly CinematicShot[]): CinematicCurve[] {
  const n = path.length;
  const make = (keys: number[], closed: boolean): CinematicCurve => {
    const positions = keys.map((k) => (path[k] as CinematicShot).position);
    const targets = keys.map((k) => (path[k] as CinematicShot).target);
    return {
      keys,
      closed,
      position: new THREE.CatmullRomCurve3(positions, closed, 'centripetal'),
      target: new THREE.CatmullRomCurve3(targets, closed, 'centripetal'),
      segments: closed ? keys.length : keys.length - 1,
    };
  };
  let lastCut = -1;
  for (let i = 0; i < n; i++) if ((path[i] as CinematicShot).cut) lastCut = i;
  if (lastCut < 0) return n > 0 ? [make(path.map((_, i) => i), true)] : [];
  const curves: CinematicCurve[] = [];
  let keys: number[] = [];
  // Start right after the last cut so a shot that wraps from the last key to key 0 stays in one piece.
  for (let step = 1; step <= n; step++) {
    const i = (lastCut + step) % n;
    keys.push(i);
    if ((path[i] as CinematicShot).cut) {
      curves.push(make(keys, false));
      keys = [];
    }
  }
  return curves;
}

/** Visit points along every shot of the path, about `spacing` metres apart (end points included). */
export function sampleCinematicPath(path: readonly CinematicShot[], spacing: number, visit: (point: THREE.Vector3, shot: number) => void): void {
  const point = new THREE.Vector3();
  cinematicCurves(path).forEach((curve, shot) => {
    if (curve.segments <= 0) {
      visit(point.copy((path[curve.keys[0] as number] as CinematicShot).position), shot);
      return;
    }
    for (let i = 0; i < curve.segments; i++) {
      const a = (path[curve.keys[i] as number] as CinematicShot).position;
      const b = (path[curve.keys[(i + 1) % curve.keys.length] as number] as CinematicShot).position;
      // Curved segments are longer than their chord: oversample generously.
      const steps = Math.max(8, Math.ceil((a.distanceTo(b) * 1.5) / spacing));
      for (let s = 0; s <= steps; s++) {
        curve.position.getPoint((i + s / steps) / curve.segments, point);
        visit(point, shot);
      }
    }
  });
}
