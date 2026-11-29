import { describe, expect, it } from 'vitest';
import { GOVERNOR, ResolutionGovernor } from './governor';

/** Feed `seconds` of frames at `fps`; returns every scale change as [time, scale]. */
function feed(gov: ResolutionGovernor, fps: number, seconds: number, enabled = true, start = 0): [number, number][] {
  const changes: [number, number][] = [];
  const dt = 1 / fps;
  for (let t = 0; t < seconds; t += dt) {
    if (gov.update(dt, enabled)) changes.push([start + t + dt, gov.scale]);
  }
  return changes;
}

describe('ResolutionGovernor', () => {
  it('is pinned to 1 while off (test mode, setting off)', () => {
    const gov = new ResolutionGovernor();
    expect(feed(gov, 20, 10, false)).toEqual([]);
    expect(gov.scale).toBe(1);
  });

  it('returns to 1 at once when it is switched off', () => {
    const gov = new ResolutionGovernor();
    feed(gov, 30, 8);
    expect(gov.scale).toBeLessThan(1);
    expect(gov.update(1 / 30, false)).toBe(true);
    expect(gov.scale).toBe(1);
    expect(gov.update(1 / 30, false)).toBe(false);
  });

  it('measures nothing for 2 s after a disturbance', () => {
    const gov = new ResolutionGovernor();
    expect(feed(gov, 20, GOVERNOR.SETTLE_SECONDS - 0.05)).toEqual([]);
    feed(gov, 20, 3);
    const scale = gov.scale;
    expect(scale).toBeLessThan(1);
    gov.disturb();
    expect(feed(gov, 20, GOVERNOR.SETTLE_SECONDS - 0.05)).toEqual([]);
    expect(gov.scale).toBe(scale);
  });

  it('steps down below 52 fps: at most 0.1 per step, at least 1 s apart, never below 0.5', () => {
    const gov = new ResolutionGovernor();
    const changes = feed(gov, 30, 40);
    expect(changes.length).toBeGreaterThan(3);
    let prevScale = 1;
    let prevTime = -Infinity;
    for (const [time, scale] of changes) {
      expect(prevScale - scale).toBeGreaterThan(0);
      expect(prevScale - scale).toBeLessThanOrEqual(0.1 + 1e-9);
      expect(time - prevTime).toBeGreaterThanOrEqual(1 - 1e-6);
      expect(scale).toBeGreaterThanOrEqual(0.5);
      prevScale = scale;
      prevTime = time;
    }
    expect(gov.scale).toBe(GOVERNOR.MIN_SCALE);
  });

  it('takes small steps just below the target and big ones far below', () => {
    const slow = new ResolutionGovernor();
    const first = feed(slow, 50, 3.5)[0] as [number, number];
    expect(first[1]).toBeCloseTo(0.95, 6);
    const crawling = new ResolutionGovernor();
    const panic = feed(crawling, 20, 3.5)[0] as [number, number];
    expect(panic[1]).toBeCloseTo(0.9, 6);
  });

  it('holds between 52 and 58 fps', () => {
    const gov = new ResolutionGovernor();
    feed(gov, 30, 6);
    // The window that straddles the change of frame rate still belongs to the slow phase.
    feed(gov, 55, 1.5);
    const scale = gov.scale;
    expect(scale).toBeLessThan(1);
    expect(feed(gov, 55, 30)).toEqual([]);
    expect(gov.scale).toBe(scale);
  });

  it('never leaves 1 at a healthy frame rate', () => {
    const gov = new ResolutionGovernor();
    expect(feed(gov, 60, 20)).toEqual([]);
    expect(feed(gov, 144, 20)).toEqual([]);
    expect(gov.scale).toBe(1);
  });

  it('climbs back above 58 fps in steps of at most 0.1, at least 1 s apart', () => {
    const gov = new ResolutionGovernor();
    feed(gov, 25, 12);
    expect(gov.scale).toBe(0.5);
    const changes = feed(gov, 60, 200);
    let prevScale = 0.5;
    let prevTime = -Infinity;
    for (const [time, scale] of changes) {
      expect(scale - prevScale).toBeGreaterThan(0);
      expect(scale - prevScale).toBeLessThanOrEqual(0.1 + 1e-9);
      expect(time - prevTime).toBeGreaterThanOrEqual(1 - 1e-6);
      prevScale = scale;
      prevTime = time;
    }
    expect(gov.scale).toBe(1);
  });

  it('ignores hitches of 0.1 s and longer, and dt 0', () => {
    const gov = new ResolutionGovernor();
    feed(gov, 60, 3);
    // Hitches, also a few in a row, between stretches of healthy frames.
    for (let i = 0; i < 200; i++) {
      for (let h = 0; h < GOVERNOR.SUSTAINED_HITCH_FRAMES - 1; h++) expect(gov.update(0.1, true)).toBe(false);
      expect(gov.update(0, true)).toBe(false);
      expect(gov.update(Number.NaN, true)).toBe(false);
      expect(feed(gov, 60, 0.3)).toEqual([]);
    }
    expect(gov.scale).toBe(1);
  });

  it('takes an unbroken run of 0.1 s frames for what it is: a machine below 10 fps', () => {
    const gov = new ResolutionGovernor();
    // Core clamps realDt to 0.1 s: this is all the governor ever sees of a machine at 3 fps.
    const changes = feed(gov, 10, 12);
    expect(changes.length).toBe(5);
    let prevScale = 1;
    let prevTime = -Infinity;
    for (const [time, scale] of changes) {
      expect(prevScale - scale).toBeCloseTo(0.1, 6);
      expect(time - prevTime).toBeGreaterThanOrEqual(1 - 1e-6);
      prevScale = scale;
      prevTime = time;
    }
    expect(gov.scale).toBe(GOVERNOR.MIN_SCALE);
    // Nothing happens before the settling time and the run of slow frames are over.
    expect((changes[0] as [number, number])[0]).toBeGreaterThan(GOVERNOR.SETTLE_SECONDS + 1);
  });

  it('starts counting a run of slow frames afresh after a disturbance', () => {
    const gov = new ResolutionGovernor();
    feed(gov, 60, 3);
    for (let i = 0; i < GOVERNOR.SUSTAINED_HITCH_FRAMES - 1; i++) gov.update(0.1, true);
    gov.disturb();
    // The settling time swallows the slow frames of a mode change (compiles, uploads) ...
    expect(feed(gov, 10, GOVERNOR.SETTLE_SECONDS - 0.05)).toEqual([]);
    // ... and the few that follow are hitches again, not a frame rate.
    for (let i = 0; i < GOVERNOR.SUSTAINED_HITCH_FRAMES - 1; i++) expect(gov.update(0.1, true)).toBe(false);
    expect(feed(gov, 60, 5)).toEqual([]);
    expect(gov.scale).toBe(1);
  });

  it('does not bounce between two scales when the higher one is too expensive', () => {
    const gov = new ResolutionGovernor();
    // A machine that holds 60 fps up to scale 0.8 and drops to 45 above it.
    let time = 0;
    let downSteps = 0;
    let prev = gov.scale;
    while (time < 120) {
      const fps = gov.scale > 0.8 + 1e-9 ? 45 : 60;
      const dt = 1 / fps;
      gov.update(dt, true);
      time += dt;
      if (gov.scale < prev) downSteps++;
      prev = gov.scale;
    }
    // Without the back-off this would step down about every other second (~50 times).
    expect(downSteps).toBeLessThan(12);
    expect(gov.scale).toBeGreaterThanOrEqual(0.8 - 1e-9);
  });

  it('climbs straight back after a heavy moment, but waits longer and longer for a scale that keeps failing', () => {
    // A fight drags the frame rate down for a few seconds, then it is over.
    const gov = new ResolutionGovernor();
    feed(gov, 60, 3);
    feed(gov, 30, 6);
    expect(gov.scale).toBeLessThanOrEqual(0.7);
    feed(gov, 60, 22);
    expect(gov.scale).toBe(1);

    // A machine that can never hold more than 0.8: the gap between two attempts at 0.85 grows.
    const weak = new ResolutionGovernor();
    const attempts: number[] = [];
    let time = 0;
    let prev = weak.scale;
    while (time < 400) {
      const dt = 1 / (weak.scale > 0.8 + 1e-9 ? 45 : 60);
      weak.update(dt, true);
      time += dt;
      if (weak.scale > prev && weak.scale > 0.8 + 1e-9) attempts.push(time);
      prev = weak.scale;
    }
    expect(attempts.length).toBeGreaterThanOrEqual(4);
    const gaps = attempts.slice(1).map((t, i) => t - (attempts[i] as number));
    for (let i = 1; i < gaps.length; i++) expect(gaps[i] as number).toBeGreaterThanOrEqual((gaps[i - 1] as number) - 1e-6);
    expect(gaps[gaps.length - 1] as number).toBeGreaterThan(GOVERNOR.RETRY_MAX_SECONDS);
    expect(gaps[gaps.length - 1] as number).toBeLessThan(GOVERNOR.RETRY_MAX_SECONDS + 5);
  });

  it('keeps the scale on the 0.05 grid', () => {
    const gov = new ResolutionGovernor();
    for (const fps of [50, 30, 60, 45, 61, 20, 70]) {
      feed(gov, fps, 7);
      expect(Math.abs(gov.scale * 20 - Math.round(gov.scale * 20))).toBeLessThan(1e-9);
      expect(gov.scale).toBeGreaterThanOrEqual(0.5);
      expect(gov.scale).toBeLessThanOrEqual(1);
    }
  });
});
