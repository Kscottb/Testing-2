import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { CinematicShot } from '../core/types';
import {
  CINEMATIC_FOV,
  CinematicPath,
  DEATH_BACK,
  DEATH_EASE_SECONDS,
  DEATH_LOOK_HEIGHT,
  DEATH_ORBIT_SPEED,
  DEATH_UP,
  DEFAULT_SHOT_FOV,
  DeathCamera,
  VICTORY_HEIGHT_FACTOR,
  VICTORY_ORBIT_SPEED,
  VICTORY_RADIUS_FACTOR,
  VictoryCamera,
  centripetalPoint,
  handheldDrift,
  makeCameraPose,
} from './cinematic';

const key = (p: [number, number, number], t: [number, number, number], seconds: number, extra: Partial<CinematicShot> = {}): CinematicShot => ({
  position: new THREE.Vector3(...p),
  target: new THREE.Vector3(...t),
  seconds,
  ...extra,
});

const LOOP: CinematicShot[] = [
  key([-95, 14, 26], [-60, 2, 0], 14),
  key([0, 22, 34], [0, 2, 0], 10, { fov: 40 }),
  key([95, 16, -26], [60, 4, 0], 6, { fov: 70 }),
  key([20, 30, -50], [10, 0, 0], 8),
];

describe('centripetalPoint', () => {
  const sets: [string, THREE.Vector3[]][] = [
    ['a loop', LOOP.map((k) => k.position)],
    ['two points', [new THREE.Vector3(1, 2, 3), new THREE.Vector3(-4, 0.5, 9)]],
    ['three points', [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 1, 0), new THREE.Vector3(10, 2, 14)]],
    [
      'repeated points',
      [new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, 5, 0), new THREE.Vector3(8, 5, 2), new THREE.Vector3(8, 5, 2), new THREE.Vector3(-3, 9, 7)],
    ],
  ];

  it('is the curve of THREE.CatmullRomCurve3(points, closed, "centripetal"), to rounding', () => {
    const out = new THREE.Vector3();
    const expected = new THREE.Vector3();
    for (const [, points] of sets) {
      for (const closed of [false, true]) {
        const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal');
        const segments = closed ? points.length : points.length - 1;
        for (let segment = 0; segment < segments; segment++) {
          for (let step = 0; step < 16; step++) {
            const u = step / 16;
            centripetalPoint(points, closed, segment, u, out);
            curve.getPoint((segment + u) / segments, expected);
            expect(out.distanceTo(expected)).toBeLessThan(1e-9);
          }
        }
      }
    }
  });

  it('passes through its control points', () => {
    const out = new THREE.Vector3();
    for (const [, points] of sets) {
      for (let i = 0; i < points.length - 1; i++) {
        expect(centripetalPoint(points, false, i, 0, out).distanceTo(points[i] as THREE.Vector3)).toBeLessThan(1e-9);
        expect(centripetalPoint(points, false, i, 1, out).distanceTo(points[i + 1] as THREE.Vector3)).toBeLessThan(1e-9);
      }
    }
  });
});

describe('CinematicPath: closed loop', () => {
  it('follows exactly the closed centripetal Catmull-Rom of three.js with linear time per key', () => {
    const path = new CinematicPath(LOOP);
    const position = new THREE.CatmullRomCurve3(LOOP.map((k) => k.position), true, 'centripetal');
    const target = new THREE.CatmullRomCurve3(LOOP.map((k) => k.target), true, 'centripetal');
    const pose = makeCameraPose();
    const expected = new THREE.Vector3();
    const starts = [0, 14, 24, 30];
    const total = 38;
    let time = 0;
    const dt = 0.25;
    for (let step = 0; step < 400; step++) {
      path.sample(pose);
      const local = time % total;
      let i = 3;
      while (i > 0 && local < (starts[i] as number) - 1e-9) i--;
      const u = (local - (starts[i] as number)) / (LOOP[i] as CinematicShot).seconds;
      position.getPoint((i + u) / 4, expected);
      expect(pose.position.distanceTo(expected)).toBeLessThan(1e-3);
      target.getPoint((i + u) / 4, expected);
      expect(pose.target.distanceTo(expected)).toBeLessThan(1e-3);
      const fovA = (LOOP[i] as CinematicShot).fov ?? DEFAULT_SHOT_FOV;
      const fovB = (LOOP[(i + 1) % 4] as CinematicShot).fov ?? DEFAULT_SHOT_FOV;
      expect(pose.fov).toBeCloseTo(fovA + (fovB - fovA) * u, 3);
      path.advance(dt);
      time += dt;
    }
  });

  it('passes through every key at its time and wraps from the last key to key 0', () => {
    const path = new CinematicPath(LOOP);
    const pose = makeCameraPose();
    path.sample(pose);
    expect(pose.position.distanceTo((LOOP[0] as CinematicShot).position)).toBeLessThan(1e-6);
    expect(pose.fov).toBe(DEFAULT_SHOT_FOV);
    path.advance(14);
    path.sample(pose);
    expect(pose.position.distanceTo((LOOP[1] as CinematicShot).position)).toBeLessThan(1e-4);
    expect(pose.fov).toBeCloseTo(40, 4);
    path.advance(10 + 6);
    path.sample(pose);
    expect(pose.position.distanceTo((LOOP[3] as CinematicShot).position)).toBeLessThan(1e-4);
    path.advance(8);
    path.sample(pose);
    expect(pose.position.distanceTo((LOOP[0] as CinematicShot).position)).toBeLessThan(1e-4);
  });

  it('gives the same position whatever the frame rate', () => {
    const a = new CinematicPath(LOOP);
    const b = new CinematicPath(LOOP);
    for (let i = 0; i < 600; i++) a.advance(1 / 60);
    for (let i = 0; i < 100; i++) b.advance(0.1);
    const pa = a.sample(makeCameraPose());
    const pb = b.sample(makeCameraPose());
    expect(pa.position.distanceTo(pb.position)).toBeLessThan(1e-2);
  });

  it('restart() goes back to key 0', () => {
    const path = new CinematicPath(LOOP);
    path.advance(21.7);
    path.restart();
    const pose = path.sample(makeCameraPose());
    expect(pose.position.distanceTo((LOOP[0] as CinematicShot).position)).toBeLessThan(1e-6);
  });

  it('ignores dt <= 0 and non-finite dt', () => {
    const path = new CinematicPath(LOOP);
    path.advance(3);
    const before = path.sample(makeCameraPose()).position.clone();
    path.advance(0);
    path.advance(-1);
    path.advance(Number.NaN);
    expect(path.sample(makeCameraPose()).position.distanceTo(before)).toBe(0);
  });
});

describe('CinematicPath: shots and cuts', () => {
  // Shots: [0,1,2] cut, [3,4] cut.
  const CUTS: CinematicShot[] = [
    key([0, 10, 0], [0, 0, -10], 4),
    key([10, 10, 0], [10, 0, -10], 4),
    key([20, 12, 5], [20, 0, -10], 99, { cut: true }),
    key([-50, 30, 40], [0, 0, 0], 5, { fov: 35 }),
    key([-40, 30, 60], [0, 0, 0], 99, { cut: true }),
  ];

  it('runs one OPEN curve per shot and jumps at the cut key', () => {
    const path = new CinematicPath(CUTS);
    const shotA = new THREE.CatmullRomCurve3([0, 1, 2].map((i) => (CUTS[i] as CinematicShot).position), false, 'centripetal');
    const shotB = new THREE.CatmullRomCurve3([3, 4].map((i) => (CUTS[i] as CinematicShot).position), false, 'centripetal');
    const pose = makeCameraPose();
    const expected = new THREE.Vector3();
    // Shot A lasts 4 + 4 seconds (the seconds of its cut key are ignored).
    for (let t = 0; t < 7.99; t += 0.5) {
      path.sample(pose);
      const i = t < 4 ? 0 : 1;
      shotA.getPoint((i + (t - i * 4) / 4) / 2, expected);
      expect(pose.position.distanceTo(expected)).toBeLessThan(1e-3);
      path.advance(0.5);
    }
    // t = 8: the cut key was reached -> at once on the first key of shot B.
    path.sample(pose);
    expect(pose.position.distanceTo((CUTS[3] as CinematicShot).position)).toBeLessThan(1e-3);
    expect(pose.fov).toBeCloseTo(35, 3);
    path.advance(2.5);
    path.sample(pose);
    shotB.getPoint(0.5, expected);
    expect(pose.position.distanceTo(expected)).toBeLessThan(1e-3);
    // Shot B lasts 5 seconds, then the path is back on key 0.
    path.advance(2.5);
    path.sample(pose);
    expect(pose.position.distanceTo((CUTS[0] as CinematicShot).position)).toBeLessThan(1e-3);
  });

  it('never runs the curve across a cut (no frame lies between two shots)', () => {
    const path = new CinematicPath(CUTS);
    const pose = makeCameraPose();
    let prev = path.sample(pose).position.clone();
    let jumps = 0;
    // One full lap (8 s + 5 s) and a little more: both cuts are passed.
    for (let i = 0; i < 13.2 * 60; i++) {
      path.advance(1 / 60);
      const now = path.sample(pose).position;
      const step = now.distanceTo(prev);
      if (step > 5) jumps++;
      else expect(step).toBeLessThan(0.2);
      prev = now.clone();
    }
    expect(jumps).toBe(2);
  });

  it('lets a shot wrap from the last key to key 0 and still starts at key 0', () => {
    // One cut at key 1: the only shot is [2, 3, 0, 1].
    const keys: CinematicShot[] = [
      key([0, 5, 0], [0, 0, 0], 2),
      key([10, 5, 0], [0, 0, 0], 99, { cut: true }),
      key([20, 5, 10], [0, 0, 0], 3),
      key([30, 5, 0], [0, 0, 0], 4),
    ];
    const path = new CinematicPath(keys);
    const curve = new THREE.CatmullRomCurve3([2, 3, 0, 1].map((i) => (keys[i] as CinematicShot).position), false, 'centripetal');
    const pose = path.sample(makeCameraPose());
    expect(pose.position.distanceTo((keys[0] as CinematicShot).position)).toBeLessThan(1e-6);
    path.advance(1);
    const expected = curve.getPoint((2 + 0.5) / 3, new THREE.Vector3());
    expect(path.sample(pose).position.distanceTo(expected)).toBeLessThan(1e-3);
    // Key 1 cuts: after 2 s the camera is on key 2, the first key of the (same) shot.
    path.advance(1);
    expect(path.sample(pose).position.distanceTo((keys[2] as CinematicShot).position)).toBeLessThan(1e-3);
    path.advance(3 + 4);
    expect(path.sample(pose).position.distanceTo((keys[0] as CinematicShot).position)).toBeLessThan(1e-3);
  });

  it('holds a one-key shot for its seconds', () => {
    const keys: CinematicShot[] = [
      key([0, 5, 0], [1, 0, 0], 2, { cut: true, fov: 30 }),
      key([50, 5, 0], [1, 0, 0], 3),
      key([60, 5, 0], [1, 0, 0], 99, { cut: true }),
    ];
    const path = new CinematicPath(keys);
    const pose = makeCameraPose();
    for (let t = 0; t < 1.99; t += 0.25) {
      path.sample(pose);
      expect(pose.position.distanceTo((keys[0] as CinematicShot).position)).toBe(0);
      expect(pose.fov).toBe(30);
      path.advance(0.25);
    }
    expect(path.sample(pose).position.distanceTo((keys[1] as CinematicShot).position)).toBeLessThan(1e-3);
    path.advance(3);
    expect(path.sample(pose).position.distanceTo((keys[0] as CinematicShot).position)).toBe(0);
  });

  it('starts on the next shot when key 0 itself ends a shot', () => {
    const keys: CinematicShot[] = [
      key([0, 5, 0], [1, 0, 0], 99, { cut: true }),
      key([50, 5, 0], [1, 0, 0], 3),
      key([60, 5, 0], [1, 0, 0], 2),
    ];
    // The only shot is [1, 2, 0]; key 0 is its last key, so the menu opens on key 1.
    const path = new CinematicPath(keys);
    expect(path.sample(makeCameraPose()).position.distanceTo((keys[1] as CinematicShot).position)).toBeLessThan(1e-6);
  });

  it('survives degenerate paths', () => {
    const empty = new CinematicPath([]);
    expect(empty.valid).toBe(false);
    empty.advance(1);
    const untouched = makeCameraPose();
    untouched.position.set(1, 2, 3);
    expect(empty.sample(untouched).position.toArray()).toEqual([1, 2, 3]);

    const single = new CinematicPath([key([4, 5, 6], [0, 0, 0], 3)]);
    expect(single.valid).toBe(true);
    single.advance(100);
    expect(single.sample(makeCameraPose()).position.toArray()).toEqual([4, 5, 6]);

    const zero = new CinematicPath([key([0, 0, 0], [0, 0, 1], 0), key([1, 0, 0], [0, 0, 1], 0), key([1, 0, 0], [0, 0, 1], Number.NaN)]);
    for (let i = 0; i < 100; i++) zero.advance(1 / 60);
    const pose = zero.sample(makeCameraPose());
    expect(Number.isFinite(pose.position.x + pose.position.y + pose.position.z)).toBe(true);
    expect(Number.isFinite(pose.fov)).toBe(true);
  });
});

describe('DeathCamera', () => {
  const noWalls = (): number => Infinity;
  const player = new THREE.Vector3(10, 2, -5);

  it('eases from the pose at the mode change to 7 m behind and 4 m above, looking at player + 1 m', () => {
    const cam = new DeathCamera();
    const start = new THREE.Vector3(10, 3.65, -5);
    const startQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.7, 0.1, 'YXZ'));
    const yaw = 0.7;
    cam.begin(start, startQ, 78, yaw);
    const position = new THREE.Vector3();
    const q = new THREE.Quaternion();
    // First frame: still the pose the player left.
    let fov = cam.update(0, player, noWalls, position, q);
    expect(position.distanceTo(start)).toBeLessThan(1e-6);
    expect(q.angleTo(startQ)).toBeLessThan(1e-6);
    expect(fov).toBeCloseTo(78, 5);
    // Monotonic approach, no overshoot.
    const end = new THREE.Vector3(player.x + Math.sin(yaw) * DEATH_BACK, player.y + DEATH_UP, player.z + Math.cos(yaw) * DEATH_BACK);
    let prevDistance = position.distanceTo(end);
    for (let i = 0; i < DEATH_EASE_SECONDS * 60; i++) {
      fov = cam.update(1 / 60, player, noWalls, position, q);
      const d = position.distanceTo(end);
      expect(d).toBeLessThanOrEqual(prevDistance + 1e-6);
      prevDistance = d;
    }
    expect(position.distanceTo(end)).toBeLessThan(1e-3);
    expect(fov).toBeCloseTo(CINEMATIC_FOV, 3);
    // "Behind" = against the view direction forward(yaw) = (-sin, 0, -cos).
    const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    expect(new THREE.Vector3().subVectors(position, player).setY(0).normalize().dot(forward)).toBeCloseTo(-1, 3);
    // It looks at the point one metre above the feet.
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const want = new THREE.Vector3(player.x, player.y + DEATH_LOOK_HEIGHT, player.z).sub(position).normalize();
    expect(look.dot(want)).toBeCloseTo(1, 4);
  });

  it('then orbits at 0.1 rad/s keeping distance, height and aim', () => {
    const cam = new DeathCamera();
    cam.begin(new THREE.Vector3(10, 3.65, -5), new THREE.Quaternion(), 78, 0);
    const position = new THREE.Vector3();
    const q = new THREE.Quaternion();
    for (let i = 0; i < (DEATH_EASE_SECONDS + 1) * 60; i++) cam.update(1 / 60, player, noWalls, position, q);
    const angleAt = (): number => Math.atan2(position.x - player.x, position.z - player.z);
    const a0 = angleAt();
    for (let i = 0; i < 600; i++) cam.update(1 / 60, player, noWalls, position, q);
    expect(angleAt() - a0).toBeCloseTo(DEATH_ORBIT_SPEED * 10, 2);
    expect(Math.hypot(position.x - player.x, position.z - player.z)).toBeCloseTo(DEATH_BACK, 3);
    expect(position.y - player.y).toBeCloseTo(DEATH_UP, 3);
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const want = new THREE.Vector3(player.x, player.y + DEATH_LOOK_HEIGHT, player.z).sub(position).normalize();
    expect(look.dot(want)).toBeCloseTo(1, 5);
  });

  it('is pulled in by the collision ray and never passes the hit', () => {
    const cam = new DeathCamera();
    cam.begin(new THREE.Vector3(10, 3.65, -5), new THREE.Quaternion(), 78, 0);
    const position = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const focus = new THREE.Vector3(player.x, player.y + DEATH_LOOK_HEIGHT, player.z);
    let calls = 0;
    const wall = (from: THREE.Vector3, dir: THREE.Vector3, distance: number): number => {
      calls++;
      expect(from.distanceTo(focus)).toBeLessThan(1e-6);
      expect(dir.length()).toBeCloseTo(1, 6);
      expect(distance).toBeCloseTo(Math.hypot(DEATH_BACK, DEATH_UP - DEATH_LOOK_HEIGHT), 4);
      return 3;
    };
    for (let i = 0; i < 400; i++) cam.update(1 / 60, player, wall, position, q);
    expect(calls).toBe(400);
    expect(position.distanceTo(focus)).toBeLessThan(3);
    expect(position.distanceTo(focus)).toBeGreaterThan(2);
    // Free again: the boom extends smoothly, not in one frame.
    cam.update(1 / 60, player, noWalls, position, q);
    expect(position.distanceTo(focus)).toBeLessThan(3.2);
    for (let i = 0; i < 300; i++) cam.update(1 / 60, player, noWalls, position, q);
    expect(position.distanceTo(focus)).toBeCloseTo(Math.hypot(DEATH_BACK, DEATH_UP - DEATH_LOOK_HEIGHT), 3);
  });

  it('keeps a minimum distance and stays finite with a hit at zero and dt 0', () => {
    const cam = new DeathCamera();
    cam.begin(new THREE.Vector3(Number.NaN, 0, 0).set(1, 2, 3), new THREE.Quaternion(), Number.NaN, Number.NaN);
    const position = new THREE.Vector3();
    const q = new THREE.Quaternion();
    for (let i = 0; i < 200; i++) {
      const fov = cam.update(i % 2 === 0 ? 0 : 1 / 30, player, () => 0, position, q);
      expect(Number.isFinite(position.x + position.y + position.z)).toBe(true);
      expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true);
      expect(Number.isFinite(fov)).toBe(true);
    }
    expect(position.distanceTo(new THREE.Vector3(player.x, player.y + 1, player.z))).toBeGreaterThan(0.5);
  });
});

describe('VictoryCamera', () => {
  it('orbits the arena on the ring the world keeps clear', () => {
    const cam = new VictoryCamera();
    const center = new THREE.Vector3(60, 1.5, -4);
    const radius = 22;
    const hover = 10;
    cam.begin(new THREE.Vector3(80, 3, -4), center);
    const pose = makeCameraPose();
    const arena = { center, radius, hoverHeight: hover };
    cam.update(0, arena, pose);
    // Starts on the side of the arena the camera was on (+X here).
    expect(pose.position.x).toBeCloseTo(center.x + radius * VICTORY_RADIUS_FACTOR, 4);
    expect(pose.position.z).toBeCloseTo(center.z, 4);
    const a0 = Math.atan2(pose.position.x - center.x, pose.position.z - center.z);
    for (let i = 0; i < 300; i++) {
      cam.update(1 / 60, arena, pose);
      expect(Math.hypot(pose.position.x - center.x, pose.position.z - center.z)).toBeCloseTo(radius * VICTORY_RADIUS_FACTOR, 4);
      expect(pose.position.y).toBeCloseTo(center.y + hover * VICTORY_HEIGHT_FACTOR, 5);
      expect(pose.target.distanceTo(center)).toBe(0);
    }
    const a1 = Math.atan2(pose.position.x - center.x, pose.position.z - center.z);
    expect(a1 - a0).toBeCloseTo(VICTORY_ORBIT_SPEED * 5, 3);
    expect(VICTORY_ORBIT_SPEED).toBe(0.12);
    expect(VICTORY_RADIUS_FACTOR).toBe(1.25);
    expect(VICTORY_HEIGHT_FACTOR).toBe(0.8);
  });

  it('starts somewhere sensible when the camera sits on the arena axis', () => {
    const cam = new VictoryCamera();
    const center = new THREE.Vector3(0, 0, 0);
    cam.begin(new THREE.Vector3(0, 9, 0), center);
    const pose = cam.update(0, { center, radius: 20, hoverHeight: 10 }, makeCameraPose());
    expect(Number.isFinite(pose.position.x + pose.position.z)).toBe(true);
    expect(Math.hypot(pose.position.x, pose.position.z)).toBeCloseTo(25, 5);
  });
});

describe('handheldDrift', () => {
  it('stays well inside the 1 m tube the world keeps clear', () => {
    const position = new THREE.Vector3();
    const target = new THREE.Vector3();
    let max = 0;
    for (let t = 0; t < 600; t += 0.05) {
      position.set(0, 0, 0);
      target.set(0, 0, 0);
      handheldDrift({ menu: t }, position, target);
      max = Math.max(max, position.length());
      expect(target.length()).toBeLessThan(0.4);
    }
    expect(max).toBeLessThan(0.12);
    expect(max).toBeGreaterThan(0.02);
  });
});
