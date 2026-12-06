/**
 * The helper modules every kind builds on: leap ballistics, aiming, steering, the state machine, pacing.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FX_STREAM_INTERVAL } from '../core/constants';
import { createRng } from '../core/rng';
import { errorAtDistance, interceptTime, leadPoint, scatter } from './shared/aim';
import { LEAP_CLIMB_GRAVITY, LEAP_MIN_GRAVITY, leapApex, leapHeight, leapVerticalSpeed, makeLeap, solveLeap } from './shared/ballistics';
import { MeshBuilder, at, glowMask, makeChassisMaterial, makeGlowMaterial, setGlow, setGlowMix } from './shared/build';
import { NO_LOOP, NO_TELEGRAPH } from './shared/feedback';
import { StateMachine } from './shared/fsm';
import { Cooldown, HitFlash, StreamTicker, hoverBob } from './shared/pose';
import { FlowFollower, accelerateXZ, facingError, hash01, turnToward } from './shared/steer';
import { createEnemyRig } from './testkit';

describe('leap ballistics', () => {
  it('lands exactly on the target at the solved time', () => {
    for (const [dx, dy, dz] of [
      [4, 0, 0],
      [3, 0.25, -2],
      [5, -1.5, 5],
      [2, 2, 0],
      [7, 0.25, 1],
    ] as const) {
      const leap = solveLeap({ x: 1, y: 0.5, z: -2 }, { x: 1 + dx, y: 0.5 + dy, z: -2 + dz }, 15, 5.5, 0.3, 0.6, makeLeap());
      expect(leap.x + leap.vx * leap.time).toBeCloseTo(1 + dx, 6);
      expect(leap.z + leap.vz * leap.time).toBeCloseTo(-2 + dz, 6);
      expect(leapHeight(leap, leap.time)).toBeCloseTo(0.5 + dy, 6);
      expect(leapHeight(leap, 0)).toBeCloseTo(0.5, 6);
      expect(leap.gravity).toBeGreaterThanOrEqual(LEAP_MIN_GRAVITY - 1e-9);
      expect(leap.time).toBeGreaterThanOrEqual(0.3);
      expect(leap.time).toBeLessThanOrEqual(0.6);
      // It rises first, falls at the end, and never exceeds its apex.
      expect(leapVerticalSpeed(leap, 0)).toBeGreaterThan(0);
      expect(leapVerticalSpeed(leap, leap.time)).toBeLessThan(0);
      for (let t = 0; t <= leap.time; t += leap.time / 20) expect(leapHeight(leap, t)).toBeLessThanOrEqual(0.5 + leapApex(leap) + 1e-9);
    }
  });

  it('keeps the flight time inside its window instead of the speed', () => {
    const near = solveLeap({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 15, 5.5, 0.3, 0.6, makeLeap());
    expect(near.time).toBe(0.3);
    expect(Math.hypot(near.vx, near.vz)).toBeCloseTo(1 / 0.3);
    const far = solveLeap({ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }, 15, 5.5, 0.3, 0.6, makeLeap());
    expect(far.time).toBe(0.6);
    const mid = solveLeap({ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, 15, 5.5, 0.3, 0.6, makeLeap());
    expect(mid.time).toBeCloseTo(0.4);
    expect(mid.vy).toBe(5.5);
    expect(mid.gravity).toBeCloseTo((2 * 5.5) / 0.4);
    expect(leapApex(mid)).toBeCloseTo((5.5 * 5.5) / (2 * mid.gravity));
  });

  it('takes off harder and a little longer for a ledge, and still arrives coming down', () => {
    const up = solveLeap({ x: 0, y: 0, z: 0 }, { x: 4, y: 2.2, z: 0 }, 15, 5.5, 0.3, 0.6, makeLeap());
    expect(up.vy).toBeGreaterThan(5.5);
    expect(up.time).toBeGreaterThan(0.3);
    expect(up.gravity).toBeLessThanOrEqual(LEAP_CLIMB_GRAVITY + 1e-9);
    expect(leapHeight(up, up.time)).toBeCloseTo(2.2, 6);
    expect(leapVerticalSpeed(up, up.time)).toBeLessThan(-1);
    // Just over the edge, not a moon shot.
    expect(leapApex(up)).toBeLessThan(2.2 * 1.1);
    // Even a wall of a climb within the longest flight is solved, with whatever gravity it takes.
    const steep = solveLeap({ x: 0, y: 0, z: 0 }, { x: 1, y: 6, z: 0 }, 15, 5.5, 0.3, 0.6, makeLeap());
    expect(steep.time).toBe(0.6);
    expect(leapHeight(steep, steep.time)).toBeCloseTo(6, 6);
    expect(leapVerticalSpeed(steep, steep.time)).toBeLessThan(0);
  });

  it('gives a long flat leap a lower take-off instead of weaker gravity', () => {
    const flat = solveLeap({ x: 0, y: 0, z: 0 }, { x: 12, y: 0, z: 0 }, 10, 2, 0.3, 1.2, makeLeap());
    expect(flat.time).toBe(1.2);
    expect(flat.gravity).toBe(LEAP_MIN_GRAVITY);
    expect(flat.vy).toBeCloseTo(LEAP_MIN_GRAVITY * 0.6);
    expect(leapHeight(flat, flat.time)).toBeCloseTo(0, 6);
  });
});

describe('aiming', () => {
  const origin = { x: 0, y: 0, z: 0 };

  it('meets a target that keeps its course', () => {
    const target = { x: 20, y: 1, z: 0 };
    const velocity = { x: 0, y: 0, z: 7 };
    const t = interceptTime(origin, target, velocity, 32, 5);
    const meet = new THREE.Vector3(target.x + velocity.x * t, target.y + velocity.y * t, target.z + velocity.z * t);
    // The shot covers exactly the distance to the meeting point in that time.
    expect(meet.length()).toBeCloseTo(32 * t, 5);
    const out = leadPoint(origin, target, velocity, 32, 1, 5, new THREE.Vector3());
    expect(out.distanceTo(meet)).toBeCloseTo(0, 6);
    const half = leadPoint(origin, target, velocity, 32, 0.5, 5, new THREE.Vector3());
    expect(half.z).toBeCloseTo(meet.z / 2, 6);
    const none = leadPoint(origin, target, velocity, 32, 0, 5, new THREE.Vector3());
    expect(none.toArray()).toEqual([20, 1, 0]);
  });

  it('is the plain flight time for a standing target and stays bounded for one it cannot catch', () => {
    expect(interceptTime(origin, { x: 16, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 32, 5)).toBeCloseTo(0.5);
    const fleeing = interceptTime(origin, { x: 16, y: 0, z: 0 }, { x: 60, y: 0, z: 0 }, 32, 1.2);
    expect(fleeing).toBeGreaterThan(0);
    expect(fleeing).toBeLessThanOrEqual(1.2);
    expect(interceptTime(origin, { x: 500, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 32, 1.2)).toBe(1.2);
    expect(interceptTime(origin, { x: 16, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, 5)).toBe(0);
    expect(interceptTime(origin, { x: 16, y: 0, z: 0 }, { x: 32, y: 0, z: 0 }, 32, 5)).toBeLessThanOrEqual(5);
  });

  it('scatters more at range, within the cone, and keeps unit length', () => {
    expect(errorAtDistance(0.02, 10, 10)).toBeCloseTo(0.02);
    expect(errorAtDistance(0.02, 0, 10)).toBeCloseTo(0.01);
    expect(errorAtDistance(0.02, 20, 10)).toBeCloseTo(0.03);
    expect(errorAtDistance(0.02, 1000, 10)).toBeCloseTo(0.05);
    const rng = createRng(7);
    let widest = 0;
    for (const base of [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 1, 1).normalize()]) {
      for (let i = 0; i < 300; i++) {
        const dir = scatter(base.clone(), 0.05, rng);
        expect(dir.length()).toBeCloseTo(1, 6);
        const angle = dir.angleTo(base);
        expect(angle).toBeLessThanOrEqual(0.05 + 1e-6);
        widest = Math.max(widest, angle);
      }
    }
    expect(widest).toBeGreaterThan(0.04);
    const same = new THREE.Vector3(0, 0, -1);
    expect(scatter(same, 0, rng).toArray()).toEqual([0, 0, -1]);
  });
});

describe('steering', () => {
  it('turns at a bounded rate along the shorter way', () => {
    // Forward is -Z at yaw 0; +X is at yaw -PI/2.
    expect(turnToward(0, 1, 0, 2, 0.1)).toBeCloseTo(-0.2);
    expect(turnToward(0, -1, 0, 2, 0.1)).toBeCloseTo(0.2);
    expect(turnToward(0, 1, 0, 100, 1)).toBeCloseTo(-Math.PI / 2);
    expect(turnToward(1.2, 0, 0, 5, 1)).toBe(1.2);
    expect(facingError(0, 0, -1)).toBeCloseTo(0);
    expect(facingError(0, 0, 1)).toBeCloseTo(Math.PI);
    expect(facingError(0, 1, 0)).toBeCloseTo(Math.PI / 2);
    expect(facingError(0.4, 0, 0)).toBe(0);
  });

  it('limits acceleration and leaves the vertical speed alone', () => {
    const v = new THREE.Vector3(0, 3, 0);
    accelerateXZ(v, 10, 0, 20, 0.1);
    expect(v.toArray()).toEqual([2, 3, 0]);
    accelerateXZ(v, 10, 0, 20, 10);
    expect(v.toArray()).toEqual([10, 3, 0]);
    accelerateXZ(v, 10, 0, 20, 0);
    expect(v.x).toBe(10);
    accelerateXZ(v, 0, 0, 5, 1);
    expect(v.x).toBeCloseTo(5);
  });

  it('hashes ids into stable, well spread numbers', () => {
    const seen = new Set<number>();
    let sum = 0;
    for (let id = 1; id <= 400; id++) {
      const h = hash01(id, 3);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
      expect(hash01(id, 3)).toBe(h);
      seen.add(Math.floor(h * 10));
      sum += h;
    }
    expect(seen.size).toBe(10);
    expect(sum / 400).toBeGreaterThan(0.42);
    expect(sum / 400).toBeLessThan(0.58);
    expect(hash01(17, 1)).not.toBe(hash01(17, 2));
  });

  it('follows the flow field around a wall with a heading that never snaps', () => {
    const rig = createEnemyRig({ boxes: [{ minX: 5, minY: 0, minZ: -6, maxX: 6, maxY: 4, maxZ: 6 }] });
    rig.step();
    const follower = new FlowFollower();
    const position = new THREE.Vector3(12.5, 0, 0.5);
    const first = follower.sample(rig.nav, position, rig.player.position, 6, 1 / 60).clone();
    expect(follower.reachable).toBe(true);
    expect(first.length()).toBeCloseTo(1);
    let previous = first.clone();
    let reached = false;
    for (let i = 0; i < 600 && !reached; i++) {
      const heading = follower.sample(rig.nav, position, rig.player.position, 6, 1 / 60);
      expect(heading.angleTo(previous)).toBeLessThanOrEqual(6 / 60 + 1e-6);
      previous = heading.clone();
      position.addScaledVector(heading, 6 / 60);
      expect(rig.collision.overlapSphere(new THREE.Vector3(position.x, 1, position.z), 0.2, 0xffff)).toBe(false);
      reached = Math.hypot(position.x - 0.5, position.z - 0.5) < 1;
    }
    expect(reached).toBe(true);
    follower.reset();
    expect(follower.heading.length()).toBe(0);
    expect(follower.reachable).toBe(false);
  });
});

describe('state machine', () => {
  it('remembers where it came from and how long it has been here', () => {
    const fsm = new StateMachine<'a' | 'b' | 'c'>('a');
    fsm.tick(0.5);
    expect(fsm.time).toBe(0.5);
    fsm.go('b');
    expect([fsm.state, fsm.previous, fsm.time, fsm.transitions]).toEqual(['b', 'a', 0, 1]);
    expect(fsm.is('b')).toBe(true);
    fsm.tick(0.25);
    fsm.go('b');
    expect([fsm.state, fsm.previous, fsm.time, fsm.transitions]).toEqual(['b', 'b', 0, 2]);
    fsm.go('c');
    fsm.reset('a');
    expect([fsm.state, fsm.previous, fsm.time, fsm.transitions]).toEqual(['a', 'a', 0, 0]);
  });
});

describe('pose helpers', () => {
  it('flashes on a hit and fades within a few frames', () => {
    const flash = new HitFlash();
    expect(flash.update(0.016)).toBe(0);
    flash.hit(1);
    flash.hit(0.4);
    expect(flash.level).toBe(1);
    expect(flash.update(0)).toBe(1);
    for (let i = 0; i < 12; i++) flash.update(1 / 60);
    expect(flash.level).toBeLessThan(0.07);
    for (let i = 0; i < 30; i++) flash.update(1 / 60);
    expect(flash.level).toBe(0);
    flash.hit();
    flash.reset();
    expect(flash.level).toBe(0);
  });

  it('paces a stream at the stream interval whatever the frame rate', () => {
    for (const fps of [30, 60, 144]) {
      const ticker = new StreamTicker();
      let puffs = 0;
      for (let i = 0; i < fps * 2; i++) if (ticker.due(1 / fps)) puffs++;
      expect(Math.abs(puffs - 2 / FX_STREAM_INTERVAL), `${fps} fps`).toBeLessThanOrEqual(2);
    }
    const slow = new StreamTicker();
    expect(slow.due(1)).toBe(true);
    // One long frame is one puff, and it does not owe a burst afterwards.
    expect(slow.due(0.001)).toBe(false);
    slow.reset();
    expect(slow.due(0.001)).toBe(true);
  });

  it('counts a cooldown down and stays ready until it is set again', () => {
    const cooldown = new Cooldown();
    expect(cooldown.ready(0.1)).toBe(true);
    cooldown.reset(0.5);
    expect(cooldown.ready(0.2)).toBe(false);
    expect(cooldown.ready(0.2)).toBe(false);
    expect(cooldown.ready(0.2)).toBe(true);
    expect(cooldown.ready(0.2)).toBe(true);
  });

  it('bobs within its amplitude and out of step for different phases', () => {
    let differs = false;
    for (let t = 0; t < 20; t += 0.07) {
      const a = hoverBob(t, 0.1, 0.07, 0.42);
      const b = hoverBob(t, 0.6, 0.07, 0.42);
      expect(Math.abs(a)).toBeLessThanOrEqual(0.07 * 1.35 + 1e-9);
      if (Math.abs(a - b) > 0.02) differs = true;
    }
    expect(differs).toBe(true);
  });

  it('offers dead handles that can be used without a check', () => {
    expect(NO_LOOP.active).toBe(false);
    expect(NO_TELEGRAPH.active).toBe(false);
    NO_LOOP.setVolume(1, 0.1);
    NO_LOOP.setPitch(1);
    NO_LOOP.setPosition({ x: 0, y: 0, z: 0 });
    NO_LOOP.stop();
    NO_TELEGRAPH.setProgress(1);
    NO_TELEGRAPH.setRadius(2);
    NO_TELEGRAPH.setPosition({ x: 0, y: 0, z: 0 });
    NO_TELEGRAPH.cancel();
    expect(NO_LOOP.active).toBe(false);
  });
});

describe('mesh building', () => {
  it('merges parts into one indexed-free geometry with outward normals, colours and a glow mask', () => {
    const builder = new MeshBuilder();
    builder.box(1, 1, 1, at(0, 0, 0, 0, 0, 0, 1, 1, 1), 0x808080);
    builder.box(0.2, 0.2, 0.2, at(2, 0, 0, 0, 0.5, 0, 1, 1, 1), 0xff0000, { glow: true });
    builder.strut(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 2, 1), new THREE.Vector3(1, 0, 0), 0.2, 0.2, 0.1, 0.1, 0x404040);
    const geometry = builder.build();
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const color = geometry.getAttribute('color');
    const uv = geometry.getAttribute('uv');
    expect(position.count).toBe(builder.triangles * 3);
    expect(builder.triangles).toBe(36);
    expect(normal.count).toBe(position.count);
    expect(color.count).toBe(position.count);
    expect(uv.count).toBe(position.count);
    // The first box is centred on the origin: every normal points away from it.
    for (let i = 0; i < 36; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(position, i);
      const n = new THREE.Vector3().fromBufferAttribute(normal, i);
      expect(n.length()).toBeCloseTo(1, 5);
      expect(p.dot(n)).toBeGreaterThan(0);
      expect(uv.getX(i)).toBeCloseTo(0.25);
    }
    // The glowing box reads the bright half of the mask.
    for (let i = 36; i < 72; i++) expect(uv.getX(i)).toBeCloseTo(0.75);
    // The strut is a closed solid: its normals point away from its axis.
    const a = new THREE.Vector3(0, 0, 0);
    const axis = new THREE.Vector3(0, 2, 1).normalize();
    let outward = 0;
    for (let i = 72; i < position.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(position, i).sub(a);
      const radial = p.clone().addScaledVector(axis, -p.dot(axis));
      const n = new THREE.Vector3().fromBufferAttribute(normal, i);
      if (Math.abs(n.dot(axis)) < 0.9 && radial.dot(n) > 0) outward++;
      if (Math.abs(n.dot(axis)) >= 0.9) outward++;
    }
    expect(outward).toBe(position.count - 72);
    expect(geometry.boundingSphere).not.toBeNull();
  });

  it('shares one mask texture and makes materials that take an accent', () => {
    expect(glowMask()).toBe(glowMask());
    const chassis = makeChassisMaterial(0xff2a6d, 1.5);
    expect(chassis.vertexColors).toBe(true);
    expect(chassis.emissiveMap).toBe(glowMask());
    expect(chassis.emissive.getHex()).toBe(0xff2a6d);
    expect(chassis.emissiveIntensity).toBe(1.5);
    const glow = makeGlowMaterial(0xff2a6d, 3);
    expect(glow.type).toBe('MeshBasicMaterial');
    expect(glow.color.r).toBeGreaterThan(1);
    setGlow(glow, 0x00ff00, 2);
    expect(glow.color.g).toBeCloseTo(2);
    expect(glow.color.r).toBeCloseTo(0);
    setGlowMix(glow, 0x000000, 0xffffff, 0.5, 4);
    expect(glow.color.r).toBeGreaterThan(0.5);
    expect(glow.color.r).toBeCloseTo(glow.color.b);
  });
});
