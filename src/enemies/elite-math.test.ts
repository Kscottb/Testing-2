/**
 * The arithmetic of the elite kinds, without a manager: flight heights and the stitched burst of the
 * wasp, the lancer's tracking lag and beam test, the bulwark's shield pool, mortar ballistics and shock
 * front, the limb and gait helpers, and the mirrored-corner repair of the mesh builder.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { climbRate, fallSeconds, hoverHeight, stitchOffset } from './elite/flight';
import { Gait } from './elite/gait';
import { aimLimb, solveKnee } from './elite/limb';
import { beamHitsBody, trackPoint } from './elite/lock';
import { leadGround, lobVelocity } from './elite/mortar';
import { inShieldArc, makeShieldPool, regenShield, resetShield, soakShield } from './elite/shield';
import { shockFront, shockReaches, shockSweeps } from './elite/shock';
import { MeshBuilder } from './shared/build';

describe('wasp flight', () => {
  it('holds its own share of the hover band over the floor', () => {
    expect(hoverHeight(0, 0, 4, 9, 0)).toBeCloseTo(4);
    expect(hoverHeight(0, 0, 4, 9, 1)).toBeCloseTo(9);
    expect(hoverHeight(2, 2, 4, 9, 0.5)).toBeCloseTo(8.5);
    // A share outside 0..1 does not leave the band.
    expect(hoverHeight(0, 0, 4, 9, 7)).toBeCloseTo(9);
    expect(hoverHeight(0, 0, 4, 9, -3)).toBeCloseTo(4);
  });

  it('rises for a target that stands high, but never out of the band over its own floor', () => {
    // The target is 3 m up: a low flyer climbs to look down at it.
    expect(hoverHeight(0, 3, 4, 9, 0)).toBeCloseTo(7);
    // A target on a tower does not pull it out of its band.
    expect(hoverHeight(0, 30, 4, 9, 0)).toBeCloseTo(9);
    // A target below changes nothing.
    expect(hoverHeight(5, 0, 4, 9, 0.2)).toBeCloseTo(5 + 5);
  });

  it('climbs in proportion to its error, limited to its rate', () => {
    expect(climbRate(5, 6, 2, 10)).toBeCloseTo(2);
    expect(climbRate(5, 4, 2, 10)).toBeCloseTo(-2);
    expect(climbRate(0, 50, 2, 6)).toBe(6);
    expect(climbRate(50, 0, 2, 6)).toBe(-6);
    expect(climbRate(3, 3, 2, 6)).toBeCloseTo(0);
  });

  it('walks a burst from short of the target to a little past it', () => {
    const offsets = Array.from({ length: 6 }, (_, i) => stitchOffset(i, 6, 5));
    expect(offsets[0]).toBeCloseTo(-3.5);
    expect(offsets[5]).toBeCloseTo(1.5);
    for (let i = 1; i < offsets.length; i++) expect(offsets[i]! - offsets[i - 1]!).toBeCloseTo(1);
    // A single bolt goes at the target; indices outside the burst are clamped.
    expect(stitchOffset(0, 1, 5)).toBe(0);
    expect(stitchOffset(99, 6, 5)).toBeCloseTo(1.5);
    expect(stitchOffset(-4, 6, 5)).toBeCloseTo(-3.5);
  });

  it('knows how long a wreck falls', () => {
    // From rest: h = g t^2 / 2.
    expect(fallSeconds(7.5, 0, 15)).toBeCloseTo(1);
    // Thrown upward it takes longer, thrown down shorter.
    expect(fallSeconds(7.5, 3, 15)).toBeGreaterThan(1);
    expect(fallSeconds(7.5, -3, 15)).toBeLessThan(1);
    // The closed form agrees with the integration.
    const t = fallSeconds(6, 2, 15);
    expect(6 + 2 * t - 7.5 * t * t).toBeCloseTo(0, 6);
    expect(fallSeconds(-2, 0, 15)).toBe(0);
    expect(fallSeconds(5, 0, 0)).toBe(0);
  });
});

describe('lancer lock', () => {
  it('tracks with a lag: a steady mover is trailed by speed x lag', () => {
    const point = new THREE.Vector3();
    const target = new THREE.Vector3();
    const speed = 7;
    const lag = 0.1;
    const dt = 1 / 240;
    for (let i = 0; i < 240 * 3; i++) {
      target.x += speed * dt;
      trackPoint(point, target, lag, dt);
    }
    expect(target.x - point.x).toBeGreaterThan(speed * lag * 0.9);
    expect(target.x - point.x).toBeLessThan(speed * lag * 1.1);
    // A target that stands still is found exactly; no lag means no trail at all.
    for (let i = 0; i < 240; i++) trackPoint(point, target, lag, dt);
    expect(point.distanceTo(target)).toBeLessThan(1e-3);
    target.set(4, 1, -2);
    trackPoint(point, target, 0, dt);
    expect(point.distanceTo(target)).toBe(0);
    // A frozen clock moves nothing.
    target.set(9, 9, 9);
    trackPoint(point, target, lag, 0);
    expect(point.x).toBe(4);
  });

  const origin = new THREE.Vector3(20, 1.7, 0);
  const toward = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z).sub(origin).normalize();

  it('strikes a body the beam passes through, at the distance of its closest approach', () => {
    const feet = new THREE.Vector3(0, 0, 0);
    const at = beamHitsBody(origin, toward(0, 0.9, 0), 90, feet, 1.8, 0.7);
    expect(at).toBeGreaterThan(19.9);
    expect(at).toBeLessThan(20.1);
    // Head and shins count as much as the middle.
    expect(beamHitsBody(origin, toward(0, 1.75, 0), 90, feet, 1.8, 0.7)).toBeGreaterThan(0);
    expect(beamHitsBody(origin, toward(0, 0.05, 0), 90, feet, 1.8, 0.7)).toBeGreaterThan(0);
  });

  it('misses a body that has stepped off the line', () => {
    const dir = toward(0, 0.9, 0);
    expect(beamHitsBody(origin, dir, 90, new THREE.Vector3(0, 0, 0.65), 1.8, 0.7)).toBeGreaterThan(0);
    expect(beamHitsBody(origin, dir, 90, new THREE.Vector3(0, 0, 0.75), 1.8, 0.7)).toBe(-1);
    expect(beamHitsBody(origin, dir, 90, new THREE.Vector3(0, 0, -2.5), 1.8, 0.7)).toBe(-1);
    // Jumped clear over it (the line passes below the feet by more than the radius).
    expect(beamHitsBody(origin, dir, 90, new THREE.Vector3(0, 1.8, 0), 1.8, 0.7)).toBe(-1);
    // Crouched under a line that goes over the head by more than the radius.
    expect(beamHitsBody(origin, toward(0, 2.7, 0), 90, new THREE.Vector3(0, 0, 0), 1.8, 0.7)).toBe(-1);
  });

  it('does not strike a body behind cover or behind the lens', () => {
    const dir = toward(0, 0.9, 0);
    const feet = new THREE.Vector3(0, 0, 0);
    // The world stops the beam 15 m out: the body 20 m out is behind it.
    expect(beamHitsBody(origin, dir, 15, feet, 1.8, 0.7)).toBe(-1);
    // A wall right behind the body does not save it.
    expect(beamHitsBody(origin, dir, 20.5, feet, 1.8, 0.7)).toBeGreaterThan(0);
    // The body is on the far side of the lens: the beam leads away from it.
    expect(beamHitsBody(origin, dir, 90, new THREE.Vector3(40, 0, 0), 1.8, 0.7)).toBe(-1);
    // Degenerate input never strikes.
    expect(beamHitsBody(origin, dir, 0, feet, 1.8, 0.7)).toBe(-1);
    expect(beamHitsBody(origin, dir, 90, feet, 0, 0.7)).toBe(-1);
  });

  it('handles a beam that points straight down', () => {
    const above = new THREE.Vector3(0.2, 9, 0);
    const down = new THREE.Vector3(0, -1, 0);
    expect(beamHitsBody(above, down, 90, new THREE.Vector3(0, 0, 0), 1.8, 0.7)).toBeGreaterThanOrEqual(0);
    expect(beamHitsBody(above, down, 90, new THREE.Vector3(3, 0, 0), 1.8, 0.7)).toBe(-1);
  });
});

describe('bulwark shield pool', () => {
  it('covers the arc in front of a machine and nothing else', () => {
    // Yaw 0 faces -Z; yaw pi/2 faces -X.
    expect(inShieldArc(0, 0, -1, 1.05)).toBe(true);
    expect(inShieldArc(0, 0, 1, 1.05)).toBe(false);
    expect(inShieldArc(Math.PI / 2, -1, 0, 1.05)).toBe(true);
    expect(inShieldArc(Math.PI / 2, 1, 0, 1.05)).toBe(false);
    // The edge: 1.05 rad either side of straight ahead.
    const at = (angle: number): boolean => inShieldArc(0, Math.sin(angle), -Math.cos(angle), 1.05);
    expect(at(1.0)).toBe(true);
    expect(at(-1.0)).toBe(true);
    expect(at(1.1)).toBe(false);
    expect(at(-1.1)).toBe(false);
    expect(at(Math.PI / 2)).toBe(false);
    // The distance of the source does not matter; a hit without direction is never covered.
    expect(inShieldArc(0, 0, -40, 1.05)).toBe(true);
    expect(inShieldArc(0, 0, 0, 1.05)).toBe(false);
  });

  it('soaks hits until it is empty and breaks on the hit that empties it', () => {
    const pool = resetShield(makeShieldPool(), 250);
    expect(pool).toMatchObject({ hp: 250, max: 250, up: true });
    expect(soakShield(pool, 100)).toBe(100);
    expect(pool).toMatchObject({ hp: 150, up: true });
    // More than is left: the shield takes what it has and breaks; the rest went through.
    expect(soakShield(pool, 400)).toBe(150);
    expect(pool).toMatchObject({ hp: 0, up: false });
    // A broken shield soaks nothing.
    expect(soakShield(pool, 50)).toBe(0);
    // Nonsense amounts are ignored.
    resetShield(pool, 250);
    expect(soakShield(pool, 0)).toBe(0);
    expect(soakShield(pool, -5)).toBe(0);
    expect(soakShield(pool, Number.NaN)).toBe(0);
    expect(soakShield(pool, Number.POSITIVE_INFINITY)).toBe(0);
    expect(pool).toMatchObject({ hp: 250, up: true });
    // A machine without a shield has none.
    expect(resetShield(makeShieldPool(), 0).up).toBe(false);
  });

  it('recharges after a quiet delay, and a hit starts the delay again', () => {
    const pool = resetShield(makeShieldPool(), 250);
    soakShield(pool, 100);
    const dt = 1 / 60;
    for (let t = 0; t < 4.9; t += dt) expect(regenShield(pool, dt, 5, 45, 0.4)).toBe(false);
    expect(pool.hp).toBe(150);
    for (let t = 0; t < 1.1; t += dt) regenShield(pool, dt, 5, 45, 0.4);
    expect(pool.hp).toBeGreaterThan(150 + 45 * 0.9);
    expect(pool.hp).toBeLessThan(150 + 45 * 1.2);
    const before = pool.hp;
    soakShield(pool, 10);
    for (let t = 0; t < 3; t += dt) regenShield(pool, dt, 5, 45, 0.4);
    expect(pool.hp).toBeCloseTo(before - 10);
    // It never overfills, and a frozen clock recharges nothing.
    for (let t = 0; t < 20; t += dt) regenShield(pool, dt, 5, 45, 0.4);
    expect(pool.hp).toBe(250);
    soakShield(pool, 50);
    for (let i = 0; i < 1000; i++) regenShield(pool, 0, 5, 45, 0.4);
    expect(pool.hp).toBe(200);
  });

  it('stays offline after a break until it holds its restore share, and says so once', () => {
    const pool = resetShield(makeShieldPool(), 250);
    soakShield(pool, 250);
    expect(pool.up).toBe(false);
    const dt = 1 / 60;
    let cameBack = 0;
    let at = 0;
    for (let t = 0; t < 12; t += dt) {
      if (regenShield(pool, dt, 5, 45, 0.4)) {
        cameBack++;
        at = t;
        expect(pool.hp).toBeGreaterThanOrEqual(100);
        expect(pool.hp).toBeLessThan(102);
      }
      if (t < 5) expect(pool.up).toBe(false);
    }
    expect(cameBack).toBe(1);
    // 5 s of delay plus 100 points at 45 per second.
    expect(at).toBeGreaterThan(5 + 100 / 45 - 0.1);
    expect(at).toBeLessThan(5 + 100 / 45 + 0.1);
    expect(pool.up).toBe(true);
  });
});

describe('bulwark mortar', () => {
  it('lobs a shell that arrives exactly after its flight time', () => {
    const from = new THREE.Vector3(3, 2.9, -1);
    const to = new THREE.Vector3(-11, 0.5, 6);
    for (const gravity of [22, 9]) {
      const v = lobVelocity(from, to, 1.4, gravity, new THREE.Vector3());
      // Integrate the flight the way combat does (semi-implicit, small steps).
      const p = from.clone();
      const vel = v.clone();
      const dt = 1 / 2000;
      for (let i = 0; i < 2800; i++) {
        vel.y -= gravity * dt;
        p.addScaledVector(vel, dt);
      }
      expect(p.x).toBeCloseTo(to.x, 2);
      expect(p.z).toBeCloseTo(to.z, 2);
      expect(Math.abs(p.y - to.y)).toBeLessThan(0.03);
      // A steeper gravity means a higher arc for the same flight time.
      expect(v.y).toBeCloseTo((to.y - from.y) / 1.4 + 0.5 * gravity * 1.4);
    }
    // A flight time of zero does not divide by zero.
    const v = lobVelocity(from, to, 0, 22, new THREE.Vector3());
    expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
  });

  it('leads a moving target along the ground only', () => {
    const position = new THREE.Vector3(2, 0.5, -3);
    const velocity = new THREE.Vector3(6, 4, -2);
    const out = new THREE.Vector3();
    expect(leadGround(position, velocity, 1.4, 1, out)).toBe(out);
    expect(out.x).toBeCloseTo(2 + 6 * 1.4);
    expect(out.z).toBeCloseTo(-3 - 2 * 1.4);
    // A jump is not chased.
    expect(out.y).toBe(0.5);
    leadGround(position, velocity, 1.4, 0, out);
    expect(out.x).toBe(2);
    expect(out.z).toBe(-3);
    leadGround(position, velocity, 1.4, 0.85, out);
    expect(out.x).toBeCloseTo(2 + 6 * 1.4 * 0.85);
  });
});

describe('bulwark shock front', () => {
  it('grows from under the foot at its speed and stops at its radius', () => {
    expect(shockFront(0, 1.4, 13, 6.5)).toBeCloseTo(1.4);
    expect(shockFront(0.2, 1.4, 13, 6.5)).toBeCloseTo(4);
    expect(shockFront(2, 1.4, 13, 6.5)).toBe(6.5);
    expect(shockFront(-1, 1.4, 13, 6.5)).toBeCloseTo(1.4);
  });

  it('catches what the front sweeps over in a step, once it gets there', () => {
    // A body 4 m out, 0.35 m wide: not yet, now, not any more.
    expect(shockSweeps(1.4, 3.0, 4, 0.35)).toBe(false);
    expect(shockSweeps(3.0, 3.7, 4, 0.35)).toBe(true);
    expect(shockSweeps(3.7, 4.2, 4, 0.35)).toBe(true);
    expect(shockSweeps(4.4, 5.0, 4, 0.35)).toBe(false);
    // A long step cannot jump over it.
    expect(shockSweeps(1.4, 6.5, 4, 0.35)).toBe(true);
  });

  it('is jumped over, and does not reach down a ledge', () => {
    expect(shockReaches(0, 0, 0.7)).toBe(true);
    expect(shockReaches(0, 0.69, 0.7)).toBe(true);
    expect(shockReaches(0, 0.9, 0.7)).toBe(false);
    expect(shockReaches(3, 2.5, 0.7)).toBe(true);
    expect(shockReaches(3, 0, 0.7)).toBe(false);
  });
});

describe('limbs', () => {
  it('finds the knee of a two-segment leg, bent the way it is told', () => {
    const hip = new THREE.Vector3(0.5, 1.5, 0);
    const foot = new THREE.Vector3(0.6, 0.2, -0.1);
    const back = new THREE.Vector3(0, 0, 1);
    const knee = solveKnee(hip, foot, back, 0.95, 0.95, new THREE.Vector3());
    expect(knee.distanceTo(hip)).toBeCloseTo(0.95, 4);
    expect(knee.distanceTo(foot)).toBeCloseTo(0.95, 4);
    expect(knee.z).toBeGreaterThan(0.3);
    // Bent the other way it is the mirror image.
    const forward = solveKnee(hip, foot, new THREE.Vector3(0, 0, -1), 0.95, 0.95, new THREE.Vector3());
    expect(forward.z).toBeLessThan(-0.3);
    // Out of reach: a straight leg toward the foot. Too close: still a valid knee.
    const far = solveKnee(hip, new THREE.Vector3(0.5, -3, 0), back, 0.95, 0.95, new THREE.Vector3());
    expect(far.distanceTo(hip)).toBeCloseTo(0.95, 2);
    expect(far.y).toBeLessThan(hip.y - 0.9);
    const near = solveKnee(hip, hip, back, 0.95, 0.95, new THREE.Vector3());
    expect(near.distanceTo(hip)).toBeCloseTo(0.95, 4);
    for (const k of [knee, forward, far, near]) expect(Number.isFinite(k.x + k.y + k.z)).toBe(true);
  });

  it('hangs a segment between two points with its front where it is told', () => {
    const part = new THREE.Object3D();
    const from = new THREE.Vector3(1, 2, 3);
    const to = new THREE.Vector3(1, 0.5, 4);
    aimLimb(part, from, to, new THREE.Vector3(0, 0, -1));
    expect(part.position.distanceTo(from)).toBe(0);
    // The segment is modelled along -Y: that axis now points at `to`.
    const down = new THREE.Vector3(0, -1, 0).applyQuaternion(part.quaternion);
    expect(down.distanceTo(to.clone().sub(from).normalize())).toBeLessThan(1e-6);
    // Its front (+Z) leans toward the asked direction, as far as the segment allows.
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(part.quaternion);
    expect(front.z).toBeLessThan(0);
    expect(front.dot(down)).toBeCloseTo(0, 6);
    // Without a length it keeps its size; with one it is stretched to reach.
    expect(part.scale.y).toBe(1);
    aimLimb(part, from, to, new THREE.Vector3(0, 0, -1), 1.2);
    expect(part.scale.y).toBeCloseTo(from.distanceTo(to) / 1.2);
    // A front that runs along the limb, and two points on top of each other, still give a rotation.
    aimLimb(part, from, to, to.clone().sub(from));
    expect(Number.isFinite(part.quaternion.x + part.quaternion.w)).toBe(true);
    expect(part.quaternion.length()).toBeCloseTo(1);
    aimLimb(part, from, from, new THREE.Vector3(0, 0, -1));
    expect(part.quaternion.length()).toBeCloseTo(1);
  });
});

describe('gait', () => {
  const walk = (gait: Gait, body: THREE.Vector3, velocity: THREE.Vector3, seconds: number, each?: () => void): void => {
    const dt = 1 / 120;
    for (let t = 0; t < seconds; t += dt) {
      body.addScaledVector(velocity, dt);
      gait.rests[0]!.set(body.x - 0.6, 0, body.z);
      gait.rests[1]!.set(body.x + 0.6, 0, body.z);
      gait.dt = dt;
      gait.update(velocity);
      each?.();
    }
  };

  it('keeps planted feet where they stand and steps with one foot at a time', () => {
    const gait = new Gait(2);
    gait.threshold = 0.5;
    gait.stepSeconds = 0.3;
    gait.lift = 0.4;
    gait.lead = 0.3;
    const body = new THREE.Vector3();
    const still = new THREE.Vector3();
    gait.rests[0]!.set(-0.6, 0, 0);
    gait.rests[1]!.set(0.6, 0, 0);
    gait.plant();
    walk(gait, body, still, 1);
    expect(gait.feet[0]!.at.x).toBe(-0.6);
    expect(gait.feet[1]!.at.x).toBe(0.6);
    expect(gait.moving).toBe(-1);

    // The body walks off along -Z at 2 m/s.
    const velocity = new THREE.Vector3(0, 0, -2);
    const landings: number[] = [];
    let highest = 0;
    let planted = [gait.feet[0]!.at.clone(), gait.feet[1]!.at.clone()];
    walk(gait, body, velocity, 4, () => {
      // Never both feet in the air: the one that is not moving has not moved at all.
      for (let i = 0; i < 2; i++) {
        const foot = gait.feet[i]!;
        if (gait.moving !== i && gait.landed !== i) expect(foot.at.distanceTo(planted[i]!)).toBe(0);
        if (gait.landed === i) planted[i] = foot.at.clone();
        if (gait.moving !== i) expect(foot.at.y).toBe(0);
        highest = Math.max(highest, foot.at.y);
      }
      if (gait.landed >= 0) landings.push(gait.landed);
    });
    // It strode: the feet took turns, lifted, and kept up with the body.
    expect(landings.length).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < landings.length; i++) expect(landings[i]).not.toBe(landings[i - 1]);
    expect(highest).toBeGreaterThan(0.3);
    expect(highest).toBeLessThanOrEqual(0.4 + 1e-9);
    for (const foot of gait.feet) expect(Math.abs(foot.at.z - body.z)).toBeLessThan(1.5);
  });

  it('puts a foot down ahead of its rest point, by the lead of the movement', () => {
    const gait = new Gait(2);
    gait.threshold = 0.2;
    gait.stepSeconds = 0.25;
    gait.lead = 0.3;
    const body = new THREE.Vector3();
    gait.rests[0]!.set(-0.6, 0, 0);
    gait.rests[1]!.set(0.6, 0, 0);
    gait.plant();
    const velocity = new THREE.Vector3(1.5, 0, 0);
    let checked = false;
    walk(gait, body, velocity, 1.2, () => {
      if (gait.moving >= 0 && !checked) {
        const foot = gait.feet[gait.moving]!;
        // Where the rest point was when it lifted off, plus 0.3 s of the body's movement.
        expect(foot.to.x - gait.rests[gait.moving]!.x).toBeCloseTo(1.5 * 0.3, 1);
        checked = true;
      }
    });
    expect(checked).toBe(true);
  });
});

describe('mesh builder', () => {
  /** Smallest dot product of a triangle's normal with the direction from the solid's centre to it. */
  const outwardness = (geometry: THREE.BufferGeometry): number => {
    const pos = geometry.getAttribute('position');
    const index = geometry.getIndex();
    const count = index ? index.count : pos.count;
    const at = (i: number): THREE.Vector3 => new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(i) : i);
    geometry.computeBoundingBox();
    const centre = geometry.boundingBox!.getCenter(new THREE.Vector3());
    let worst = Infinity;
    for (let i = 0; i < count; i += 3) {
      const a = at(i);
      const b = at(i + 1);
      const c = at(i + 2);
      const normal = b.clone().sub(a).cross(c.clone().sub(a));
      const out = a.clone().add(b).add(c).multiplyScalar(1 / 3).sub(centre);
      worst = Math.min(worst, normal.normalize().dot(out.normalize()));
    }
    return worst;
  };
  const corners = (s: number): number[] => [
    s * 0.2, 0, -0.3, s * 0.6, 0, -0.3, s * 0.6, 0, 0.3, s * 0.2, 0, 0.3,
    s * 0.2, 0.5, -0.3, s * 0.6, 0.5, -0.3, s * 0.6, 0.5, 0.3, s * 0.2, 0.5, 0.3,
  ];

  it('builds a hexa whose corners were listed mirrored with its faces still outward', () => {
    for (const s of [1, -1]) {
      const b = new MeshBuilder();
      b.hexa(corners(s), 0x808080);
      const geometry = b.build();
      expect(geometry.getAttribute('position').count).toBeGreaterThanOrEqual(24);
      // Every face of the box looks away from its centre, whichever way the corners ran.
      expect(outwardness(geometry), `mirror ${s}`).toBeGreaterThan(0.3);
    }
  });
});
