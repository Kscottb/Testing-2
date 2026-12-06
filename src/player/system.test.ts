import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PLAYER } from '../core/constants';
import { makeDamageInfo } from '../core/make';
import { ENEMIES } from '../data/enemies';
import type { EnemyHandle, EnemyType, EventMap } from '../core/types';
import { box, createPlayerRig, payloadsOf } from './testkit';
import type { PlayerRig } from './testkit';
import { CAMERA } from './tuning';

const DEG = Math.PI / 180;

function kill(rig: PlayerRig, type: EnemyType, crit = false, byPlayer = true): void {
  rig.ctx.events.emit('enemy:killed', {
    enemy: { id: 77 } as EnemyHandle,
    type,
    position: new THREE.Vector3(0, 1, -5),
    info: makeDamageInfo(),
    weapon: 'vector',
    crit,
    byPlayer,
    score: 100,
  });
}

function hitBoss(rig: PlayerRig, targetId: number, amount: number): void {
  rig.ctx.events.emit('hit:confirmed', {
    targetId,
    amount,
    crit: false,
    killed: false,
    shield: false,
    part: 'body',
    weapon: 'vector',
    point: new THREE.Vector3(),
  });
}

function enemyAt(x: number, y: number, z: number, over: Partial<EnemyHandle> = {}): EnemyHandle {
  return {
    id: 500,
    type: 'riveter',
    aimPoint: new THREE.Vector3(x, y, z),
    radius: 0.6,
    alive: true,
    spawning: false,
    dying: false,
    ...over,
  } as EnemyHandle;
}

/** Charge to full and start Overclock. */
function ignite(rig: PlayerRig): void {
  rig.player.addOverclockCharge(100);
  expect(rig.player.activateOverclock()).toBe(true);
}

describe('Overclock charge', () => {
  it('gains the table value per kill, more for crits and combo, nothing without credit', () => {
    const rig = createPlayerRig();
    const base = ENEMIES.riveter.overclockCharge;
    kill(rig, 'riveter');
    expect(rig.player.overclock.charge).toBeCloseTo(base, 9);
    kill(rig, 'riveter', true);
    expect(rig.player.overclock.charge).toBeCloseTo(base + base * 1.5, 9);
    rig.combo.multiplier = 4;
    kill(rig, 'riveter');
    expect(rig.player.overclock.charge).toBeCloseTo(base * 2.5 + base * 1.3, 9);
    kill(rig, 'riveter', false, false);
    expect(rig.player.overclock.charge).toBeCloseTo(base * 3.8, 9);
    // The boss gives nothing on death.
    kill(rig, 'conductor');
    expect(rig.player.overclock.charge).toBeCloseTo(base * 3.8, 9);
  });

  it('gains 1 point per 150 damage dealt to the boss', () => {
    const rig = createPlayerRig();
    rig.enemies.boss = enemyAt(0, 5, -20, { id: 900 });
    hitBoss(rig, 900, 300);
    expect(rig.player.overclock.charge).toBeCloseTo(2, 9);
    hitBoss(rig, 901, 300);
    expect(rig.player.overclock.charge).toBeCloseTo(2, 9);
  });

  it('applies the gain modifier, clamps at 100 and announces readiness once', () => {
    const rig = createPlayerRig();
    rig.mods.overclockGainMul = 2;
    rig.player.addOverclockCharge(30);
    expect(rig.player.overclock.charge).toBe(60);
    expect(rig.player.overclock.ready).toBe(false);
    rig.player.addOverclockCharge(30);
    rig.player.addOverclockCharge(30);
    expect(rig.player.overclock.charge).toBe(100);
    expect(rig.player.overclock.ready).toBe(true);
    expect(payloadsOf(rig, 'overclock:ready').length).toBe(1);
    expect(rig.soundIds()).toEqual(['overclockReady']);
  });

  it('buzzes when the action is pressed without a full charge', () => {
    const rig = createPlayerRig();
    rig.press('overclock');
    rig.step();
    expect(rig.player.overclock.active).toBe(false);
    expect(rig.soundIds()).toEqual(['overclockDenied']);
    expect(rig.player.activateOverclock()).toBe(false);
  });
});

describe('Overclock run', () => {
  it('slows the world to 0.4 for 6 player seconds, then restores everything exactly once', () => {
    const rig = createPlayerRig();
    rig.run(0.2);
    rig.player.addOverclockCharge(100);
    rig.clearLog();
    rig.press('overclock');
    rig.step();
    const oc = rig.player.overclock;
    expect(oc.active).toBe(true);
    expect(oc.ready).toBe(false);
    expect(oc.charge).toBe(0);
    expect(oc.duration).toBe(PLAYER.OVERCLOCK_SECONDS);
    expect(rig.time.getScale('overclock')).toBe(PLAYER.OVERCLOCK_SCALE);
    expect(payloadsOf(rig, 'overclock:start')).toEqual([{ seconds: PLAYER.OVERCLOCK_SECONDS }]);
    expect(rig.soundIds()).toEqual(['overclockStart']);
    expect(rig.fx.map((f) => [f.id, f.clock])).toEqual([['overclockStart', 'player']]);

    // The world runs at 0.4, the player at full speed.
    rig.step();
    expect(rig.time.scale).toBe(PLAYER.OVERCLOCK_SCALE);
    expect(rig.time.dt).toBeCloseTo((1 / 60) * PLAYER.OVERCLOCK_SCALE, 9);
    expect(rig.time.unscaledDt).toBeCloseTo(1 / 60, 9);
    rig.move(0, 1);
    rig.run(1);
    expect(rig.player.speed).toBeCloseTo(PLAYER.WALK, 3);
    expect(rig.post.overclock).toBeGreaterThan(0.95);
    expect(rig.loops.filter((l) => l.id === 'overclockLoop' && l.active).length).toBe(1);
    // No charge is gained while it burns.
    kill(rig, 'bulwark');
    expect(oc.charge).toBe(0);

    rig.run(PLAYER.OVERCLOCK_SECONDS - 1 - 2 / 60 - 0.1);
    expect(oc.active).toBe(true);
    expect(oc.timeLeft).toBeGreaterThan(0);
    rig.run(0.2);
    expect(oc.active).toBe(false);
    expect(oc.timeLeft).toBe(0);
    expect(rig.time.getScale('overclock')).toBe(1);
    expect(payloadsOf(rig, 'overclock:end').length).toBe(1);
    expect(rig.soundIds()).toContain('overclockEnd');
    expect(rig.fxIds()).toContain('overclockEnd');
    expect(rig.loops.every((l) => !l.active)).toBe(true);
    rig.step();
    expect(rig.time.scale).toBe(1);

    // The post level eases out, reaches exactly 0 and is then left alone.
    rig.run(3);
    expect(rig.post.overclock).toBe(0);
    rig.post.overclock = 0.5;
    rig.run(0.5);
    expect(rig.post.overclock).toBe(0.5);
  });

  it('lasts longer with the duration perk and ends on time at every frame rate', () => {
    for (const dt of [1 / 30, 1 / 60, 1 / 144]) {
      const rig = createPlayerRig();
      rig.mods.overclockDurationBonus = 2;
      ignite(rig);
      expect(rig.player.overclock.duration).toBe(PLAYER.OVERCLOCK_SECONDS + 2);
      let seconds = 0;
      while (rig.player.overclock.active && seconds < 20) {
        rig.step(dt);
        seconds += dt;
      }
      expect(seconds).toBeGreaterThan(8 - 1e-6);
      expect(seconds).toBeLessThan(8 + dt + 1e-6);
    }
  });

  it('survives a pause and the perk freeze: the countdown waits', () => {
    const rig = createPlayerRig();
    ignite(rig);
    rig.run(2);
    const left = rig.player.overclock.timeLeft;
    rig.setMode('paused');
    rig.run(30);
    expect(rig.player.overclock.active).toBe(true);
    expect(rig.player.overclock.timeLeft).toBe(left);
    expect(rig.time.getScale('overclock')).toBe(PLAYER.OVERCLOCK_SCALE);
    expect(rig.loops.filter((l) => l.active).length).toBe(1);
    rig.setMode('playing');
    // Perk select: a hard freeze stops the player clock too.
    rig.time.setScale('perkSelect', 0);
    rig.run(30);
    expect(rig.player.overclock.timeLeft).toBe(left);
    rig.time.clearScale('perkSelect');
    rig.run(left + 0.1);
    expect(rig.player.overclock.active).toBe(false);
    expect(rig.time.getScale('overclock')).toBe(1);
  });

  it('ends with the player', () => {
    const rig = createPlayerRig();
    ignite(rig);
    rig.run(1);
    rig.damage(100000);
    expect(rig.player.overclock.active).toBe(false);
    expect(rig.time.getScale('overclock')).toBe(1);
    expect(rig.eventNames().slice(-2)).toEqual(['overclock:end', 'player:died']);
    // Dead men do not overclock.
    rig.player.addOverclockCharge(100);
    expect(rig.player.overclock.charge).toBe(0);
    expect(rig.player.activateOverclock()).toBe(false);
  });

  it('ends when the run is left: every level, loop and time scale goes back to its default', () => {
    for (const mode of ['gameover', 'victory', 'menu'] as const) {
      const rig = createPlayerRig();
      rig.run(0.2);
      rig.damage(185);
      ignite(rig);
      rig.press('dash');
      rig.run(0.1);
      expect(rig.post.overclock).toBeGreaterThan(0);
      expect(rig.post.lowHealth).toBeGreaterThan(0);
      expect(rig.post.dashBlur).toBeGreaterThan(0);
      expect(rig.audio.muffle).toBeGreaterThan(0);
      expect(rig.loops.filter((l) => l.active).map((l) => l.id).sort()).toEqual(['heartbeatLoop', 'overclockLoop']);
      rig.clearLog();

      rig.setMode(mode);
      expect(rig.player.overclock.active).toBe(false);
      expect(rig.time.getScale('overclock')).toBe(1);
      expect(rig.post.overclock).toBe(0);
      expect(rig.post.lowHealth).toBe(0);
      expect(rig.post.dashBlur).toBe(0);
      expect(rig.audio.muffle).toBe(0);
      expect(rig.audio.muffleWrites).toEqual([0]);
      expect(rig.loops.every((l) => !l.active)).toBe(true);
      expect(rig.eventNames()).toEqual(['overclock:end']);
      // No fanfare for an effect that is cut off by the end of the run.
      expect(rig.sounds).toEqual([]);
      expect(rig.fx).toEqual([]);
    }
  });

  it('keeps everything running through playing <-> paused', () => {
    const rig = createPlayerRig();
    rig.damage(185);
    ignite(rig);
    rig.run(0.5);
    const before = { overclock: rig.post.overclock, low: rig.post.lowHealth, muffle: rig.audio.muffle };
    rig.setMode('paused');
    rig.setMode('playing');
    expect(rig.post.overclock).toBe(before.overclock);
    expect(rig.post.lowHealth).toBe(before.low);
    expect(rig.audio.muffle).toBe(before.muffle);
    expect(rig.player.overclock.active).toBe(true);
  });
});

describe('look', () => {
  it('consumes the look delta exactly once per update', () => {
    const rig = createPlayerRig();
    rig.run(1, 1 / 60);
    expect(rig.input.lookCalls).toBe(60);
    rig.damage(100000);
    rig.run(1, 1 / 60);
    expect(rig.input.lookCalls).toBe(120);
  });

  it('turns by the delta and clamps the pitch at 89 degrees', () => {
    const rig = createPlayerRig();
    rig.look(0.4, 0.2);
    rig.step();
    expect(rig.player.yaw).toBeCloseTo(0.4, 9);
    expect(rig.player.pitch).toBeCloseTo(0.2, 9);
    expect(rig.player.forward.x).toBeCloseTo(-Math.sin(0.4) * Math.cos(0.2), 9);
    expect(rig.player.forward.y).toBeCloseTo(Math.sin(0.2), 9);
    rig.look(0, 5);
    rig.step();
    expect(rig.player.pitch).toBeCloseTo(89 * DEG, 9);
    rig.look(0, -50);
    rig.step();
    expect(rig.player.pitch).toBeCloseTo(-89 * DEG, 9);
    rig.player.setLook(7, 3);
    expect(rig.player.yaw).toBe(7);
    expect(rig.player.pitch).toBeCloseTo(89 * DEG, 9);
    // The camera is written with the contract's convention: rotation (pitch, yaw, roll), order YXZ.
    expect(rig.ctx.camera.rotation.y).toBe(7);
    expect(rig.ctx.camera.rotation.x).toBeCloseTo(89 * DEG, 9);
  });

  it('scales the look by 1 / zoom while aiming down sights', () => {
    const rig = createPlayerRig();
    rig.player.setAds(1, 2.5, 0.6);
    rig.look(0.5, 0);
    rig.step();
    expect(rig.player.yaw).toBeCloseTo(0.5 / 2.5, 9);
    rig.player.setAds(0.5, 2.5, 0.6);
    rig.look(0.5, 0);
    rig.step();
    expect(rig.player.yaw).toBeCloseTo(0.2 + 0.5 / 1.75, 9);
  });

  it('adds look friction on a target only while aim assist is on', () => {
    const turned = (assist: boolean, enemy: EnemyHandle | null): number => {
      const rig = createPlayerRig();
      rig.input.aimAssist = assist;
      if (enemy) rig.enemies.list.push(enemy);
      rig.run(0.5);
      const from = rig.player.yaw;
      rig.look(0.01, 0);
      rig.step();
      return rig.player.yaw - from;
    };
    const onTarget = enemyAt(0, PLAYER.EYE, -12);
    expect(turned(false, onTarget)).toBeCloseTo(0.01, 9);
    expect(turned(true, null)).toBeCloseTo(0.01, 9);
    const slowed = turned(true, onTarget);
    expect(slowed).toBeLessThan(0.0065);
    expect(slowed).toBeGreaterThan(0.005);
    // Not for targets off the crosshair, arriving, dying, or behind a wall.
    expect(turned(true, enemyAt(6, PLAYER.EYE, -12))).toBeCloseTo(0.01, 9);
    expect(turned(true, enemyAt(0, PLAYER.EYE, -12, { spawning: true }))).toBeCloseTo(0.01, 9);
    expect(turned(true, enemyAt(0, PLAYER.EYE, -12, { dying: true, alive: false }))).toBeCloseTo(0.01, 9);
    const walled = createPlayerRig([box(-5, 0, -7, 5, 5, -6)]);
    walled.input.aimAssist = true;
    walled.enemies.list.push(onTarget);
    walled.run(0.5);
    walled.look(0.01, 0);
    walled.step();
    expect(walled.player.yaw).toBeCloseTo(0.01, 9);
  });
});

describe('camera', () => {
  it('writes ctx.camera in update and in lateUpdate', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    const cam = rig.ctx.camera;
    expect(cam.position.x).toBe(0);
    expect(cam.position.y).toBeCloseTo(PLAYER.EYE, 3);
    expect(cam.fov).toBe(78);
    expect(rig.player.fov).toBe(78);
    expect(rig.player.eye.y).toBeCloseTo(PLAYER.EYE, 3);
    // Something scribbles over the camera between update and lateUpdate: lateUpdate repairs it.
    cam.position.set(9, 9, 9);
    cam.rotation.set(1, 1, 1);
    rig.player.lateUpdate?.(0);
    expect(cam.position.y).toBeCloseTo(PLAYER.EYE, 3);
    expect(cam.rotation.x).toBeCloseTo(0, 9);
    const m = cam.matrixWorld.elements;
    expect(m[13]).toBeCloseTo(PLAYER.EYE, 3);
  });

  it('carries recoil in the aim ray and in the same frame, then springs back to the aim', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    const origin = new THREE.Vector3();
    const dir = new THREE.Vector3();
    // A weapon fires during its update, after the player's.
    rig.player.addRecoil(4 * DEG, 1 * DEG);
    rig.player.getAimRay(origin, dir);
    expect(Math.asin(dir.y)).toBeGreaterThan(2 * DEG);
    expect(origin.y).toBeCloseTo(PLAYER.EYE, 3);
    rig.player.lateUpdate?.(0);
    expect(rig.ctx.camera.rotation.x).toBeGreaterThan(2 * DEG);
    expect(rig.player.pitch).toBeGreaterThan(2 * DEG);
    // The whole kick arrives within a few frames...
    rig.run(0.08);
    expect(rig.player.pitch).toBeCloseTo(4 * DEG, 2);
    expect(rig.player.yaw).toBeCloseTo(1 * DEG, 2);
    expect(rig.player.forward.y).toBeCloseTo(Math.sin(rig.player.pitch), 9);
    // ...and is gone a moment later.
    rig.run(1.2);
    expect(rig.player.pitch).toBeCloseTo(0, 5);
    expect(rig.player.yaw).toBeCloseTo(0, 5);
  });

  it('does not drag the aim below the target when the player pulls against the recoil', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    rig.player.addRecoil(4 * DEG, 0);
    rig.run(0.08);
    // The player compensates by exactly the kick.
    rig.look(0, -4 * DEG);
    rig.step();
    expect(rig.player.pitch).toBeCloseTo(0, 3);
    rig.run(1.5);
    expect(rig.player.pitch).toBeCloseTo(0, 3);
  });

  it('limits accumulated recoil', () => {
    const rig = createPlayerRig();
    for (let i = 0; i < 100; i++) {
      rig.player.addRecoil(3 * DEG, 2 * DEG);
      rig.step();
    }
    expect(rig.player.pitch).toBeLessThanOrEqual(CAMERA.RECOIL_MAX_PITCH + 1e-9);
    expect(rig.player.yaw).toBeLessThanOrEqual(CAMERA.RECOIL_MAX_YAW + 1e-9);
  });

  it('keeps shake out of the aim ray and scales it with the setting', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    rig.player.addShake(0.8);
    rig.step();
    const cam = rig.ctx.camera;
    const offset = Math.abs(cam.rotation.x) + Math.abs(cam.rotation.y) + Math.abs(cam.rotation.z);
    expect(offset).toBeGreaterThan(0.005);
    expect(rig.player.pitch).toBe(0);
    expect(rig.player.yaw).toBe(0);
    expect(rig.player.forward.z).toBe(-1);
    expect(rig.player.eye.x).toBe(0);
    // Trauma decays by itself.
    rig.run(1.5);
    expect(Math.abs(cam.rotation.z)).toBeLessThan(1e-9);

    // Distance falloff of addShakeAt.
    const far = createPlayerRig();
    far.run(0.3);
    far.player.addShakeAt({ x: 0, y: PLAYER.EYE, z: -30 }, 1, 20);
    far.step();
    expect(far.ctx.camera.rotation.z).toBe(0);
    far.player.addShakeAt({ x: 0, y: PLAYER.EYE, z: -5 }, 1, 20);
    far.step();
    expect(Math.abs(far.ctx.camera.rotation.z)).toBeGreaterThan(1e-4);
  });

  it('eases the eye down into a crouch and back', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    rig.hold('crouch');
    rig.step();
    // The hitbox shrinks at once, the eye follows smoothly.
    expect(rig.player.height).toBe(PLAYER.CROUCH_HEIGHT);
    expect(rig.player.eye.y).toBeGreaterThan(1.4);
    rig.run(0.6);
    expect(rig.player.eye.y).toBeCloseTo(PLAYER.CROUCH_EYE, 2);
    rig.hold('crouch', false);
    rig.run(0.6);
    expect(rig.player.eye.y).toBeCloseTo(PLAYER.EYE, 2);
  });

  it('dips on a landing and recovers', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    rig.press('jump');
    rig.step();
    while (!rig.player.grounded) rig.step();
    let lowest = Infinity;
    for (let i = 0; i < 30; i++) {
      rig.step();
      lowest = Math.min(lowest, rig.player.eye.y);
    }
    expect(lowest).toBeLessThan(PLAYER.EYE - 0.025);
    expect(lowest).toBeGreaterThan(PLAYER.EYE - 0.15);
    rig.run(1);
    expect(rig.player.eye.y).toBeCloseTo(PLAYER.EYE, 3);
  });

  it('kicks the eye down on a jump, harder on a mid-air jump', () => {
    const lowestAfterJump = (double: boolean): number => {
      const rig = createPlayerRig();
      rig.ctx.mods.extraJumps = 1;
      rig.run(0.3);
      rig.press('jump');
      rig.step();
      if (double) {
        rig.run(0.5);
        rig.press('jump');
        rig.step();
      }
      let lowest = Infinity;
      for (let i = 0; i < 12; i++) {
        rig.step();
        lowest = Math.min(lowest, rig.player.eye.y - rig.player.position.y);
      }
      return lowest;
    };
    const ground = lowestAfterJump(false);
    const air = lowestAfterJump(true);
    expect(ground).toBeLessThan(PLAYER.EYE - 0.008);
    expect(ground).toBeGreaterThan(PLAYER.EYE - 0.03);
    expect(air).toBeLessThan(ground - 0.01);
    expect(air).toBeGreaterThan(PLAYER.EYE - 0.08);
  });

  it('bobs with the stride, not in ADS, and plays footsteps by distance and surface', () => {
    const rig = createPlayerRig([box(-2, -1, -60, 2, 0.001, -20, { surface: 'grate' })]);
    rig.run(0.3);
    rig.move(0, 1);
    let min = Infinity;
    let max = -Infinity;
    rig.run(0.5);
    rig.clearLog();
    const from = rig.player.position.z;
    for (let i = 0; i < 120; i++) {
      rig.step();
      min = Math.min(min, rig.player.eye.y);
      max = Math.max(max, rig.player.eye.y);
    }
    expect(max - min).toBeGreaterThan(0.03);
    expect(max - min).toBeLessThan(0.08);
    const walked = from - rig.player.position.z;
    const steps = rig.soundIds().filter((id) => id === 'stepMetal').length;
    expect(steps).toBeGreaterThanOrEqual(Math.floor(walked / CAMERA.STRIDE_WALK) - 1);
    expect(steps).toBeLessThanOrEqual(Math.ceil(walked / CAMERA.STRIDE_WALK) + 1);

    // On the grate further on the steps change their sound.
    rig.run(2);
    rig.clearLog();
    rig.run(1);
    expect(rig.soundIds().filter((id) => id === 'stepGrate').length).toBeGreaterThanOrEqual(2);
    expect(rig.soundIds()).not.toContain('stepMetal');

    // Aiming down sights: no bob (the footsteps go on).
    rig.player.setAds(1, 1.35, 0.6);
    rig.run(1);
    min = Infinity;
    max = -Infinity;
    for (let i = 0; i < 60; i++) {
      rig.step();
      min = Math.min(min, rig.player.eye.y);
      max = Math.max(max, rig.player.eye.y);
    }
    expect(max - min).toBeLessThan(0.002);

    // No footsteps in the air.
    rig.player.setAds(0, 1, 1);
    rig.player.launch({ x: 0, y: 12, z: -6 });
    rig.clearLog();
    rig.run(0.8);
    expect(rig.soundIds().filter((id) => id.startsWith('step'))).toEqual([]);
  });

  it('leans into a strafe and tilts through a slide', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    rig.move(1, 0);
    rig.run(0.6);
    // Strafing right leans right: negative roll.
    expect(rig.ctx.camera.rotation.z).toBeLessThan(-0.5 * CAMERA.STRAFE_ROLL);
    rig.move(-1, 0);
    rig.run(0.8);
    expect(rig.ctx.camera.rotation.z).toBeGreaterThan(0.5 * CAMERA.STRAFE_ROLL);
    rig.move(0, 1);
    rig.hold('sprint');
    rig.run(0.8);
    rig.press('crouch');
    rig.run(0.5);
    expect(rig.player.sliding).toBe(true);
    expect(Math.abs(rig.ctx.camera.rotation.z)).toBeGreaterThan(0.6 * CAMERA.SLIDE_ROLL);
    expect(rig.player.eye.y).toBeLessThan(PLAYER.CROUCH_EYE);
  });

  it('follows the FOV setting, kicks for sprint, dash and Overclock, and zooms for ADS', () => {
    const rig = createPlayerRig();
    rig.run(0.3);
    rig.settings.fov = 90;
    rig.ctx.events.emit('settings:changed', { key: 'fov', data: rig.settings });
    expect(rig.ctx.camera.fov).toBe(90);
    rig.move(0, 1);
    rig.run(1);
    // Walking leaves the FOV alone.
    expect(rig.player.fov).toBeCloseTo(90, 3);
    rig.hold('sprint');
    rig.run(1.2);
    expect(rig.player.fov).toBeGreaterThan(90 + CAMERA.FOV_SPRINT * 0.9);
    expect(rig.player.fov).toBeLessThan(90 + CAMERA.FOV_SPRINT + 0.01);
    rig.hold('sprint', false);
    rig.move(0, 0);
    rig.run(2);
    expect(rig.player.fov).toBeCloseTo(90, 1);

    rig.press('dash');
    rig.step();
    expect(rig.player.fov).toBeGreaterThan(90 + CAMERA.FOV_DASH * 0.8);
    rig.run(2);
    expect(rig.player.fov).toBeCloseTo(90, 1);

    ignite(rig);
    rig.run(1);
    expect(rig.player.fov).toBeCloseTo(90 + CAMERA.FOV_OVERCLOCK, 1);

    // ADS: the zoom divides the base FOV and the kicks fade out.
    rig.player.setAds(1, 2.5, 0.6);
    rig.step();
    expect(rig.player.fov).toBeCloseTo(90 / 2.5, 6);
    expect(rig.ctx.camera.fov).toBeCloseTo(36, 6);
    rig.player.setAds(0.5, 2.5, 0.6);
    rig.step();
    expect(rig.player.fov).toBeGreaterThan(36);
    expect(rig.player.fov).toBeLessThan(90);
  });

  it('does not move while the game is paused or perk-frozen', () => {
    const rig = createPlayerRig();
    rig.move(0, 1);
    rig.hold('sprint');
    rig.run(0.5);
    rig.player.addShake(1);
    rig.player.addRecoil(0.05, 0.01);
    rig.step();
    const snapshot = (): number[] => {
      const c = rig.ctx.camera;
      return [c.position.x, c.position.y, c.position.z, c.rotation.x, c.rotation.y, c.rotation.z, c.fov, rig.player.position.z, rig.player.shield];
    };
    const before = snapshot();
    rig.setMode('paused');
    rig.look(1, 1);
    rig.run(2);
    expect(snapshot()).toEqual(before);
    rig.setMode('playing');
    rig.time.setScale('perkSelect', 0);
    rig.run(2);
    expect(snapshot()).toEqual(before);
    rig.time.clearScale('perkSelect');
    rig.step();
    expect(snapshot()).not.toEqual(before);
  });
});

describe('lifecycle', () => {
  it('registers itself with combat as the player target and keeps its spheres on the body', () => {
    const rig = createPlayerRig();
    const target = rig.targets.get(rig.player.targetId);
    expect(target).toBeDefined();
    expect(target?.faction).toBe('player');
    expect(target?.center).toBe(rig.player.center);
    expect(target?.enemy).toBeNull();
    rig.player.teleport({ x: 3, y: 0, z: -4 });
    rig.run(0.2);
    expect(rig.player.center.x).toBe(3);
    expect(rig.player.center.y).toBeCloseTo(PLAYER.HEIGHT * 0.55, 6);
    const check = (): void => {
      const h = rig.player.height;
      let top = -Infinity;
      let bottom = Infinity;
      for (const s of target?.spheres ?? []) {
        expect(s.center.x).toBe(rig.player.position.x);
        expect(s.center.z).toBe(rig.player.position.z);
        top = Math.max(top, s.center.y + s.radius);
        bottom = Math.min(bottom, s.center.y - s.radius);
        // Every sphere is inside the bounding sphere.
        expect(s.center.distanceTo(rig.player.center) + s.radius).toBeLessThanOrEqual((target?.boundRadius ?? 0) + 1e-9);
      }
      expect(top).toBeCloseTo(rig.player.position.y + h, 6);
      expect(bottom).toBeCloseTo(rig.player.position.y, 6);
    };
    check();
    rig.hold('crouch');
    rig.run(0.2);
    expect(rig.player.center.y).toBeCloseTo(PLAYER.CROUCH_HEIGHT * 0.55, 6);
    check();
    rig.player.dispose();
    expect(rig.targets.has(rig.player.targetId)).toBe(false);
  });

  it('teleports: feet, zero velocity, optional view, camera at once', () => {
    const rig = createPlayerRig();
    rig.move(0, 1);
    rig.hold('sprint');
    rig.run(0.5);
    rig.player.addRecoil(0.05, 0);
    rig.player.teleport({ x: 10, y: 0, z: 10 }, 1.25, -0.5);
    expect(rig.player.position.toArray()).toEqual([10, 0, 10]);
    expect(rig.player.velocity.length()).toBe(0);
    expect(rig.player.yaw).toBe(1.25);
    expect(rig.player.pitch).toBe(-0.5);
    expect(rig.player.grounded).toBe(true);
    expect(rig.ctx.camera.position.x).toBe(10);
    expect(rig.ctx.camera.position.y).toBeCloseTo(PLAYER.EYE, 6);
    expect(rig.ctx.camera.rotation.y).toBe(1.25);
    // Without angles the view is kept.
    rig.player.teleport({ x: -4, y: 0, z: 2 });
    expect(rig.player.yaw).toBe(1.25);
    expect(rig.player.pitch).toBe(-0.5);
    // Into a low gap: the player arrives crouched.
    const low = createPlayerRig([box(-2, 1.3, -12, 2, 3, -8)]);
    low.player.teleport({ x: 0, y: 0, z: -10 });
    expect(low.player.crouching).toBe(true);
    expect(low.player.eye.y).toBeLessThan(1.3);
  });

  it('reset restores everything', () => {
    const rig = createPlayerRig();
    rig.start.position.set(4, 0, -6);
    rig.start.yaw = 2;
    // Make a mess.
    rig.mods.lastStand = 1;
    rig.mods.extraDashCharges = 1;
    rig.mods.maxHealthBonus = 25;
    rig.move(0.3, 1);
    rig.hold('sprint');
    rig.hold('crouch');
    rig.look(0.7, 0.4);
    rig.run(0.5);
    rig.press('dash');
    rig.press('jump');
    rig.run(0.2);
    rig.damage(100000, { knockback: 20 });
    rig.damage(120);
    rig.player.addOverclockCharge(100);
    rig.player.activateOverclock();
    rig.player.addOverclockCharge(40);
    rig.player.setSpeedMultiplier('hazard', 0.5);
    rig.player.setAds(1, 2.5, 0.6);
    rig.player.addRecoil(0.1, 0.05);
    rig.player.addShake(1);
    rig.ctx.events.emit('boss:defeated', { boss: {} as EventMap['boss:defeated']['boss'], position: new THREE.Vector3(), sequenceSeconds: 1 });
    rig.run(0.3);
    expect(rig.player.hp).toBeLessThan(100);
    rig.clearLog();

    rig.reset();
    const p = rig.player;
    expect(p.position.toArray()).toEqual([4, 0, -6]);
    expect(p.velocity.length()).toBe(0);
    expect(p.yaw).toBe(2);
    expect(p.pitch).toBe(0);
    expect(p.forward.x).toBeCloseTo(-Math.sin(2), 9);
    expect(p.grounded).toBe(true);
    expect(p.crouching).toBe(false);
    expect(p.sliding).toBe(false);
    expect(p.sprinting).toBe(false);
    expect(p.height).toBe(PLAYER.HEIGHT);
    expect(p.hp).toBe(100);
    expect(p.maxHp).toBe(100);
    expect(p.shield).toBe(100);
    expect(p.alive).toBe(true);
    expect(p.invulnerable).toBe(false);
    expect(p.lastStandCharges).toBe(0);
    expect(p.dash).toMatchObject({ charges: 1, maxCharges: 1, cooldownLeft: 0, active: false });
    expect(p.overclock).toMatchObject({ charge: 0, ready: false, active: false, timeLeft: 0 });
    expect(p.fov).toBe(78);
    expect(rig.time.getScale('overclock')).toBe(1);
    expect(rig.post.lowHealth).toBe(0);
    expect(rig.post.overclock).toBe(0);
    expect(rig.post.dashBlur).toBe(0);
    expect(rig.audio.muffle).toBe(0);
    expect(rig.targets.get(p.targetId)?.alive).toBe(true);
    const cam = rig.ctx.camera;
    expect(cam.position.toArray()).toEqual([4, PLAYER.EYE, -6]);
    expect([cam.rotation.x, cam.rotation.y, cam.rotation.z]).toEqual([0, 2, 0]);
    expect(cam.fov).toBe(78);
    // Reset is silent.
    expect(rig.sounds).toEqual([]);
    expect(rig.fx).toEqual([]);
    expect(rig.eventNames()).toEqual([]);

    // And the next run behaves like the first: speed multipliers and ADS are gone, damage hurts again.
    rig.move(0, 1);
    rig.run(0.5);
    expect(p.speed).toBeCloseTo(PLAYER.WALK, 3);
    rig.damage(30);
    expect(p.shield).toBe(70);
    // Idempotent.
    rig.reset();
    rig.reset();
    expect(p.hp).toBe(100);
    expect(p.position.toArray()).toEqual([4, 0, -6]);
  });

  it('starts with full vitals including the modifiers present at reset', () => {
    const rig = createPlayerRig();
    rig.mods.maxHealthBonus = 25;
    rig.mods.maxShieldBonus = 50;
    rig.player.reset();
    expect(rig.player.hp).toBe(125);
    expect(rig.player.shield).toBe(150);
  });

  it('stops listening after dispose', () => {
    const rig = createPlayerRig();
    rig.player.dispose();
    kill(rig, 'bulwark');
    expect(rig.player.overclock.charge).toBe(0);
  });
});
