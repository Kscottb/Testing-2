/**
 * Perk procs the weapons own: chain-lightning arcs and explosive crit kills.
 *
 * Chain lightning: a direct hit of one of the four guns arcs from its primary target to the nearest
 * (1 + stacks) other enemies within CHAIN.RADIUS for CHAIN.DAMAGE_SHARE of the damage the pull put into
 * that target — at most once per pull per primary target, and never from perk, grenade or melee damage.
 * Hitscan, pellet and beam pulls call `chain` right after their rays; direct hits of projectiles are
 * only known from the enemy events, where applying damage would re-enter the emitter, so those are
 * queued and resolved at the start of the next weapons update.
 */
import * as THREE from 'three';
import { COL } from '../core/constants';
import { clearDamageInfo, makeDamageInfo, makeFxOptions, makeSoundOptions } from '../core/make';
import { safeNormalize } from '../core/math';
import { PALETTE } from '../core/palette';
import type { DamageInfo, EnemyHandle, ExplosionOptions, GameContext, LightningOptions, Vec3Like } from '../core/types';
import { CHAIN, EXPLOSIVE_CRIT } from './tuning';

interface QueuedArc {
  active: boolean;
  primaryId: number;
  amount: number;
  origin: THREE.Vector3;
}

export interface WeaponProcs {
  /** Arc from a primary target that took `amount` (attacker-side) damage at `origin`. Returns the number of arcs. */
  chain(primaryId: number, origin: Vec3Like, amount: number): number;
  /** Remember an arc for the next flush (safe from inside an event handler). */
  queueChain(primaryId: number, origin: Vec3Like, amount: number): void;
  /** Resolve the queued arcs. */
  flush(): void;
  /** A crit kill by the player at `position`: the explosive-crit blast (no-op without the perk). */
  explosiveCrit(position: Vec3Like, victimId: number): void;
  /** Forget queued arcs (reset). */
  clear(): void;
}

export function createWeaponProcs(ctx: GameContext): WeaponProcs {
  const info: DamageInfo = makeDamageInfo();
  const fxOpts = makeFxOptions();
  const soundOpts = makeSoundOptions();
  const nearby: EnemyHandle[] = [];
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  /** Ids already struck by the proc being resolved. */
  const taken: number[] = [];
  const boltOpts: LightningOptions = { color: PALETTE.player, branches: 1, light: false, width: 0.09, seconds: 0.2 };
  const blast: ExplosionOptions = {
    position: new THREE.Vector3(),
    radius: EXPLOSIVE_CRIT.RADIUS,
    damage: 0,
    faction: 'player',
    ownerId: 0,
    excludeId: 0,
    selfDamageMul: 0,
    weapon: 'explosiveCrit',
    knockback: EXPLOSIVE_CRIT.KNOCKBACK,
    visual: 'small',
  };
  const queue: QueuedArc[] = [];
  for (let i = 0; i < CHAIN.QUEUE; i++) queue.push({ active: false, primaryId: 0, amount: 0, origin: new THREE.Vector3() });

  const chain = (primaryId: number, origin: Vec3Like, amount: number): number => {
    const stacks = Math.floor(ctx.mods.chainLightning);
    if (!(stacks > 0) || !(amount > 0)) return 0;
    const arcs = 1 + stacks;
    from.set(origin.x, origin.y, origin.z);
    const count = ctx.enemies.queryRadius(from, CHAIN.RADIUS, nearby);
    taken.length = 0;
    let struck = 0;
    for (let n = 0; n < arcs; n++) {
      // Nearest enemy not struck yet that the arc can reach.
      let best: EnemyHandle | null = null;
      let bestDistSq = Infinity;
      for (let i = 0; i < count; i++) {
        const enemy = nearby[i] as EnemyHandle;
        if (enemy.id === primaryId || !enemy.alive || enemy.spawning || enemy.dying) continue;
        if (taken.indexOf(enemy.id) >= 0) continue;
        const d = from.distanceToSquared(enemy.aimPoint);
        if (d < bestDistSq) {
          bestDistSq = d;
          best = enemy;
        }
      }
      if (!best) break;
      taken.push(best.id);
      to.copy(best.aimPoint);
      // An arc does not jump through a wall; the next nearest gets its chance instead.
      if (!ctx.collision.lineOfSight(from, to, COL.PROJECTILE)) {
        n--;
        continue;
      }
      clearDamageInfo(info);
      info.amount = amount * CHAIN.DAMAGE_SHARE;
      info.type = 'chain';
      info.faction = 'player';
      info.sourceId = ctx.player.targetId;
      info.weapon = 'chainLightning';
      info.point.copy(to);
      info.dir.subVectors(to, from);
      safeNormalize(info.dir, 0, 1, 0);
      info.knockback = CHAIN.KNOCKBACK;
      ctx.fx.lightningBolt(from, to, boltOpts);
      fxOpts.normal.copy(info.dir).negate();
      fxOpts.dir.copy(info.dir);
      fxOpts.scale = 1;
      fxOpts.clock = 'world';
      ctx.fx.spawn('chainArc', to, fxOpts);
      ctx.combat.applyDamage(best.id, info);
      struck++;
    }
    nearby.length = 0;
    if (struck > 0) {
      soundOpts.volume = 0.9;
      soundOpts.pitch = 1;
      soundOpts.delay = 0;
      soundOpts.priority = 2;
      ctx.audio.play('chainZap', soundOpts);
    }
    return struck;
  };

  return {
    chain,
    queueChain(primaryId: number, origin: Vec3Like, amount: number): void {
      if (!(ctx.mods.chainLightning > 0) || !(amount > 0)) return;
      for (let i = 0; i < queue.length; i++) {
        const slot = queue[i] as QueuedArc;
        if (slot.active) continue;
        slot.active = true;
        slot.primaryId = primaryId;
        slot.amount = amount;
        slot.origin.set(origin.x, origin.y, origin.z);
        return;
      }
    },
    flush(): void {
      for (let i = 0; i < queue.length; i++) {
        const slot = queue[i] as QueuedArc;
        if (!slot.active) continue;
        slot.active = false;
        chain(slot.primaryId, slot.origin, slot.amount);
      }
    },
    explosiveCrit(position: Vec3Like, victimId: number): void {
      const stacks = ctx.mods.explosiveCrits;
      if (!(stacks > 0)) return;
      (blast.position as THREE.Vector3).set(position.x, position.y, position.z);
      blast.damage = EXPLOSIVE_CRIT.DAMAGE_PER_STACK * stacks;
      blast.ownerId = ctx.player.targetId;
      blast.excludeId = victimId;
      // Queued by combat and resolved in its own update: safe from inside the kill event.
      ctx.combat.explode(blast);
    },
    clear(): void {
      for (let i = 0; i < queue.length; i++) (queue[i] as QueuedArc).active = false;
      nearby.length = 0;
      taken.length = 0;
    },
  };
}
