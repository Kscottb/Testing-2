import { describe, expect, it } from 'vitest';
import { KNOCKBACK_MAX, PLAYER } from '../core/constants';
import { createRng } from '../core/rng';
import type { InputAction } from '../core/types';
import { box, createPlayerRig, payloadsOf } from './testkit';
import type { PlayerRig } from './testkit';
import { MOVE, SLIDE } from './tuning';

const RATES = [1 / 30, 1 / 60, 1 / 144];

/** Let the player settle on the floor. */
function settle(rig: PlayerRig): void {
  rig.run(0.2);
}

describe('walking', () => {
  it('reaches walk speed at once, keeps it, and stops quickly', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.move(0, 1);
    rig.run(0.15);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK, 3);
    expect(rig.player.grounded).toBe(true);
    rig.run(1);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK, 3);
    // Yaw 0 looks down -Z.
    expect(rig.player.position.z).toBeLessThan(-6);
    expect(Math.abs(rig.player.position.x)).toBeLessThan(1e-6);
    rig.move(0, 0);
    rig.run(0.2);
    expect(rig.player.speed).toBe(0);
  });

  it('covers the same distance at 30, 60 and 144 Hz', () => {
    const distances = RATES.map((dt) => {
      const rig = createPlayerRig();
      rig.run(0.5, dt);
      rig.move(0.6, 0.8);
      rig.hold('sprint');
      rig.run(2, dt);
      return Math.hypot(rig.player.position.x, rig.player.position.z);
    });
    const [a, b, c] = distances as [number, number, number];
    expect(Math.abs(a - b) / b).toBeLessThan(0.01);
    expect(Math.abs(c - b) / b).toBeLessThan(0.01);
    expect(b).toBeGreaterThan(17);
  });

  it('moves relative to the view', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.setLook(Math.PI / 2, 0); // looking down -X
    rig.move(0, 1);
    rig.run(1);
    expect(rig.player.position.x).toBeLessThan(-5);
    expect(Math.abs(rig.player.position.z)).toBeLessThan(1e-3);
  });

  it('applies the speed modifiers: perk, named external sources, ADS', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.move(0, 1);
    rig.mods.moveSpeedMul = 1.2;
    rig.run(0.5);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK * 1.2, 3);
    rig.player.setSpeedMultiplier('hazard', 0.5);
    rig.player.setSpeedMultiplier('weapon', 0.9);
    rig.run(0.5);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK * 1.2 * 0.45, 3);
    rig.player.setSpeedMultiplier('hazard', 1);
    rig.player.setSpeedMultiplier('weapon', 1);
    rig.player.setAds(1, 1.35, 0.6);
    rig.run(0.5);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK * 1.2 * 0.6, 3);
    rig.player.setAds(0, 1, 1);
    rig.run(0.5);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK * 1.2, 3);
  });
});

describe('sprint', () => {
  it('needs forward input on the ground and reaches sprint speed', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.hold('sprint');
    rig.move(0, 1);
    rig.run(0.5);
    expect(rig.player.sprinting).toBe(true);
    expect(rig.player.speed).toBeCloseTo(PLAYER.SPRINT, 3);
    // Strafing or backing up never sprints.
    rig.move(1, 0);
    rig.run(0.6);
    expect(rig.player.sprinting).toBe(false);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK, 3);
    rig.move(0, -1);
    rig.run(0.6);
    expect(rig.player.sprinting).toBe(false);
  });

  it('is suppressed by the player itself while fire or ADS is held', () => {
    for (const action of ['fire', 'ads'] as InputAction[]) {
      const rig = createPlayerRig();
      settle(rig);
      rig.hold('sprint');
      rig.move(0, 1);
      rig.run(0.5);
      expect(rig.player.sprinting).toBe(true);
      rig.hold(action);
      rig.run(0.6);
      expect(rig.player.sprinting).toBe(false);
      expect(rig.player.speed).toBeCloseTo(PLAYER.WALK, 3);
      rig.hold(action, false);
      rig.run(0.3);
      expect(rig.player.sprinting).toBe(true);
    }
  });
});

describe('collision', () => {
  it('walks into a wall and slides along it', () => {
    // A wall across the path at z = -5.
    const rig = createPlayerRig([box(-30, 0, -6, 30, 4, -5)]);
    settle(rig);
    rig.move(0.7071, 0.7071);
    rig.run(3);
    const p = rig.player.position;
    expect(p.z).toBeCloseTo(-5 + PLAYER.HALF_WIDTH, 2);
    // Still moving along the wall with the sideways share of the walk speed.
    expect(p.x).toBeGreaterThan(10);
    expect(rig.player.velocity.z).toBe(0);
    expect(rig.player.velocity.x).toBeGreaterThan(4);
  });

  it('never sticks on the seams of a wall built from many boxes', () => {
    const wall = [];
    for (let i = 0; i < 40; i++) wall.push(box(-20 + i, 0, -6, -19 + i, 4, -5));
    const rig = createPlayerRig(wall);
    settle(rig);
    rig.player.teleport({ x: -15, y: 0, z: -4.6 });
    rig.move(0.9, 0.436);
    let slowest = Infinity;
    rig.run(0.3);
    for (let i = 0; i < 180; i++) {
      const before = rig.player.position.x;
      rig.step();
      slowest = Math.min(slowest, (rig.player.position.x - before) * 60);
    }
    expect(slowest).toBeGreaterThan(5);
  });

  it('climbs stair-steps without losing speed, and the eye rises smoothly', () => {
    // Ten steps of 0.3 m rise and 0.6 m run, going down -Z from z = -3.
    const steps = [];
    for (let i = 0; i < 10; i++) steps.push(box(-3, 0, -3 - (i + 1) * 0.6 - (i === 9 ? 10 : 0), 3, (i + 1) * 0.3, -3 - i * 0.6));
    const rig = createPlayerRig(steps);
    settle(rig);
    rig.move(0, 1);
    let maxEyeStep = 0;
    let maxFeetStep = 0;
    let lastEye = rig.player.eye.y;
    let lastFeet = rig.player.position.y;
    let airborneFrames = 0;
    for (let i = 0; i < 150; i++) {
      rig.step();
      maxEyeStep = Math.max(maxEyeStep, Math.abs(rig.player.eye.y - lastEye));
      maxFeetStep = Math.max(maxFeetStep, Math.abs(rig.player.position.y - lastFeet));
      lastEye = rig.player.eye.y;
      lastFeet = rig.player.position.y;
      if (!rig.player.grounded) airborneFrames++;
    }
    expect(rig.player.position.y).toBeCloseTo(3, 3);
    // 2.5 s at walk speed minus the start-up: the stairs cost no speed.
    expect(rig.player.position.z).toBeLessThan(-15);
    expect(airborneFrames).toBe(0);
    // The feet pop a whole step in one frame; the camera never moves more than a few centimetres per frame.
    expect(maxFeetStep).toBeGreaterThan(0.29);
    expect(maxEyeStep).toBeLessThan(0.09);
  });

  it('walks down stairs glued to the ground', () => {
    const steps = [];
    for (let i = 0; i < 10; i++) steps.push(box(-3, 0, -3 - (i + 1) * 0.6 - (i === 9 ? 10 : 0), 3, (i + 1) * 0.3, -3 - i * 0.6));
    const rig = createPlayerRig(steps);
    rig.player.teleport({ x: 0, y: 3, z: -12 }, Math.PI, 0);
    settle(rig);
    rig.move(0, 1);
    let airborneFrames = 0;
    for (let i = 0; i < 140; i++) {
      rig.step();
      if (!rig.player.grounded) airborneFrames++;
    }
    expect(rig.player.position.y).toBeCloseTo(0, 3);
    expect(airborneFrames).toBe(0);
    expect(payloadsOf(rig, 'player:landed').length).toBe(0);
  });

  it('never tunnels through a thin wall or the floor at absurd speeds', () => {
    const rig = createPlayerRig([box(-30, 0, -10.1, 30, 6, -10)]);
    settle(rig);
    rig.player.addImpulse({ x: 0, y: 0, z: -1e6 });
    rig.run(1, 1 / 30);
    expect(rig.player.position.z).toBeGreaterThan(-10 + PLAYER.HALF_WIDTH - 1e-3);
    rig.player.launch({ x: 0, y: -1e9, z: -1e9 });
    rig.run(1, 1 / 30);
    expect(rig.player.position.y).toBeGreaterThan(-1e-3);
    expect(rig.player.position.z).toBeGreaterThan(-10 + PLAYER.HALF_WIDTH - 1e-3);
    expect(Math.abs(rig.player.velocity.y)).toBeLessThanOrEqual(MOVE.MAX_FALL);
  });
});

describe('jump', () => {
  it('peaks at 1.25 m at every frame rate', () => {
    for (const dt of RATES) {
      const rig = createPlayerRig();
      rig.run(0.3, dt);
      rig.press('jump');
      let apex = 0;
      let frames = 0;
      do {
        rig.step(dt);
        apex = Math.max(apex, rig.player.position.y);
        frames++;
      } while (!rig.player.grounded && frames < 1000);
      expect(apex).toBeGreaterThan(PLAYER.JUMP_APEX - 0.03);
      expect(apex).toBeLessThan(PLAYER.JUMP_APEX + 0.001);
      // Air time of the ballistic arc: 2 * sqrt(2 h / g).
      expect(frames * dt).toBeCloseTo(2 * Math.sqrt((2 * PLAYER.JUMP_APEX) / PLAYER.GRAVITY), 1);
      expect(payloadsOf(rig, 'player:jumped')).toEqual([{ double: false }]);
      expect(payloadsOf(rig, 'player:landed').length).toBe(1);
    }
  });

  it('allows a jump shortly after walking off a ledge (coyote time) but not later', () => {
    const attempt = (delay: number): boolean => {
      // A platform 5 m up that ends at z = -3.
      const rig = createPlayerRig([box(-3, 0, -3, 3, 5, 3)]);
      rig.player.teleport({ x: 0, y: 5, z: -2 });
      settle(rig);
      rig.move(0, 1);
      let frames = 0;
      while (rig.player.grounded && frames++ < 200) rig.step(1 / 120);
      rig.run(delay, 1 / 120);
      rig.press('jump');
      rig.step(1 / 120);
      return rig.player.velocity.y > 0;
    };
    expect(attempt(0.05)).toBe(true);
    expect(attempt(0.2)).toBe(false);
  });

  it('buffers a jump pressed just before landing', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.press('jump');
    rig.step();
    let frames = 0;
    // Press again 0.08 s before touching down.
    while (rig.player.position.y > 0.42 || rig.player.velocity.y > 0) {
      rig.step();
      if (frames++ > 200) break;
    }
    rig.press('jump');
    rig.run(0.3);
    expect(payloadsOf(rig, 'player:jumped').length).toBe(2);
    expect(rig.player.position.y).toBeGreaterThan(0.3);
  });

  it('grants extra mid-air jumps from the modifier, and no more', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.press('jump');
    rig.run(0.3);
    rig.press('jump');
    rig.step();
    expect(payloadsOf(rig, 'player:jumped').length).toBe(1);

    rig.run(1);
    rig.clearLog();
    rig.mods.extraJumps = 1;
    rig.press('jump');
    rig.run(0.3);
    rig.press('jump');
    rig.step();
    expect(rig.player.velocity.y).toBeGreaterThan(6);
    rig.run(0.2);
    rig.press('jump');
    rig.step();
    expect(payloadsOf(rig, 'player:jumped')).toEqual([{ double: false }, { double: true }]);
    expect(rig.soundIds()).toContain('doubleJump');
    expect(rig.fxIds()).toContain('doubleJump');
  });

  it('stops rising under a ceiling', () => {
    const rig = createPlayerRig([box(-3, 2.2, -3, 3, 3, 3)]);
    settle(rig);
    rig.press('jump');
    let top = 0;
    for (let i = 0; i < 60; i++) {
      rig.step();
      top = Math.max(top, rig.player.position.y + rig.player.height);
    }
    expect(top).toBeLessThanOrEqual(2.2 + 1e-6);
    expect(rig.player.grounded).toBe(true);
  });
});

describe('dash', () => {
  it('covers DASH_SPEED * DASH_SECONDS at every frame rate', () => {
    const distances = RATES.map((dt) => {
      const rig = createPlayerRig();
      rig.run(0.3, dt);
      const from = rig.player.position.z;
      rig.press('dash');
      rig.step(dt);
      expect(rig.player.dash.active || dt > PLAYER.DASH_SECONDS).toBe(true);
      let frames = 0;
      while (rig.player.dash.active && frames++ < 100) rig.step(dt);
      // Without input the dash goes where the player looks; subtract what was walked after it ended.
      return from - rig.player.position.z;
    });
    const exact = PLAYER.DASH_SPEED * PLAYER.DASH_SECONDS;
    for (const d of distances) {
      expect(d).toBeGreaterThan(exact - 0.01);
      expect(d).toBeLessThan(exact + 0.35);
    }
  });

  it('goes along the stick, spends a charge, gives i-frames and recharges', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.move(1, 0);
    rig.press('dash');
    rig.step();
    expect(rig.player.dash.active).toBe(true);
    expect(rig.player.dash.charges).toBe(0);
    expect(rig.player.invulnerable).toBe(true);
    expect(rig.player.velocity.x).toBeCloseTo(PLAYER.DASH_SPEED, 3);
    expect(payloadsOf(rig, 'player:dashed')).toEqual([{ chargesLeft: 0 }]);
    expect(rig.damage(50).absorbed).toBe(true);
    expect(rig.player.shield).toBe(PLAYER.MAX_SHIELD);
    // A second press without a charge does nothing.
    rig.run(0.3);
    expect(rig.player.invulnerable).toBe(false);
    rig.press('dash');
    rig.step();
    expect(rig.player.dash.active).toBe(false);
    rig.run(PLAYER.DASH_COOLDOWN - 0.3 - 0.1);
    expect(rig.player.dash.charges).toBe(0);
    rig.run(0.15);
    expect(rig.player.dash.charges).toBe(1);
    expect(rig.player.dash.cooldownLeft).toBe(0);
    expect(rig.soundIds()).toContain('dashReady');
  });

  it('reads the dash perks live: an extra charge arrives full, the cooldown shrinks', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.mods.extraDashCharges = 1;
    rig.mods.dashCooldownMul = 0.5;
    rig.step();
    expect(rig.player.dash.maxCharges).toBe(2);
    expect(rig.player.dash.charges).toBe(2);
    expect(rig.player.dash.cooldown).toBeCloseTo(PLAYER.DASH_COOLDOWN * 0.5, 6);
    rig.press('dash');
    rig.run(0.4);
    rig.press('dash');
    rig.run(0.4);
    expect(rig.player.dash.charges).toBe(0);
    rig.run(PLAYER.DASH_COOLDOWN * 0.5);
    expect(rig.player.dash.charges).toBe(1);
    rig.run(PLAYER.DASH_COOLDOWN * 0.5);
    expect(rig.player.dash.charges).toBe(2);
  });

  it('is flat in the air: no height is lost during the dash', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.press('jump');
    rig.run(0.32);
    const y = rig.player.position.y;
    rig.press('dash');
    rig.step();
    while (rig.player.dash.active) {
      expect(rig.player.position.y).toBeCloseTo(y, 6);
      rig.step();
    }
  });
});

describe('crouch', () => {
  // A beam with 1.3 m of clearance across the path, from z = -5 to z = -3.
  const beam = (): PlayerRig => createPlayerRig([box(-10, 1.3, -5, 10, 2.4, -3)]);

  it('shrinks the hitbox and slows the walk', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.hold('crouch');
    rig.move(0, 1);
    rig.run(0.5);
    expect(rig.player.crouching).toBe(true);
    expect(rig.player.height).toBe(PLAYER.CROUCH_HEIGHT);
    expect(rig.player.speed).toBeCloseTo(PLAYER.CROUCH, 3);
    expect(rig.player.center.y).toBeCloseTo(PLAYER.CROUCH_HEIGHT * 0.55, 6);
    rig.hold('crouch', false);
    rig.run(0.5);
    expect(rig.player.crouching).toBe(false);
    expect(rig.player.height).toBe(PLAYER.HEIGHT);
  });

  it('blocks a standing player at the beam', () => {
    const rig = beam();
    settle(rig);
    rig.move(0, 1);
    rig.run(2);
    expect(rig.player.position.z).toBeCloseTo(-3 + PLAYER.HALF_WIDTH, 2);
  });

  it('passes under the beam crouched and refuses to stand up below it', () => {
    const rig = beam();
    settle(rig);
    rig.hold('crouch');
    rig.move(0, 1);
    rig.run(1.15);
    expect(rig.player.position.z).toBeLessThan(-3.4);
    expect(rig.player.position.z).toBeGreaterThan(-4.6);
    // Let go of crouch under the beam: there is no headroom, so the player stays down.
    rig.hold('crouch', false);
    rig.move(0, 0);
    rig.run(0.5);
    expect(rig.player.crouching).toBe(true);
    expect(rig.player.height).toBe(PLAYER.CROUCH_HEIGHT);
    // The eye stays below the beam.
    expect(rig.player.eye.y).toBeLessThan(1.3);
    // Walk out: the player stands up by itself as soon as there is room.
    rig.move(0, 1);
    rig.run(1.2);
    expect(rig.player.position.z).toBeLessThan(-5.4);
    expect(rig.player.crouching).toBe(false);
    expect(rig.player.height).toBe(PLAYER.HEIGHT);
  });

  it('keeps the eye below a low beam even when sliding under it at full speed', () => {
    const rig = beam();
    rig.player.teleport({ x: 0, y: 0, z: 6 });
    settle(rig);
    rig.hold('sprint');
    rig.move(0, 1);
    let worst = -Infinity;
    for (let i = 0; i < 200; i++) {
      // Slide as late as possible: the collision would stop a standing player at z = -2.65.
      if (rig.player.position.z < -1.9 && !rig.player.sliding && !rig.player.crouching) rig.press('crouch');
      rig.step();
      const z = rig.player.position.z;
      if (z < -3 && z > -5) worst = Math.max(worst, rig.player.eye.y);
    }
    expect(rig.player.position.z).toBeLessThan(-5.5);
    expect(worst).toBeLessThan(1.3 - 0.1);
  });
});

describe('slide', () => {
  it('starts out of a sprint, decays and ends', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.hold('sprint');
    rig.move(0, 1);
    rig.run(0.6);
    rig.press('crouch');
    rig.step();
    expect(rig.player.sliding).toBe(true);
    expect(rig.player.crouching).toBe(true);
    expect(rig.player.height).toBe(PLAYER.CROUCH_HEIGHT);
    expect(rig.player.speed).toBeGreaterThan(PLAYER.SLIDE_SPEED - 0.2);
    expect(rig.soundIds()).toContain('slideStart');

    let last = rig.player.speed;
    let seconds = 0;
    let streams = 0;
    while (rig.player.sliding && seconds < 3) {
      rig.clearLog();
      rig.step();
      seconds += 1 / 60;
      if (rig.player.sliding) {
        // Monotonic decay.
        expect(rig.player.speed).toBeLessThanOrEqual(last + 1e-9);
        last = rig.player.speed;
      }
      streams += rig.fxIds().filter((id) => id === 'slideSparks').length;
    }
    expect(seconds).toBeGreaterThan(PLAYER.SLIDE_SECONDS - 0.05);
    expect(seconds).toBeLessThan(PLAYER.SLIDE_SECONDS + 0.05);
    expect(last).toBeCloseTo(PLAYER.SLIDE_SPEED * SLIDE.END_SHARE, 0);
    // One puff every 0.05 s of the stream effect.
    expect(streams).toBeGreaterThanOrEqual(16);
    expect(streams).toBeLessThanOrEqual(19);
    expect(rig.loops.filter((l) => l.id === 'slideLoop').length).toBe(1);
    expect(rig.loops.every((l) => !l.active)).toBe(true);
    // Sprint is still held: the player gets up and runs on.
    rig.run(0.5);
    expect(rig.player.crouching).toBe(false);
    expect(rig.player.sprinting).toBe(true);
  });

  it('covers the same distance at every frame rate', () => {
    const distances = RATES.map((dt) => {
      const rig = createPlayerRig();
      rig.run(0.3, dt);
      rig.hold('sprint');
      rig.move(0, 1);
      rig.run(0.6, dt);
      rig.press('crouch');
      rig.step(dt);
      const from = rig.player.position.z;
      let frames = 0;
      while (rig.player.sliding && frames++ < 1000) rig.step(dt);
      return from - rig.player.position.z;
    });
    const [a, b, c] = distances as [number, number, number];
    expect(Math.abs(a - b)).toBeLessThan(0.45);
    expect(Math.abs(c - b)).toBeLessThan(0.45);
    expect(b).toBeGreaterThan(7.5);
  });

  it('does not start from a walk', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.move(0, 1);
    rig.run(0.5);
    rig.press('crouch');
    rig.step();
    expect(rig.player.sliding).toBe(false);
  });

  it('keeps its momentum through a jump', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.hold('sprint');
    rig.move(0, 1);
    rig.run(0.6);
    rig.press('crouch');
    rig.run(0.1);
    const speed = rig.player.speed;
    rig.press('jump');
    rig.step();
    expect(rig.player.sliding).toBe(false);
    expect(rig.player.grounded).toBe(false);
    rig.run(0.3);
    expect(rig.player.speed).toBeGreaterThan(speed - 0.6);
  });

  it('ends against a wall', () => {
    const rig = createPlayerRig([box(-30, 0, -9, 30, 4, -8)]);
    settle(rig);
    rig.hold('sprint');
    rig.move(0, 1);
    rig.run(0.55);
    rig.press('crouch');
    rig.run(0.6);
    expect(rig.player.sliding).toBe(false);
    expect(rig.player.position.z).toBeGreaterThan(-8 + PLAYER.HALF_WIDTH - 1e-3);
  });
});

describe('launch', () => {
  /** The velocity of a ballistic arc from `from` to `to` over `apex` metres above the higher point. */
  const solve = (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, apex: number) => {
    const g = PLAYER.GRAVITY;
    const top = Math.max(from.y, to.y) + apex;
    const vy = Math.sqrt(2 * g * (top - from.y));
    const time = vy / g + Math.sqrt((2 * (top - to.y)) / g);
    return { x: (to.x - from.x) / time, y: vy, z: (to.z - from.z) / time, time };
  };

  it('flies the solved arc and lands where it was aimed, at every frame rate', () => {
    // A platform 4 m up, 28 m away.
    const platform = box(20, 0, -34, 34, 4, -20);
    const to = { x: 27, y: 4, z: -27 };
    for (const dt of RATES) {
      const rig = createPlayerRig([platform]);
      rig.run(0.3, dt);
      const from = rig.player.position.clone();
      const v = solve(from, to, 5);
      rig.player.launch(v);
      expect(rig.player.grounded).toBe(false);
      expect(rig.player.velocity.x).toBeCloseTo(v.x, 9);
      let seconds = 0;
      while (!rig.player.grounded && seconds < 10) {
        rig.step(dt);
        seconds += dt;
      }
      expect(seconds).toBeGreaterThan(v.time - dt - 1e-6);
      expect(seconds).toBeLessThan(v.time + dt + 1e-6);
      expect(rig.player.position.y).toBeCloseTo(4, 6);
      // Within the distance covered in one step of the landing frame.
      const miss = Math.hypot(rig.player.position.x - to.x, rig.player.position.z - to.z);
      expect(miss).toBeLessThan(Math.hypot(v.x, v.z) * dt + 0.01);
      // No hard-landing penalty after a launch.
      expect(rig.soundIds()).toContain('land');
      expect(rig.soundIds()).not.toContain('landHard');
    }
  });

  it('lets air control bend a launch by at most 3 m/s', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.launch({ x: 0, y: 14, z: -12 });
    rig.move(1, -1);
    rig.hold('sprint');
    let seconds = 0;
    while (!rig.player.grounded && seconds < 5) {
      rig.step();
      seconds += 1 / 60;
      if (rig.player.grounded) break;
      const dvx = rig.player.velocity.x;
      const dvz = rig.player.velocity.z + 12;
      expect(Math.hypot(dvx, dvz)).toBeLessThanOrEqual(MOVE.LAUNCH_STEER_MAX + 1e-6);
    }
    // 2 * 14 / 24 s in the air.
    expect(seconds).toBeCloseTo((2 * 14) / PLAYER.GRAVITY, 1);
    expect(rig.player.position.z).toBeLessThan(-12 * seconds + 3 * seconds + 0.5);
  });

  it('touches down with no more than a sprint of momentum and stops quickly without input', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.launch({ x: 0, y: 14, z: -22 });
    let frames = 0;
    while (!rig.player.grounded && frames++ < 600) rig.step();
    const landed = rig.player.position.z;
    expect(rig.player.speed).toBeLessThanOrEqual(PLAYER.SPRINT + 1e-6);
    rig.run(1);
    expect(rig.player.speed).toBe(0);
    expect(landed - rig.player.position.z).toBeLessThan(1);
  });

  it('replaces the velocity, also a push that was running', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.addImpulse({ x: 10, y: 0, z: 0 });
    rig.player.launch({ x: 0, y: 10, z: -5 });
    expect(rig.player.velocity.x).toBe(0);
    expect(rig.player.velocity.y).toBe(10);
    expect(rig.player.velocity.z).toBe(-5);
  });
});

describe('impulse', () => {
  it('pushes the player and fades out', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.addImpulse({ x: 6, y: 0, z: 0 });
    expect(rig.player.grounded).toBe(true);
    rig.step();
    expect(rig.player.velocity.x).toBeGreaterThan(4);
    rig.run(1.5);
    expect(rig.player.position.x).toBeGreaterThan(0.4);
    expect(rig.player.position.x).toBeLessThan(2);
    expect(rig.player.speed).toBe(0);
  });

  it('stays grounded unless the upward speed exceeds 0.5 m/s', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.addImpulse({ x: 0, y: 0.4, z: 0 });
    expect(rig.player.grounded).toBe(true);
    rig.player.addImpulse({ x: 0, y: 5, z: 0 });
    expect(rig.player.grounded).toBe(false);
    rig.step();
    expect(rig.player.position.y).toBeGreaterThan(0.05);
  });

  it('clamps the accumulated knockback', () => {
    const rig = createPlayerRig();
    settle(rig);
    for (let i = 0; i < 20; i++) rig.player.addImpulse({ x: 9, y: 0, z: 0 });
    expect(rig.player.velocity.x).toBeLessThanOrEqual(KNOCKBACK_MAX + 1e-9);
  });
});

describe('robustness', () => {
  it('stays finite, inside the arena and above the floor through 10^4 random input steps', () => {
    const arena = [
      // Walls 40 x 40 m.
      box(-21, 0, -21, 21, 30, -20),
      box(-21, 0, 20, 21, 30, 21),
      box(-21, 0, -21, -20, 30, 21),
      box(20, 0, -21, 21, 30, 21),
      // Clutter: crates, a beam, a stair, a pillar, a thin rail.
      box(-6, 0, -6, -4, 1.2, -4),
      box(3, 0, 2, 5, 0.4, 4),
      box(3, 0.4, 2.6, 5, 0.8, 4),
      box(-12, 1.3, 5, -4, 2, 7),
      box(8, 0, -12, 9, 8, -11),
      box(-2, 0, 10, 2, 0.9, 10.1, { flags: 1 }),
      box(10, 0, 8, 16, 3, 14),
    ];
    const rig = createPlayerRig(arena);
    const rng = createRng(20240611);
    const actions: InputAction[] = ['jump', 'dash', 'crouch', 'sprint', 'overclock', 'fire', 'ads'];
    rig.mods.extraJumps = 1;
    rig.mods.extraDashCharges = 1;
    for (let i = 0; i < 10000; i++) {
      if (rig.player.hp < 60) rig.player.heal(Infinity);
      if (rng.chance(0.08)) rig.move(rng.range(-1, 1), rng.range(-1, 1));
      if (rng.chance(0.1)) rig.press(rng.pick(actions));
      if (rng.chance(0.03)) rig.hold(rng.pick(actions), rng.chance(0.5));
      if (rng.chance(0.3)) rig.look(rng.range(-0.3, 0.3), rng.range(-0.2, 0.2));
      if (rng.chance(0.01)) rig.player.addImpulse({ x: rng.range(-30, 30), y: rng.range(-5, 12), z: rng.range(-30, 30) });
      if (rng.chance(0.004)) rig.player.launch({ x: rng.range(-20, 20), y: rng.range(0, 25), z: rng.range(-20, 20) });
      if (rng.chance(0.01)) rig.player.addRecoil(rng.range(0, 0.1), rng.range(-0.05, 0.05));
      if (rng.chance(0.01)) rig.player.addShake(rng.next());
      if (rng.chance(0.02)) rig.damage(rng.range(0, 30), { knockback: rng.range(0, 30) });
      if (rng.chance(0.002)) rig.player.addOverclockCharge(100);
      rig.step(rng.pick([1 / 30, 1 / 60, 1 / 144, 0, 1 / 240]));

      const p = rig.player.position;
      const v = rig.player.velocity;
      const cam = rig.ctx.camera;
      const numbers = [p.x, p.y, p.z, v.x, v.y, v.z, rig.player.yaw, rig.player.pitch, rig.player.eye.y, rig.player.fov];
      numbers.push(cam.position.x, cam.position.y, cam.position.z, cam.rotation.x, cam.rotation.y, cam.rotation.z, cam.fov);
      for (const n of numbers) expect(Number.isFinite(n)).toBe(true);
      expect(p.y).toBeGreaterThan(-1e-3);
      expect(Math.abs(p.x)).toBeLessThan(20 - PLAYER.HALF_WIDTH + 1e-3);
      expect(Math.abs(p.z)).toBeLessThan(20 - PLAYER.HALF_WIDTH + 1e-3);
      expect(Math.hypot(v.x, v.z)).toBeLessThanOrEqual(MOVE.MAX_HORIZONTAL + KNOCKBACK_MAX + 1e-6);
      expect(Math.abs(rig.player.pitch)).toBeLessThanOrEqual((89 * Math.PI) / 180 + 1e-9);
    }
  });

  it('survives garbage: NaN and infinite arguments change nothing', () => {
    const rig = createPlayerRig();
    settle(rig);
    rig.player.addImpulse({ x: NaN, y: NaN, z: NaN });
    rig.player.launch({ x: Infinity, y: NaN, z: -Infinity });
    rig.player.setLook(NaN, Infinity);
    rig.player.addRecoil(NaN, NaN);
    rig.player.addShake(NaN);
    rig.player.addShakeAt({ x: NaN, y: 0, z: 0 }, 1, 0);
    rig.player.setAds(NaN, NaN, NaN);
    rig.player.setSpeedMultiplier('x', NaN);
    rig.player.teleport({ x: NaN, y: NaN, z: NaN });
    rig.look(NaN, NaN);
    rig.move(NaN, NaN);
    rig.run(0.5);
    const p = rig.player.position;
    for (const n of [p.x, p.y, p.z, rig.player.yaw, rig.player.pitch, rig.player.fov, rig.ctx.camera.position.y]) {
      expect(Number.isFinite(n)).toBe(true);
    }
  });
});
