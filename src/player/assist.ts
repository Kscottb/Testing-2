/**
 * Aim assist for gamepad and touch: look friction. While the crosshair rests on (or passes close to) a
 * visible enemy the view turns slower, which makes small corrections easier without ever moving the aim
 * by itself. Only active while ctx.input.aimAssist; mouse players never get it.
 */
import * as THREE from 'three';
import { COL } from '../core/constants';
import { damp, smoothstep } from '../core/math';
import type { EnemyHandle, GameContext } from '../core/types';
import { ASSIST } from './tuning';

export interface AimAssist {
  /** Advance and return the look multiplier (1 = no friction) for an aim ray from `eye` along unit `forward`. */
  update(dt: number, eye: THREE.Vector3, forward: THREE.Vector3): number;
  reset(): void;
}

export function createAimAssist(ctx: GameContext): AimAssist {
  let friction = 0;

  const scan = (eye: THREE.Vector3, forward: THREE.Vector3): number => {
    const list = ctx.enemies.list;
    let best = 0;
    let bestEnemy: EnemyHandle | null = null;
    for (let i = 0; i < list.length; i++) {
      const enemy = list[i];
      if (!enemy || !enemy.alive || enemy.spawning || enemy.dying) continue;
      const p = enemy.aimPoint;
      const dx = p.x - eye.x;
      const dy = p.y - eye.y;
      const dz = p.z - eye.z;
      const along = dx * forward.x + dy * forward.y + dz * forward.z;
      if (along < 0.5 || along > ASSIST.RANGE) continue;
      const off = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
      const radius = Math.max(0.35, enemy.radius);
      const weight = 1 - smoothstep(ASSIST.INNER, ASSIST.OUTER, off / radius);
      if (weight > best) {
        best = weight;
        bestEnemy = enemy;
      }
    }
    // One sight test, for the best candidate only.
    if (bestEnemy && !ctx.collision.lineOfSight(eye, bestEnemy.aimPoint, COL.SIGHT)) return 0;
    return best;
  };

  return {
    update(dt: number, eye: THREE.Vector3, forward: THREE.Vector3): number {
      if (!ctx.input.aimAssist) {
        friction = 0;
        return 1;
      }
      friction = damp(friction, scan(eye, forward) * ASSIST.FRICTION, ASSIST.RATE, dt);
      return 1 - friction;
    },
    reset(): void {
      friction = 0;
    },
  };
}
