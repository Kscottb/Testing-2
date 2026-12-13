import { describe, expect, it } from 'vitest';
import { makeModifiers } from '../core/make';
import { falloff } from '../core/math';
import { createRng } from '../core/rng';
import { WEAPONS } from '../data/weapons';
import { ShotLedger } from './accounting';
import { basisFor, pelletOffset, sampleCone, sphereInCone } from './aim';
import { RecoilPattern } from './recoil';
import { WeaponSlot } from './slots';
import type { ReloadCue } from './slots';
import { SpreadModel, stanceMultiplier } from './spread';
import { Trigger } from './trigger';
import type { TriggerFrame, TriggerHost } from './trigger';
import { MAGAZINE_RELOAD, PULL_CAPACITY, PULL_EXPIRY_SECONDS, RECOIL, ROUND_RELOAD } from './tuning';

interface Counter extends TriggerHost {
  shots: number;
  dries: number;
  starts: number;
  cancels: number;
  rounds: number;
  /** Elapsed time of every shot. */
  times: number[];
  now: number;
}

function counter(rounds = Infinity): Counter {
  const c: Counter = {
    shots: 0,
    dries: 0,
    starts: 0,
    cancels: 0,
    rounds,
    times: [],
    now: 0,
    hasRound: () => c.rounds > 0,
    shoot: () => {
      c.shots++;
      c.rounds--;
      c.times.push(c.now);
    },
    dry: () => {
      c.dries++;
    },
    chargeStart: () => {
      c.starts++;
    },
    chargeCancel: () => {
      c.cancels++;
    },
  };
  return c;
}

function frame(over: Partial<TriggerFrame>): TriggerFrame {
  return { mode: 'auto', interval: 60 / 720, chargeSeconds: 0.6, held: true, pressed: false, blocked: false, ...over };
}

/** Step a held trigger until at least `seconds` have passed. */
function hold(trigger: Trigger, f: TriggerFrame, host: Counter, seconds: number, dt: number): void {
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    host.now = t + dt;
    trigger.step(dt, f, host);
  }
}

describe('trigger', () => {
  it('releases exactly the shots the elapsed time holds, at any frame rate', () => {
    for (const dt of [1 / 30, 1 / 37, 1 / 60, 1 / 144, 1 / 240]) {
      const host = counter();
      hold(new Trigger(), frame({}), host, 5.04, dt);
      // 720 rpm: shots at 0, 1/12, 2/12 ... <= 5.04 s.
      expect(host.shots, `dt ${dt}`).toBe(61);
    }
  });

  it('fires several shots inside one long step and keeps the rhythm', () => {
    const host = counter();
    // Ten updates 0.1 s apart: the pull is seen by the first one, 0.9 s pass until the last.
    hold(new Trigger(), frame({ interval: 0.05 }), host, 1, 0.1);
    expect(host.shots).toBe(19);
  });

  it('never dumps more than four shots in one step', () => {
    const host = counter();
    const trigger = new Trigger();
    trigger.step(0, frame({ interval: 0.01 }), host);
    trigger.step(1, frame({ interval: 0.01 }), host);
    expect(host.shots).toBeLessThanOrEqual(8);
  });

  it('is safe with dt = 0', () => {
    const host = counter();
    const trigger = new Trigger();
    for (let i = 0; i < 5; i++) trigger.step(0, frame({}), host);
    expect(host.shots).toBe(1);
  });

  it('semi fires once per press and honours the cycle', () => {
    const host = counter();
    const trigger = new Trigger();
    const semi = frame({ mode: 'semi', interval: 0.8, pressed: true });
    trigger.step(1 / 60, semi, host);
    expect(host.shots).toBe(1);
    // Still "pressed" (buffered) and held: nothing more until the cycle is over.
    for (let i = 0; i < 30; i++) trigger.step(1 / 60, semi, host);
    expect(host.shots).toBe(1);
    for (let i = 0; i < 30; i++) trigger.step(1 / 60, frame({ mode: 'semi', interval: 0.8, pressed: false }), host);
    expect(host.shots).toBe(1);
    trigger.step(1 / 60, semi, host);
    expect(host.shots).toBe(2);
  });

  it('reports a dry pull instead of shooting when empty', () => {
    const host = counter(0);
    new Trigger().step(1 / 60, frame({ mode: 'semi', pressed: true }), host);
    expect(host.shots).toBe(0);
    expect(host.dries).toBe(1);
  });

  it('charge: the shot leaves by itself the moment the charge completes', () => {
    for (const dt of [1 / 30, 1 / 60, 1 / 144]) {
      const host = counter();
      const trigger = new Trigger();
      const f = frame({ mode: 'charge', interval: 60 / 70, chargeSeconds: 0.6 });
      hold(trigger, f, host, 0.6 - dt * 1.5, dt);
      expect(host.shots, `early dt ${dt}`).toBe(0);
      expect(trigger.charging).toBe(true);
      expect(trigger.charge).toBeGreaterThan(0.85);
      hold(trigger, f, host, dt * 3, dt);
      expect(host.shots, `dt ${dt}`).toBe(1);
      expect(host.starts).toBe(1);
      expect(host.cancels).toBe(0);
      expect(trigger.charge).toBe(0);
    }
  });

  it('charge: a held trigger cycles at interval + charge time whatever the frame rate', () => {
    for (const dt of [1 / 30, 1 / 60, 1 / 144]) {
      const host = counter();
      // Shots at 0.6, 0.6 + (0.857 + 0.6) = 2.057, 3.514, 4.971 s.
      hold(new Trigger(), frame({ mode: 'charge', interval: 60 / 70, chargeSeconds: 0.6 }), host, 5.2, dt);
      expect(host.shots, `dt ${dt}`).toBe(4);
      expect(host.times[1]! - host.times[0]!).toBeCloseTo(60 / 70 + 0.6, 1);
    }
  });

  it('charge: letting go cancels and keeps the round', () => {
    const host = counter(5);
    const trigger = new Trigger();
    const f = frame({ mode: 'charge', interval: 60 / 70, chargeSeconds: 0.6 });
    hold(trigger, f, host, 0.4, 1 / 60);
    trigger.step(1 / 60, { ...f, held: false }, host);
    expect(host.shots).toBe(0);
    expect(host.rounds).toBe(5);
    expect(host.cancels).toBe(1);
    expect(trigger.charge).toBe(0);
    expect(trigger.charging).toBe(false);
  });

  it('a blocked weapon drops its charge and fires nothing', () => {
    const host = counter();
    const trigger = new Trigger();
    const f = frame({ mode: 'charge', interval: 0.8, chargeSeconds: 0.6 });
    hold(trigger, f, host, 0.3, 1 / 60);
    hold(trigger, { ...f, blocked: true }, host, 1, 1 / 60);
    expect(host.shots).toBe(0);
    expect(host.cancels).toBe(1);
  });
});

describe('weapon slot', () => {
  const mods = (): ReturnType<typeof makeModifiers> => makeModifiers();
  const run = (slot: WeaponSlot, seconds: number, cues: ReloadCue[], dt = 1 / 60): void => {
    for (let t = 0; t < seconds - 1e-9; t += dt) slot.stepReload(dt, (cue) => cues.push(cue));
  };

  it('grant gives a full magazine and the start reserve; clear locks it again', () => {
    const slot = new WeaponSlot(WEAPONS.vector, mods());
    expect(slot.unlocked).toBe(false);
    slot.grant();
    expect([slot.unlocked, slot.mag, slot.reserve]).toEqual([true, WEAPONS.vector.magSize, WEAPONS.vector.reserveStart]);
    slot.clear();
    expect([slot.unlocked, slot.mag, slot.reserve, slot.reloading]).toEqual([false, 0, 0, false]);
  });

  it('magazine reload: stages in order, rounds arrive at the "in" stage', () => {
    const slot = new WeaponSlot(WEAPONS.vector, mods());
    slot.grant();
    slot.mag = 10;
    slot.reserve = 100;
    expect(slot.startReload()).toBe(true);
    const cues: ReloadCue[] = [];
    run(slot, WEAPONS.vector.reloadSeconds * (MAGAZINE_RELOAD.vector.in - 0.05), cues);
    expect(slot.mag).toBe(10);
    expect(cues).toEqual(['first']);
    run(slot, WEAPONS.vector.reloadSeconds * 0.1, cues);
    expect([slot.mag, slot.reserve]).toEqual([36, 74]);
    expect(slot.reloading).toBe(true);
    run(slot, WEAPONS.vector.reloadSeconds, cues);
    expect(cues).toEqual(['first', 'middle', 'loaded', 'last', 'done']);
    expect(slot.reloading).toBe(false);
    expect(slot.reloadProgress).toBe(0);
  });

  it('a reload cut short before the magazine is in changes nothing', () => {
    const slot = new WeaponSlot(WEAPONS.vector, mods());
    slot.grant();
    slot.mag = 3;
    slot.startReload();
    run(slot, WEAPONS.vector.reloadSeconds * 0.4, []);
    expect(slot.reloadProgress).toBeGreaterThan(0.3);
    expect(slot.stopReload()).toBe(true);
    expect([slot.mag, slot.reserve, slot.reloading]).toEqual([3, WEAPONS.vector.reserveStart, false]);
  });

  it('only takes what the reserve has, and refuses when there is nothing to do', () => {
    const slot = new WeaponSlot(WEAPONS.vector, mods());
    slot.grant();
    expect(slot.startReload()).toBe(false);
    slot.mag = 0;
    slot.reserve = 7;
    slot.startReload();
    run(slot, 2, []);
    expect([slot.mag, slot.reserve]).toEqual([7, 0]);
    expect(slot.startReload()).toBe(false);
  });

  it('shell-by-shell reload loads one round per shell time and keeps them when interrupted', () => {
    const per = WEAPONS.breaker.reloadSeconds;
    const slot = new WeaponSlot(WEAPONS.breaker, mods());
    slot.grant();
    slot.mag = 2;
    slot.startReload();
    expect(slot.estimateSeconds()).toBeCloseTo(per * (ROUND_RELOAD.open + 4 + ROUND_RELOAD.close), 5);
    const cues: ReloadCue[] = [];
    run(slot, per * (ROUND_RELOAD.open + 1 + ROUND_RELOAD.insertAt + 0.1), cues);
    expect(slot.mag).toBe(4);
    expect(slot.shellsLoaded).toBe(2);
    slot.stopReload();
    expect([slot.mag, slot.reserve]).toEqual([4, WEAPONS.breaker.reserveStart - 2]);
    slot.startReload();
    cues.length = 0;
    run(slot, 10, cues);
    expect(slot.mag).toBe(6);
    expect(cues).toEqual(['first', 'middle', 'loaded', 'middle', 'loaded', 'last', 'done']);
  });

  it('applies the magazine and reload-speed modifiers live', () => {
    const m = mods();
    const slot = new WeaponSlot(WEAPONS.vector, m);
    slot.grant();
    m.magSizeMul = 1.5;
    expect(slot.magSize).toBe(54);
    m.reloadSpeedMul = 2;
    slot.startReload();
    expect(slot.estimateSeconds()).toBeCloseTo(0.8, 5);
    run(slot, 0.85, []);
    expect([slot.mag, slot.reloading]).toEqual([54, false]);
  });

  it('addReserve clamps to the capacity and ignores locked slots', () => {
    const slot = new WeaponSlot(WEAPONS.hornet, mods());
    expect(slot.addReserve(5)).toBe(0);
    slot.grant();
    expect(slot.addReserve(1000)).toBe(WEAPONS.hornet.reserveMax - WEAPONS.hornet.reserveStart);
    expect(slot.addReserve(1)).toBe(0);
  });
});

describe('spread', () => {
  const def = WEAPONS.vector;
  const still = { ads: 0, speed: 0, airborne: false, crouched: false };

  it('blooms per shot up to the maximum and recovers at the table rate', () => {
    const spread = new SpreadModel();
    expect(spread.halfAngle(def)).toBeCloseTo(def.spreadMin, 8);
    spread.kick(def);
    expect(spread.halfAngle(def)).toBeCloseTo(def.spreadMin + def.spreadPerShot, 8);
    for (let i = 0; i < 50; i++) spread.kick(def);
    expect(spread.halfAngle(def)).toBeCloseTo(def.spreadMax, 8);
    spread.update(0.1, def, still);
    expect(spread.halfAngle(def)).toBeCloseTo(def.spreadMax - def.spreadRecovery * 0.1, 6);
    spread.update(5, def, still);
    expect(spread.halfAngle(def)).toBeCloseTo(def.spreadMin, 8);
  });

  it('widens when moving or airborne and tightens when crouched or aimed', () => {
    expect(stanceMultiplier(def, still)).toBe(1);
    expect(stanceMultiplier(def, { ...still, speed: 6.5 })).toBeCloseTo(def.spreadMoveMul, 6);
    expect(stanceMultiplier(def, { ...still, airborne: true })).toBeCloseTo(def.spreadAirMul, 6);
    expect(stanceMultiplier(def, { ...still, crouched: true })).toBeCloseTo(def.spreadCrouchMul, 6);
    expect(stanceMultiplier(def, { ...still, ads: 1 })).toBeCloseTo(def.spreadAdsMul, 6);
    expect(stanceMultiplier(WEAPONS.lance, { ...still, ads: 1 })).toBe(0);
    const spread = new SpreadModel();
    for (let i = 0; i < 120; i++) spread.update(1 / 60, def, { ...still, airborne: true });
    expect(spread.halfAngle(def)).toBeCloseTo(def.spreadMin * def.spreadAirMul, 5);
    spread.update(0, def, still);
    expect(Number.isFinite(spread.halfAngle(def))).toBe(true);
  });
});

describe('recoil pattern', () => {
  it('follows the pattern, restarts after a pause and is gentler when aimed', () => {
    const spec = { ...RECOIL.vector, jitter: 0 };
    const def = WEAPONS.vector;
    const recoil = new RecoilPattern();
    const rng = createRng(3);
    const out = { pitch: 0, yaw: 0 };
    const pitches: number[] = [];
    const yaws: number[] = [];
    for (let i = 0; i < 6; i++) {
      recoil.next(def, spec, 0, rng, out);
      pitches.push(out.pitch);
      yaws.push(out.yaw);
    }
    expect(pitches[0]).toBeCloseTo(def.recoilPitch * spec.climb[0]!, 8);
    expect(pitches[5]!).toBeLessThan(pitches[0]!);
    // The pattern walks right first: the player's yaw (positive = left) goes negative.
    expect(yaws[0]).toBeCloseTo(0, 8);
    expect(yaws[2]!).toBeLessThan(0);
    recoil.update(spec.resetSeconds + 0.01, spec);
    recoil.next(def, spec, 0, rng, out);
    expect(out.pitch).toBeCloseTo(pitches[0]!, 8);
    recoil.reset();
    recoil.next(def, spec, 1, rng, out);
    expect(out.pitch).toBeCloseTo(pitches[0]! * def.recoilAdsMul, 8);
  });

  it('never leaves the yaw amplitude of the table', () => {
    const recoil = new RecoilPattern();
    const rng = createRng(9);
    const out = { pitch: 0, yaw: 0 };
    for (let i = 0; i < 200; i++) {
      recoil.next(WEAPONS.vector, RECOIL.vector, 0, rng, out);
      expect(Math.abs(out.yaw)).toBeLessThanOrEqual(WEAPONS.vector.recoilYaw + 1e-9);
      expect(out.pitch).toBeGreaterThan(0);
    }
  });
});

describe('shot ledger', () => {
  it('settles instant pulls at once', () => {
    const ledger = new ShotLedger();
    ledger.settle(true);
    ledger.settle(false);
    expect([ledger.shotsFired, ledger.shotsHit]).toEqual([2, 1]);
  });

  it('projectile pulls are credited one per confirmation, oldest first, and expire', () => {
    const ledger = new ShotLedger();
    ledger.openPull('hornet', 0);
    ledger.openPull('hornet', 1);
    expect([ledger.shotsFired, ledger.shotsHit, ledger.openCount('hornet')]).toEqual([2, 0, 2]);
    expect(ledger.confirm('hornet', 2)).toBe(true);
    expect([ledger.shotsHit, ledger.openCount('hornet')]).toEqual([1, 1]);
    // The second pull (opened at 1 s) runs out at 11 s.
    ledger.update(PULL_EXPIRY_SECONDS + 1.01);
    expect(ledger.openCount('hornet')).toBe(0);
    expect(ledger.confirm('hornet', 12)).toBe(false);
    expect(ledger.shotsHit).toBe(1);
    expect(ledger.confirm('vector', 12)).toBe(false);
  });

  it('holds a bounded number of open pulls and resets to zero', () => {
    const ledger = new ShotLedger();
    for (let i = 0; i < PULL_CAPACITY + 5; i++) ledger.openPull('hornet', i * 0.01);
    expect(ledger.openCount('hornet')).toBe(PULL_CAPACITY);
    ledger.reset();
    expect([ledger.shotsFired, ledger.shotsHit, ledger.openCount('hornet')]).toEqual([0, 0, 0]);
  });
});

describe('aim maths', () => {
  const dir = { x: 0, y: 0, z: -1 };
  const right = { x: 0, y: 0, z: 0 };
  const up = { x: 0, y: 0, z: 0 };
  basisFor(dir, right, up);

  it('samples unit directions inside the cone', () => {
    const rng = createRng(5);
    const out = { x: 0, y: 0, z: 0 };
    const half = 0.05;
    for (let i = 0; i < 300; i++) {
      sampleCone(dir, right, up, half, rng, out);
      expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1, 6);
      expect(Math.acos(Math.min(1, -out.z))).toBeLessThanOrEqual(half + 1e-6);
    }
    sampleCone(dir, right, up, 0, rng, out);
    expect(out).toEqual({ x: 0, y: 0, z: -1 });
    const vertical = { x: 0, y: 1, z: 0 };
    basisFor(vertical, right, up);
    expect(Number.isFinite(right.x + right.y + right.z + up.x + up.y + up.z)).toBe(true);
    basisFor(dir, right, up);
  });

  it('spreads the pellets over the whole pattern', () => {
    const rng = createRng(6);
    const out = { radius: 0, phi: 0 };
    let far = 0;
    for (let i = 0; i < 9; i++) {
      pelletOffset(i, 9, rng, out);
      expect(out.radius).toBeGreaterThanOrEqual(0);
      expect(out.radius).toBeLessThanOrEqual(1);
      if (out.radius > 0.7) far++;
    }
    expect(far).toBeGreaterThanOrEqual(4);
  });

  it('tests a sphere against the melee cone', () => {
    const cone = 0.66;
    expect(sphereInCone(0, 0, -2, 0.5, dir, cone, 2.4)).toBe(true);
    expect(sphereInCone(0, 0, -3.2, 0.5, dir, cone, 2.4)).toBe(false);
    expect(sphereInCone(0, 0, 2, 0.5, dir, cone, 2.4)).toBe(false);
    expect(sphereInCone(2, 0, -1, 0.3, dir, cone, 2.4)).toBe(false);
    expect(sphereInCone(1.2, 0, -1.2, 0.6, dir, cone, 2.4)).toBe(true);
    expect(sphereInCone(0.1, 0, 0.1, 0.5, dir, cone, 2.4)).toBe(true);
  });

  it('damage falloff of the table rows', () => {
    const v = WEAPONS.vector;
    expect(falloff(10, v.falloffStart, v.falloffEnd, v.falloffMin)).toBe(1);
    expect(falloff(44, v.falloffStart, v.falloffEnd, v.falloffMin)).toBeCloseTo(0.8, 6);
    expect(falloff(200, v.falloffStart, v.falloffEnd, v.falloffMin)).toBeCloseTo(v.falloffMin, 6);
    const l = WEAPONS.lance;
    expect(falloff(399, l.falloffStart, l.falloffEnd, l.falloffMin)).toBe(1);
  });
});
