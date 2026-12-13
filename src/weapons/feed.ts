/**
 * The seam between weapon logic and its first-person presentation.
 *   ViewFeed     what the arsenal publishes after every update; the view rig only READS it.
 *   ViewAnchors  view-space points of the posed viewmodel the logic needs for world-space effects
 *                (tracer start, casings ...); the rig keeps them current, the logic only reads them.
 * Logic never touches a mesh and the rig never decides anything, so the logic runs (and is tested) without
 * WebGL.
 */
import * as THREE from 'three';
import type { WeaponId } from '../core/types';
import type { ReloadPhase } from './slots';

export interface ViewFeed {
  /** Weapon whose model is in the hands (while the old one is being lowered: still the old one). */
  shown: WeaponId;
  /** 0 = up and ready .. 1 = lowered out of view (linear; the rig eases it). */
  lowered: number;
  /** A swap is in progress and the model is on its way DOWN. */
  lowering: boolean;
  /** 0 hip .. 1 aimed (already eased). */
  ads: number;
  /** 0..1 charge of the shown weapon. */
  charge: number;
  /** Shots released since the rig last looked, and seconds since the latest one (large when none yet). */
  shots: number;
  sinceShot: number;
  /** The action was worked since the rig last looked (pump). */
  cycles: number;
  /** Trigger pulled on an empty weapon since the rig last looked. */
  dryFires: number;
  reloadPhase: ReloadPhase;
  /** 0..1 inside the reload phase, 0..1 over the whole reload. */
  reloadPhaseProgress: number;
  reloadProgress: number;
  /** Shells pushed in during this shell-by-shell reload. */
  shellsLoaded: number;
  /** Seconds since the melee strike started (-1 = none) and whether it connected. */
  melee: number;
  meleeHit: boolean;
  /** Seconds since the grenade throw started (-1 = none) and whether the grenade has left the hand. */
  grenade: number;
  grenadeReleased: boolean;
  /** Rounds in the magazine of the shown weapon, its capacity and its reserve (diegetic readout). */
  mag: number;
  magSize: number;
  reserve: number;
}

export function makeViewFeed(): ViewFeed {
  return {
    shown: 'vector',
    lowered: 0,
    lowering: false,
    ads: 0,
    charge: 0,
    shots: 0,
    sinceShot: 99,
    cycles: 0,
    dryFires: 0,
    reloadPhase: 'none',
    reloadPhaseProgress: 0,
    reloadProgress: 0,
    shellsLoaded: 0,
    melee: -1,
    meleeHit: false,
    grenade: -1,
    grenadeReleased: false,
    mag: 0,
    magSize: 1,
    reserve: 0,
  };
}

/** View-space points (x right, y up, -z forward) of the presented weapon as it was posed last. */
export interface ViewAnchors {
  /** Tip of the barrel: tracers, beams, muzzle effects, projectile visual origin. */
  readonly muzzle: THREE.Vector3;
  /** Ejection port: casings. */
  readonly eject: THREE.Vector3;
  /** Rear vent of the weapon: back-blast. */
  readonly rear: THREE.Vector3;
  /** The left hand: where a thrown grenade leaves. */
  readonly hand: THREE.Vector3;
  /** Where the melee strike lands in front of the view. */
  readonly strike: THREE.Vector3;
}

/** Anchors of a weapon held at the hip — the stand-in until the rig poses a real model (and in tests). */
export function makeViewAnchors(): ViewAnchors {
  return {
    muzzle: new THREE.Vector3(0.18, -0.12, -0.9),
    eject: new THREE.Vector3(0.24, -0.1, -0.45),
    rear: new THREE.Vector3(0.22, -0.12, -0.1),
    hand: new THREE.Vector3(-0.2, -0.15, -0.55),
    strike: new THREE.Vector3(-0.05, -0.1, -0.8),
  };
}
