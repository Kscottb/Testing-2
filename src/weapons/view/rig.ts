/**
 * The first-person rig: poses the gun in the hands and animates it — look lag, bob, jump and landing,
 * sprint carry, slide, aim, recoil, the cycling of every action, keyframed reloads, swaps, the melee
 * strike, the grenade toss and idle breathing. It reads the ViewFeed of the arsenal and the player's
 * state, decides nothing, and keeps the ViewAnchors (muzzle, ejection port ...) current for the logic.
 * Everything runs on the player's clock (unscaled dt), so the hands stay crisp during Overclock.
 */
import * as THREE from 'three';
import { PLAYER, WEAPON_IDS } from '../../core/constants';
import { TAU, clamp, clamp01, damp, lerp, wrapAngle } from '../../core/math';
import { PALETTE } from '../../core/palette';
import type { GameContext, WeaponId } from '../../core/types';
import { WEAPONS } from '../../data/weapons';
import type { ViewAnchors, ViewFeed } from '../feed';
import { GRENADE_THROW, MAGAZINE_RELOAD, MELEE_STRIKE, ROUND_RELOAD } from '../tuning';
import { createViewMaterials } from './materials';
import { buildViewModels } from './models';
import type { GunModel, HandPose } from './models';

export interface ViewRig {
  /** Back to the pristine pose with the feed's weapon in the hands. Silent. */
  reset(): void;
  /** Forget motion history (teleport, run start) so nothing whips. */
  snap(): void;
  update(dt: number): void;
  jumped(): void;
  landed(impactSpeed: number): void;
  dispose(): void;
}

interface Spring {
  x: number;
  v: number;
}

const FLASH_SECONDS = 0.055;
const ASPECT_REFERENCE = 16 / 9;

/** Where each gun goes while it is being fed: offset (m) and extra rotation (rad) on top of the hip pose. */
const RELOAD_POSE: Readonly<Record<WeaponId, readonly [number, number, number, number, number, number]>> = {
  vector: [-0.035, 0.035, 0.0, 0.24, 0.14, -0.46],
  breaker: [-0.06, 0.055, 0.02, 0.3, 0.12, -0.8],
  lance: [-0.035, 0.03, 0.02, 0.2, 0.12, -0.42],
  hornet: [-0.03, 0.02, 0.03, 0.16, 0.1, -0.26],
};

function stepSpring(s: Spring, target: number, stiffness: number, damping: number, dt: number): void {
  let left = dt;
  while (left > 1e-6) {
    const h = left < 1 / 120 ? left : 1 / 120;
    s.v += ((target - s.x) * stiffness - s.v * damping) * h;
    s.x += s.v * h;
    left -= h;
  }
}

/** Smooth 0..1 ramp between two times. */
function ramp(t: number, from: number, to: number): number {
  if (t <= from) return 0;
  if (t >= to) return 1;
  const u = (t - from) / (to - from);
  return u * u * (3 - 2 * u);
}

/** 0 -> 1 -> 0 hump over 0..1. */
function hump(u: number): number {
  return u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u);
}

export function createViewRig(ctx: GameContext, feed: ViewFeed, anchors: ViewAnchors): ViewRig {
  const mats = createViewMaterials();
  const models = buildViewModels(mats);
  const root = new THREE.Group();
  root.name = 'weapons';
  const arms = new THREE.Group();
  arms.name = 'arms';
  root.add(arms);
  for (const id of WEAPON_IDS) arms.add(models.guns[id].group);
  const { rightHand, leftHand, grenade } = models;
  arms.add(rightHand, leftHand);
  ctx.viewScene.add(root);
  // Compile everything against the view scene's lights now: nothing may hitch at the first swap or shot.
  for (const id of WEAPON_IDS) {
    const gun = models.guns[id];
    gun.group.visible = true;
    gun.flash.visible = true;
  }
  grenade.visible = true;
  mats.drawReadout(0, 1, 0);
  ctx.render.warm(root, 'view');
  for (const id of WEAPON_IDS) {
    const gun = models.guns[id];
    gun.group.visible = false;
    gun.flash.visible = false;
  }
  grenade.visible = false;

  let shown: GunModel = models.guns.vector;
  let time = 0;
  let prevYaw = 0;
  let prevPitch = 0;
  let hasPrev = false;
  let lagYaw = 0;
  let lagPitch = 0;
  let bobPhase = 0;
  let bobAmp = 0;
  let sprint = 0;
  let slide = 0;
  let air = 0;
  let reloadBlend = 0;
  let reloadKind: 'none' | 'magazine' | 'open' | 'insert' | 'close' = 'none';
  let reloadP = 0;
  let flashTime = 1;
  let flashSize = 1;
  let boltTime = 1;
  let pumpTime = 1;
  let rackTarget = 0;
  let rackAngle = 0;
  let heat = 0;
  let lastMag = -1;
  let lastSize = -1;
  let lastReserve = -1;
  const land: Spring = { x: 0, v: 0 };
  const kickZ: Spring = { x: 0, v: 0 };
  const kickP: Spring = { x: 0, v: 0 };
  const kickR: Spring = { x: 0, v: 0 };

  const gunPos = new THREE.Vector3();
  const p = new THREE.Vector3();
  const f = new THREE.Vector3();
  const n = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const f2 = new THREE.Vector3();
  const n2 = new THREE.Vector3();
  const bx = new THREE.Vector3();
  const by = new THREE.Vector3();
  const bz = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const glowColor = new THREE.Color();
  const playerGlow = new THREE.Color(PALETTE.player);

  const attach = (id: WeaponId): void => {
    shown.group.visible = false;
    shown.flash.visible = false;
    shown = models.guns[id];
    shown.group.visible = true;
    shown.partA.position.set(0, 0, 0);
    shown.partA.rotation.set(0, 0, 0);
    if (id === 'hornet') shown.partA.position.set(0, 0.04, -0.19);
    if (shown.partB) shown.partB.position.set(0, 0, 0);
    rackAngle = rackTarget = 0;
    boltTime = pumpTime = flashTime = 1;
    heat = 0;
    kickZ.x = kickZ.v = kickP.x = kickP.v = kickR.x = kickR.v = 0;
    reloadBlend = 0;
    reloadKind = 'none';
    lastMag = -1;
  };

  /** Place a hand: palm point `at`, forearm direction `fore`, back-of-hand direction `back` (arms space). */
  const placeHand = (hand: THREE.Mesh, mirrored: boolean, at: THREE.Vector3, fore: THREE.Vector3, back: THREE.Vector3): void => {
    bz.copy(fore);
    if (bz.lengthSq() < 1e-8) bz.set(0, 0, 1);
    bz.normalize();
    bx.copy(back);
    if (mirrored) bx.negate();
    bx.addScaledVector(bz, -bx.dot(bz));
    if (bx.lengthSq() < 1e-8) bx.set(1, 0, 0).addScaledVector(bz, -bz.x);
    bx.normalize();
    by.crossVectors(bz, bx);
    basis.makeBasis(bx, by, bz);
    hand.quaternion.setFromRotationMatrix(basis);
    hand.position.copy(at);
  };

  /** A hand's rest pose on the gun, carried into arms space (optionally shifted in gun space). */
  const holdPose = (pose: HandPose, dx: number, dy: number, dz: number, at: THREE.Vector3, fore: THREE.Vector3, back: THREE.Vector3): void => {
    const g = shown.group;
    at.set(pose.x + dx, pose.y + dy, pose.z + dz).applyMatrix4(g.matrix);
    fore.set(pose.fx, pose.fy, pose.fz).applyQuaternion(g.quaternion);
    back.set(pose.nx, pose.ny, pose.nz).applyQuaternion(g.quaternion);
  };

  const snap = (): void => {
    hasPrev = false;
    lagYaw = lagPitch = 0;
    land.x = land.v = 0;
    air = 0;
  };

  const update = (dt: number): void => {
    const player = ctx.player;
    if (feed.shown !== shown.id) attach(feed.shown);
    const gun = shown;
    const id = gun.id;
    const def = WEAPONS[id];
    time += dt;
    const ads = feed.ads;
    const hipShare = 1 - ads;

    // --- events since the last look -----------------------------------------------------------------
    if (feed.shots > 0) {
      const aimed = 1 - 0.4 * ads;
      for (let i = 0; i < feed.shots; i++) {
        kickZ.x = Math.min(kickZ.x + gun.kickBack * 0.55 * aimed, gun.kickBack * 2.2);
        kickZ.v += gun.kickBack * 9 * aimed;
        kickP.x = Math.min(kickP.x + gun.kickPitch * 0.5 * aimed, gun.kickPitch * 2.2);
        kickP.v += gun.kickPitch * 8 * aimed;
        kickR.v += ctx.cosmeticRng.range(-1, 1) * gun.kickPitch * 9;
      }
      flashTime = 0;
      boltTime = 0;
      heat = 1;
      flashSize = gun.flashScale * ctx.cosmeticRng.range(0.85, 1.2) * (1 - 0.45 * ads);
      gun.flash.rotation.z = ctx.cosmeticRng.next() * TAU;
      mats.setFlashVariant(ctx.cosmeticRng.int(0, 3));
      if (id === 'hornet') rackTarget += (Math.PI / 2) * feed.shots;
      feed.shots = 0;
    }
    if (feed.cycles > 0) {
      pumpTime = 0;
      feed.cycles = 0;
    }
    if (feed.dryFires > 0) {
      kickP.v -= 0.25;
      feed.dryFires = 0;
    }

    // --- motion state ---------------------------------------------------------------------------------
    if (hasPrev) {
      lagYaw = clamp(lagYaw + wrapAngle(player.yaw - prevYaw), -0.14, 0.14);
      lagPitch = clamp(lagPitch + (player.pitch - prevPitch), -0.14, 0.14);
    }
    prevYaw = player.yaw;
    prevPitch = player.pitch;
    hasPrev = true;
    lagYaw = damp(lagYaw, 0, 10, dt);
    lagPitch = damp(lagPitch, 0, 10, dt);
    const moving = player.grounded && !player.sliding ? clamp(player.speed / PLAYER.WALK, 0, 1.5) : 0;
    bobAmp = damp(bobAmp, moving, 9, dt);
    bobPhase = (bobPhase + player.speed * dt * 1.25 * (player.grounded ? 1 : 0)) % (TAU * 2);
    sprint = damp(sprint, player.sprinting && feed.reloadPhase === 'none' && feed.melee < 0 && feed.grenade < 0 ? 1 : 0, 9, dt);
    slide = damp(slide, player.sliding ? 1 : 0, 10, dt);
    air = damp(air, player.grounded ? 0 : clamp(-player.velocity.y * 0.003, -0.022, 0.03), 8, dt);
    stepSpring(land, 0, 150, 15, dt);
    stepSpring(kickZ, 0, 260, 24, dt);
    stepSpring(kickP, 0, 230, 20, dt);
    stepSpring(kickR, 0, 200, 16, dt);
    flashTime += dt;
    boltTime += dt;
    pumpTime += dt;
    heat = damp(heat, 0, 3.2, dt);

    // --- reload progress (held where it stopped while the pose blends out) ------------------------------
    if (feed.reloadPhase !== 'none') {
      reloadKind = feed.reloadPhase;
      reloadP = feed.reloadPhaseProgress;
    }
    reloadBlend = damp(reloadBlend, feed.reloadPhase !== 'none' ? 1 : 0, feed.reloadPhase !== 'none' ? 16 : 11, dt);
    if (reloadBlend < 0.002 && feed.reloadPhase === 'none') reloadKind = 'none';

    // --- the gun ----------------------------------------------------------------------------------------
    const aspect = clamp(ctx.viewCamera.aspect / ASPECT_REFERENCE, 0.6, 1.12);
    const hip = gun.hip;
    const lower = feed.lowered * feed.lowered * (3 - 2 * feed.lowered);
    const bobX = Math.cos(bobPhase) * 0.0065 * bobAmp;
    const bobY = -Math.abs(Math.sin(bobPhase)) * 0.009 * bobAmp;
    const swayShare = 1 - 0.72 * ads;
    const loose = 1 - 0.85 * ads;
    const carry = sprint * hipShare;
    const melee = feed.melee >= 0 ? ramp(feed.melee, 0.02, MELEE_STRIKE.CONTACT) * (1 - ramp(feed.melee, 0.17, MELEE_STRIKE.SECONDS)) : 0;
    const toss = feed.grenade >= 0 ? ramp(feed.grenade, 0, 0.09) * (1 - ramp(feed.grenade, 0.3, GRENADE_THROW.SECONDS)) : 0;
    const tilt = reloadBlend;
    const feedPose = RELOAD_POSE[id];

    gunPos.set(
      lerp(hip[0] * aspect, -gun.sight.x, ads),
      lerp(hip[1], -gun.sight.y, ads),
      lerp(hip[2], -gun.aimDistance - gun.sight.z, ads),
    );
    gunPos.x += lagYaw * 0.07 * swayShare + bobX * loose - 0.05 * carry - 0.03 * slide + feedPose[0] * tilt + 0.05 * melee + 0.03 * toss;
    gunPos.y +=
      -lagPitch * 0.06 * swayShare +
      bobY * loose +
      Math.sin(time * 1.7) * 0.0022 * loose +
      land.x * (1 - 0.6 * ads) +
      air * loose +
      kickP.x * 0.05 -
      0.035 * carry +
      0.015 * slide +
      feedPose[1] * tilt -
      0.05 * melee -
      0.03 * toss -
      0.3 * lower;
    gunPos.z += kickZ.x + 0.04 * carry + 0.05 * melee + 0.02 * toss + 0.07 * lower + feedPose[2] * tilt;
    let rx = hip[3] * hipShare - lagPitch * 0.5 * swayShare + kickP.x + land.x * 1.1 * loose + Math.sin(time * 1.7 + 0.6) * 0.004 * loose;
    let ry = hip[4] * hipShare - lagYaw * 0.55 * swayShare + 0.52 * carry - 0.16 * melee - 0.1 * toss + feedPose[4] * tilt;
    let rz = hip[5] * hipShare + kickR.x + lagYaw * 0.35 * swayShare + Math.sin(time * 0.9) * 0.003 * loose + 0.12 * carry - 0.32 * slide * hipShare;
    rx += -0.24 * carry - 0.8 * lower + feedPose[3] * tilt;
    rz += 0.28 * lower + feedPose[5] * tilt - 0.3 * melee - 0.12 * toss;
    if (feed.charge > 0) {
      // A charging rail rifle hums in the hands.
      const buzz = feed.charge * feed.charge * 0.0016;
      gunPos.x += ctx.cosmeticRng.range(-1, 1) * buzz;
      gunPos.y += ctx.cosmeticRng.range(-1, 1) * buzz;
      rz += ctx.cosmeticRng.range(-1, 1) * buzz * 4;
    }
    gun.group.position.copy(gunPos);
    gun.group.rotation.set(rx, ry, rz);
    gun.group.updateMatrix();
    // The scope picture is the UI's: past 0.9 the model is out of the way.
    gun.group.visible = !(def.scope && ads > 0.9);

    // --- moving parts and the left hand's job -----------------------------------------------------------
    let leftX = 0;
    let leftY = 0;
    let leftZ = 0;
    const blend = reloadBlend;
    if (id === 'vector' || id === 'lance') {
      const spec = MAGAZINE_RELOAD[id];
      const active = reloadKind === 'magazine' ? blend : 0;
      const away = ramp(reloadP, spec.out - 0.07, spec.out + 0.09) * (1 - ramp(reloadP, spec.in - 0.2, spec.in)) * active;
      const reach = ramp(reloadP, 0, spec.out - 0.02) * (1 - ramp(reloadP, spec.in + 0.03, spec.ready)) * active;
      const mag = id === 'vector' ? gun.partA : gun.partB;
      if (mag) {
        mag.position.set(0, -0.26 * away, 0.05 * away);
        mag.rotation.set(-0.5 * away, 0, 0);
      }
      // From the fore-end to the magazine and down with it.
      const magX = id === 'vector' ? 0 : 0;
      const magY = id === 'vector' ? -0.11 : -0.07;
      const magZ = id === 'vector' ? -0.105 : -0.075;
      leftX = (magX - gun.left.x) * reach;
      leftY = (magY - gun.left.y) * reach - 0.26 * away;
      leftZ = (magZ - gun.left.z) * reach + 0.05 * away;
      if (id === 'vector' && gun.partB) {
        const rack = reloadKind === 'magazine' ? hump((reloadP - spec.ready + 0.03) / 0.1) * active : 0;
        gun.partB.position.z = 0.03 * hump(boltTime / 0.07) + 0.04 * rack;
      }
      if (id === 'lance') {
        const charge = feed.charge;
        const buzz = charge * charge * 0.0014;
        gun.partA.position.set(ctx.cosmeticRng.range(-1, 1) * buzz, ctx.cosmeticRng.range(-1, 1) * buzz, 0.02 * hump(boltTime / 0.2));
        const level = charge * charge * 2.2 + heat * heat * 3;
        if (gun.glow) {
          gun.glow.visible = level > 0.02;
          gun.glow.scale.set(1 + 2.5 * charge + 2 * heat, 1, 1);
          mats.glow.color.copy(glowColor.copy(playerGlow).multiplyScalar(level));
        }
      }
    } else if (id === 'breaker') {
      let pump = hump(pumpTime / 0.24);
      if (blend > 0.001) {
        const port = reloadKind === 'open' ? ramp(reloadP, 0.1, 0.9) : reloadKind === 'close' ? 1 - ramp(reloadP, 0.05, 0.6) : reloadKind === 'insert' ? 1 : 0;
        // Fetch a shell from below, thumb it into the port, go back for the next.
        const fetch = reloadKind === 'insert' ? 1 - ramp(reloadP, 0.12, ROUND_RELOAD.insertAt - 0.08) + ramp(reloadP, ROUND_RELOAD.insertAt + 0.1, 1) : 0;
        leftY = (-0.055 * port - 0.075 * fetch) * blend;
        leftZ = (0.2 * port + 0.07 * fetch) * blend;
        leftX = 0.01 * fetch * blend;
        if (reloadKind === 'close') pump = Math.max(pump, hump((reloadP - 0.45) / 0.5) * blend);
      }
      gun.partA.position.z = 0.09 * pump;
      if (gun.partB) gun.partB.position.z = 0.05 * pump;
      leftZ += 0.09 * pump * (1 - (reloadKind === 'insert' || reloadKind === 'open' ? blend : 0));
    } else {
      // hornet: the rack indexes one tube per shot and slides out to be refilled.
      rackAngle = damp(rackAngle, rackTarget, 16, dt);
      const spec = MAGAZINE_RELOAD.hornet;
      const active = reloadKind === 'magazine' ? blend : 0;
      const open = ramp(reloadP, spec.out - 0.08, spec.out + 0.1) * (1 - ramp(reloadP, spec.ready - 0.12, spec.ready + 0.04)) * active;
      const feedIn = hump((reloadP - spec.in + 0.22) / 0.3) * active;
      gun.partA.position.set(0, 0.04, -0.19 - 0.1 * open);
      gun.partA.rotation.z = rackAngle + ramp(reloadP, spec.out, spec.in) * TAU * (reloadKind === 'magazine' ? 1 : 0);
      const reach = ramp(reloadP, 0.02, spec.out + 0.1) * (1 - ramp(reloadP, spec.in + 0.06, spec.ready)) * active;
      leftX = (-0.03 - gun.left.x) * reach;
      leftY = (0.0 - gun.left.y) * reach - 0.05 * (1 - feedIn) * reach;
      leftZ = (-0.52 - gun.left.z) * reach + 0.06 * feedIn * reach;
    }

    // --- hands ------------------------------------------------------------------------------------------
    holdPose(gun.right, 0, 0, 0, p, f, n);
    placeHand(rightHand, false, p, f, n);
    holdPose(gun.left, leftX, leftY, leftZ, p, f, n);
    if (feed.melee >= 0) {
      // Wind back, drive the fist through the centre of the view, recover.
      const back = ramp(feed.melee, 0, 0.035) * (1 - ramp(feed.melee, 0.035, MELEE_STRIKE.CONTACT));
      const reach = feed.meleeHit ? 0.52 : 0.6;
      p2.set(-0.03 - 0.1 * back, -0.085 + 0.02 * back, -reach + 0.3 * back + 0.06 * ramp(feed.melee, MELEE_STRIKE.CONTACT, 0.16));
      f2.set(-0.32, -0.38, 0.87);
      n2.set(-0.55, 0.8, 0.1);
      const w = ramp(feed.melee, 0, 0.05) * (1 - ramp(feed.melee, 0.2, MELEE_STRIKE.SECONDS));
      p.lerp(p2, w);
      f.lerp(f2, w);
      n.lerp(n2, w);
    } else if (feed.grenade >= 0) {
      // Cock the arm back at the left, sweep it forward through the release, come back to the gun.
      const t = feed.grenade;
      const sweep = ramp(t, GRENADE_THROW.RELEASE - 0.05, GRENADE_THROW.RELEASE + 0.07);
      p2.set(lerp(-0.3, -0.12, sweep), lerp(-0.1, 0.0, sweep), lerp(-0.3, -0.62, sweep));
      f2.set(lerp(-0.15, -0.3, sweep), lerp(-0.85, -0.35, sweep), lerp(0.5, 0.88, sweep));
      n2.set(-0.9, 0.2, 0.35);
      const w = ramp(t, 0, 0.08) * (1 - ramp(t, 0.3, GRENADE_THROW.SECONDS));
      p.lerp(p2, w);
      f.lerp(f2, w);
      n.lerp(n2, w);
    }
    placeHand(leftHand, true, p, f, n);
    anchors.hand.copy(p);
    grenade.visible = feed.grenade >= 0.03 && !feed.grenadeReleased;
    const armsShown = gun.group.visible;
    rightHand.visible = armsShown;
    leftHand.visible = armsShown;

    // --- muzzle flash -------------------------------------------------------------------------------------
    const flashing = flashTime < FLASH_SECONDS && armsShown;
    gun.flash.visible = flashing;
    if (flashing) {
      const u = flashTime / FLASH_SECONDS;
      gun.flash.scale.setScalar(flashSize * (0.75 + 0.6 * u));
      mats.flash.opacity = 1 - u * u;
    }

    // --- ammo screen (redrawn only when a number changed) -----------------------------------------------
    if (feed.mag !== lastMag || feed.magSize !== lastSize || feed.reserve !== lastReserve) {
      lastMag = feed.mag;
      lastSize = feed.magSize;
      lastReserve = feed.reserve;
      mats.drawReadout(lastMag, lastSize, lastReserve);
    }

    // --- anchors for the logic ----------------------------------------------------------------------------
    anchors.muzzle.copy(gun.muzzle).applyMatrix4(gun.group.matrix);
    anchors.eject.copy(gun.eject).applyMatrix4(gun.group.matrix);
    anchors.rear.copy(gun.rear).applyMatrix4(gun.group.matrix);
  };

  const rig: ViewRig = {
    reset(): void {
      attach(feed.shown);
      snap();
      time = 0;
      bobPhase = bobAmp = sprint = slide = 0;
      feed.shots = feed.cycles = feed.dryFires = 0;
      update(0);
    },
    snap,
    update,
    jumped(): void {
      land.v -= 0.42;
    },
    landed(impactSpeed: number): void {
      const speed = Number.isFinite(impactSpeed) ? impactSpeed : 0;
      land.v -= clamp(speed * 0.085, 0.2, 1.1);
    },
    dispose(): void {
      ctx.viewScene.remove(root);
      models.dispose();
      mats.dispose();
    },
  };
  attach('vector');
  return rig;
}
