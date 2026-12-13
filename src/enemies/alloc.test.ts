/**
 * Heap cost of the per-substep paths. The manager itself (iteration, zone and knockback upkeep, culling,
 * token upkeep) must allocate nothing at all. The three kinds allocate no objects, arrays or closures
 * either; what is left with them is number boxing where a fractional value crosses a call the optimiser
 * did not inline (the contract's own `nav.heightAt(x, z)` is one such place): short-lived garbage of
 * tens of bytes per enemy and substep. The ceilings below sit above that floor and below what a stray
 * `clone()`, array literal or closure per neighbour per substep would add, which is the regression
 * they exist to catch.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { makeHitSphere } from '../core/make';
import type { EnemyActor, EnemyBehavior, EnemyKind, EnemyType, GameContext } from '../core/types';
import { ALLOC_LIMIT_BYTES } from '../physics/heapmeter';
import { createEnemyRig } from './testkit';
import type { EnemyRig } from './testkit';

const STEP = 1 / 120;
const PACK = 6;
/** Substeps before a reading: enough for every update path to reach the optimising compiler. */
const WARM_UP_STEPS = 12000;

/**
 * What one whole substep may cost with a kind that allocates nothing, whatever the size of the pack: up
 * to four boxed numbers (the dt handed to update() is one; which others the optimiser keeps on the heap
 * varies from run to run). One boxed number per ENEMY would be 16 bytes times the pack.
 */
const STEP_OVERHEAD_BYTES = 4 * 16 + ALLOC_LIMIT_BYTES;
/** Pack size of the manager reading: large, so that a per-enemy cost towers over the per-step overhead. */
const CROWD = 24;

/**
 * Bytes of boxing garbage per enemy and substep a kind may produce while fighting / while frozen.
 * Measured when these were set: skitter 100 / 3, tick 20 / 3 (rolling under an unreachable player; about
 * 110 on open floor), riveter 190 / 67. The elite kinds, measured when their rows were added: wasp
 * 120 / 3, lancer 110 / 67, bulwark 50..125 / 35.
 */
const ACTIVE_CEILING = 360;
const FROZEN_CEILING = 128;

const heapUsed = (): number =>
  (globalThis as unknown as { process: { memoryUsage(): { heapUsed: number } } }).process.memoryUsage().heapUsed;

/** Median heap growth per substep over short rounds; a round that contains a collection is an outlier. */
function medianGrowth(rig: EnemyRig): number {
  const perStep: number[] = [];
  for (let round = 0; round < 25; round++) {
    const steps = 300 + ((round * 89) % 200);
    const before = heapUsed();
    for (let i = 0; i < steps; i++) rig.step(STEP);
    perStep.push(Math.abs(heapUsed() - before) / steps);
  }
  perStep.sort((a, b) => a - b);
  return perStep[perStep.length >> 1] as number;
}

/**
 * Heap bytes one whole substep of the rig costs (the method of physics/heapmeter with shorter rounds:
 * these readings are compared with a ceiling, not with zero). A reading at or above `limit` is taken
 * again, up to three in all, and the lowest counts: code that really allocates does so every time,
 * a compile that was still running in the background on a busy machine is over by the next reading.
 */
function bytesPerStep(rig: EnemyRig, limit: number): number {
  let best = Infinity;
  for (let attempt = 0; attempt < 3 && best >= limit; attempt++) best = Math.min(best, medianGrowth(rig));
  return best;
}

const leak: { value: unknown } = { value: 'tagged' };

/**
 * A kind that does the minimum a kind must do (place its aim point, sphere and root) and nothing else.
 * `leaky` makes it box exactly one number per update, the smallest leak there is: the positive control.
 */
function inertKind(type: EnemyType, leaky = false): EnemyKind {
  return {
    type,
    create(_ctx: GameContext, actor: EnemyActor): EnemyBehavior {
      actor.root.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial()));
      const body = makeHitSphere(0.5, 'body');
      actor.spheres.push(body);
      const place = (): void => {
        actor.aimPoint.set(actor.position.x, actor.position.y + 0.5, actor.position.z);
        body.center.copy(actor.aimPoint);
        actor.root.position.copy(actor.position);
        if (leaky) leak.value = actor.age + 0.5;
      };
      return {
        onSpawn: place,
        update: place,
        animate: place,
        onKilled(): void {},
        updateDying(): void {},
        onDespawn(): void {},
      };
    },
  };
}

/** A silent rig (nothing recorded, audio locked) with `count` of one type in a ring around the player. */
function quietPack(type: EnemyType, distance: number, count = PACK, kinds: EnemyKind[] = []): EnemyRig {
  const rig = createEnemyRig({ record: false, kinds });
  rig.audio.unlocked = false;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    expect(rig.spawn(type, 0.5 + Math.cos(angle) * distance, 0.5 + Math.sin(angle) * distance)).not.toBeNull();
  }
  // Past the arrival, into the steady state.
  rig.run(2, STEP);
  expect(rig.enemies.aliveCount).toBe(count);
  return rig;
}

function settle(rig: EnemyRig): void {
  for (let i = 0; i < WARM_UP_STEPS; i++) rig.step(STEP);
}

describe('per-substep heap cost', () => {
  it('the meter sees one boxed number per enemy and substep', () => {
    const rig = quietPack('skitter', 9, CROWD, [inertKind('skitter', true)]);
    settle(rig);
    expect(bytesPerStep(rig, 0)).toBeGreaterThan(8 * CROWD);
  });

  it('the manager allocates nothing per enemy, alive or frozen', () => {
    const rig = quietPack('skitter', 9, CROWD, [inertKind('skitter')]);
    settle(rig);
    expect(bytesPerStep(rig, STEP_OVERHEAD_BYTES)).toBeLessThan(STEP_OVERHEAD_BYTES);

    rig.debug.freezeAi = true;
    settle(rig);
    expect(bytesPerStep(rig, STEP_OVERHEAD_BYTES)).toBeLessThan(STEP_OVERHEAD_BYTES);
    expect(rig.enemies.aliveCount).toBe(CROWD);
    expect(rig.game.errors).toEqual([]);
  });

  it.each<[EnemyType, number]>([
    ['skitter', 9],
    ['tick', 14],
    ['riveter', 16],
    ['wasp', 18],
    ['lancer', 24],
    ['bulwark', 14],
  ])('a %s pack stays under the boxing ceiling, fighting and frozen', (type, distance) => {
    const rig = quietPack(type, distance);
    // Out of reach overhead: the melee packs keep hunting for the whole reading instead of dying or winning.
    rig.player.position.y = type === 'skitter' || type === 'tick' ? 6 : 0;
    settle(rig);
    expect(rig.enemies.aliveCount).toBe(PACK);
    expect(bytesPerStep(rig, ACTIVE_CEILING * PACK) / PACK).toBeLessThan(ACTIVE_CEILING);

    rig.debug.freezeAi = true;
    settle(rig);
    expect(bytesPerStep(rig, FROZEN_CEILING * PACK) / PACK).toBeLessThan(FROZEN_CEILING);
    expect(rig.enemies.aliveCount).toBe(PACK);
    expect(rig.game.errors).toEqual([]);
  });
});
