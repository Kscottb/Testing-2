/**
 * Weapons: the four guns, the grenade and the melee strike — their logic (arsenal.ts and the pure
 * modules around it) and their first-person presentation (view/). This file only wires the two to the
 * game: lifecycle, events and the public WeaponSystem surface.
 */
import type { EventName, GameContext, GameMode, Unsubscribe, WeaponId, WeaponState, WeaponSystem } from '../core/types';
import { Arsenal } from './arsenal';
import { makeViewAnchors } from './feed';
import { createViewRig } from './view/rig';
import type { ViewRig } from './view/rig';

export function createWeaponSystem(ctx: GameContext): WeaponSystem {
  const anchors = makeViewAnchors();
  const arsenal = new Arsenal(ctx, anchors);
  const subscriptions: Unsubscribe[] = [];
  let rig: ViewRig | null = null;

  const listen = <K extends EventName>(name: K, handler: Parameters<typeof ctx.events.on<K>>[1]): void => {
    subscriptions.push(ctx.events.on(name, handler));
  };

  const system: WeaponSystem = {
    weapons: arsenal.slots as Readonly<Record<WeaponId, WeaponState>>,
    get current(): WeaponState {
      return arsenal.current;
    },
    get switching(): boolean {
      return arsenal.switching;
    },
    get grenades(): number {
      return arsenal.extras.grenades;
    },
    get grenadeCap(): number {
      return arsenal.extras.grenadeCap;
    },
    get meleeCooldown(): number {
      return arsenal.extras.meleeCooldown;
    },
    get spread(): number {
      return arsenal.spread;
    },
    get adsAmount(): number {
      return arsenal.ads;
    },
    get shotsFired(): number {
      return arsenal.ledger.shotsFired;
    },
    get shotsHit(): number {
      return arsenal.ledger.shotsHit;
    },
    unlock(id: WeaponId, equip = false): void {
      arsenal.unlock(id, equip);
    },
    switchTo(id: WeaponId): boolean {
      return arsenal.switchTo(id);
    },
    addAmmo(id: WeaponId | 'all', amount: number, asFraction = false): number {
      return arsenal.addAmmo(id, amount, asFraction);
    },
    refill(): void {
      arsenal.refill();
    },
    addGrenades(count: number): number {
      return arsenal.extras.addGrenades(count);
    },

    init(): void {
      rig = createViewRig(ctx, arsenal.feed, anchors);
      // Projectile pulls are settled when combat confirms what the rocket did.
      listen('hit:confirmed', (e) => arsenal.hitConfirmed(e.weapon));
      // Direct rocket hits are only known from the enemy events (chain lightning).
      listen('enemy:damaged', (e) => arsenal.enemyStruck(e.enemy.id, e.enemy.aimPoint, e.info, e.result.dealt));
      listen('enemy:killed', (e) => {
        arsenal.enemyStruck(e.enemy.id, e.position, e.info, e.info.amount);
        if (e.byPlayer && e.crit) arsenal.critKill(e.position, e.enemy.id, e.weapon);
      });
      listen('player:jumped', () => rig?.jumped());
      listen('player:landed', (e) => rig?.landed(e.impactSpeed));
    },
    reset(): void {
      arsenal.reset();
      rig?.reset();
    },
    update(dt: number): void {
      arsenal.update(dt);
      rig?.update(dt);
    },
    onModeChange(mode: GameMode, prev: GameMode): void {
      if (mode !== 'playing' && mode !== 'paused') {
        // Our update stops here: hand the aim coupling, our post level and the charge loop back.
        arsenal.standDown();
      } else if (mode === 'playing' && prev !== 'paused') {
        arsenal.raise();
        rig?.snap();
      }
    },
    dispose(): void {
      for (const off of subscriptions) off();
      subscriptions.length = 0;
      arsenal.standDown();
      rig?.dispose();
      rig = null;
    },
  };
  return system;
}
