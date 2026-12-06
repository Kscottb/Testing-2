/**
 * Health, shield, shield regeneration, last stand and the invulnerability windows. Pure bookkeeping:
 * what a hit did is reported in `outcome`, and the feedback module turns that into fx, sound and events.
 * Runs on the player clock (unscaled, pausable).
 */
import { PLAYER } from '../core/constants';
import { clearDamageResult, makeDamageResult } from '../core/make';
import type { DamageInfo, DamageResult, GameContext } from '../core/types';
import { VITALS } from './tuning';

/** What the last resolve() did (valid until the next one). */
export interface DamageOutcome {
  /** The hit changed health or shield. */
  applied: boolean;
  shieldDamage: number;
  healthDamage: number;
  /** The shield just reached 0. */
  shieldBroken: boolean;
  /** A lethal hit was survived through the last-stand perk. */
  lastStand: boolean;
  died: boolean;
}

/** What the last update() did. */
export interface VitalsEvents {
  /** Shield regeneration just started / just reached the maximum. */
  regenStarted: boolean;
  recharged: boolean;
  /** Health crossed the low-health threshold: +1 into it, -1 out of it, 0 unchanged. */
  lowChanged: number;
}

export interface Vitals {
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly maxShield: number;
  readonly alive: boolean;
  /** Dash i-frames, last-stand grace, god mode or a defeated boss. */
  readonly invulnerable: boolean;
  readonly lastStandCharges: number;
  /** Health is at or below the low-health threshold (and the player is alive). */
  readonly low: boolean;
  /** 0 at the threshold .. 1 with no health left (0 above the threshold). */
  readonly lowSeverity: number;
  /** The shield is regenerating right now. */
  readonly regenerating: boolean;
  readonly outcome: Readonly<DamageOutcome>;
  readonly events: Readonly<VitalsEvents>;
  /** Regeneration, timers and the low-health check. */
  update(dt: number): void;
  /** Resolve one hit (see PlayerSystem.takeDamage). Fills `outcome`; returns the reusable result. */
  resolve(info: Readonly<DamageInfo>): DamageResult;
  heal(amount: number): number;
  addShield(amount: number): number;
  /** Invulnerable for at least `seconds` from now. */
  protect(seconds: number): void;
  /** Nothing hurts from now until reset() (the boss is defeated). */
  setUntouchable(): void;
  /** Re-evaluate the low-health state; returns +1 / -1 / 0 like VitalsEvents.lowChanged. */
  checkLow(): number;
  reset(): void;
}

const EPS = 1e-6;

export function createVitals(ctx: GameContext): Vitals {
  const result = makeDamageResult();
  const outcome: DamageOutcome = {
    applied: false,
    shieldDamage: 0,
    healthDamage: 0,
    shieldBroken: false,
    lastStand: false,
    died: false,
  };
  const events: VitalsEvents = { regenStarted: false, recharged: false, lowChanged: 0 };

  let hp: number = PLAYER.MAX_HP;
  let shield: number = PLAYER.MAX_SHIELD;
  let alive = true;
  let sinceDamage = 1e6;
  let regenerating = false;
  let invuln = 0;
  let untouchable = false;
  let lastStandUsed = 0;
  let low = false;

  const finite = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
  const maxHp = (): number => Math.max(1, PLAYER.MAX_HP + finite(ctx.mods.maxHealthBonus, 0));
  const maxShield = (): number => Math.max(0, PLAYER.MAX_SHIELD + finite(ctx.mods.maxShieldBonus, 0));
  const lastStandCharges = (): number => Math.max(0, Math.floor(finite(ctx.mods.lastStand, 0)) - lastStandUsed);
  const invulnerable = (): boolean => ctx.debug.god || invuln > 0 || untouchable;

  const checkLow = (): number => {
    const now = alive && hp <= maxHp() * PLAYER.LOW_HEALTH;
    // Death is not a recovery: the state stays until reset.
    if (!alive || now === low) return 0;
    low = now;
    return now ? 1 : -1;
  };

  const clearOutcome = (): void => {
    outcome.applied = false;
    outcome.shieldDamage = 0;
    outcome.healthDamage = 0;
    outcome.shieldBroken = false;
    outcome.lastStand = false;
    outcome.died = false;
  };

  return {
    get hp(): number {
      return hp;
    },
    get maxHp(): number {
      return maxHp();
    },
    get shield(): number {
      return shield;
    },
    get maxShield(): number {
      return maxShield();
    },
    get alive(): boolean {
      return alive;
    },
    get invulnerable(): boolean {
      return invulnerable();
    },
    get lastStandCharges(): number {
      return lastStandCharges();
    },
    get low(): boolean {
      return low && alive;
    },
    get lowSeverity(): number {
      if (!low) return 0;
      const threshold = maxHp() * PLAYER.LOW_HEALTH;
      return threshold > 0 ? Math.min(1, Math.max(0, 1 - hp / threshold)) : 1;
    },
    get regenerating(): boolean {
      return regenerating;
    },
    outcome,
    events,

    update(dt: number): void {
      events.regenStarted = false;
      events.recharged = false;
      events.lowChanged = 0;
      if (!(dt > 0)) return;
      if (invuln > 0) invuln = Math.max(0, invuln - dt);
      if (!alive) return;
      // Maxima can move mid-run (perks) and never leave the pools above them.
      const mh = maxHp();
      const ms = maxShield();
      if (hp > mh) hp = mh;
      if (shield > ms) shield = ms;

      sinceDamage += dt;
      if (shield < ms - EPS) {
        const delay = PLAYER.SHIELD_DELAY * Math.max(0, finite(ctx.mods.shieldDelayMul, 1));
        if (sinceDamage >= delay) {
          if (!regenerating) {
            regenerating = true;
            events.regenStarted = true;
          }
          shield += PLAYER.SHIELD_REGEN * Math.max(0, finite(ctx.mods.shieldRegenMul, 1)) * dt;
          if (shield >= ms - EPS) {
            shield = ms;
            regenerating = false;
            events.recharged = true;
          }
        }
      } else {
        regenerating = false;
      }
      events.lowChanged = checkLow();
    },

    resolve(info: Readonly<DamageInfo>): DamageResult {
      clearDamageResult(result, info.part);
      clearOutcome();
      if (!alive) {
        result.absorbed = true;
        return result;
      }
      // The fight only hurts while it is being played; i-frames, god mode and a won fight absorb everything.
      if (ctx.game.mode !== 'playing' || invulnerable()) {
        result.absorbed = true;
        return result;
      }
      let amount = info.amount;
      if (!(amount > 0) || !Number.isFinite(amount)) return result;
      if (info.faction === 'enemy') amount *= Math.max(0, finite(ctx.mods.damageTakenMul, 1));
      if (!(amount > 0)) return result;

      const hadShield = shield > EPS;
      const shieldDamage = Math.min(shield, amount);
      shield -= shieldDamage;
      if (shield < EPS) shield = 0;
      const hpBefore = hp;
      let healthDamage = Math.min(hp, amount - shieldDamage);
      hp -= healthDamage;
      if (hp < EPS) hp = 0;

      outcome.applied = true;
      outcome.shieldBroken = hadShield && shield <= 0;
      if (hp <= 0) {
        if (lastStandCharges() > 0) {
          // Last stand: 1 hp, a full shield and a moment of grace.
          lastStandUsed++;
          hp = Math.min(1, maxHp());
          healthDamage = Math.max(0, hpBefore - hp);
          shield = maxShield();
          invuln = Math.max(invuln, VITALS.LAST_STAND_GRACE);
          outcome.lastStand = true;
          outcome.shieldBroken = false;
        } else {
          alive = false;
          outcome.died = true;
          result.killed = true;
        }
      }
      outcome.shieldDamage = shieldDamage;
      outcome.healthDamage = healthDamage;
      result.shieldDamage = shieldDamage;
      result.healthDamage = healthDamage;
      result.dealt = shieldDamage + healthDamage;
      result.absorbed = healthDamage <= 0;
      result.part = healthDamage <= 0 ? 'shield' : 'body';
      sinceDamage = 0;
      regenerating = false;
      return result;
    },

    heal(amount: number): number {
      if (!alive || !(amount > 0)) return 0;
      const gain = Math.min(amount, Math.max(0, maxHp() - hp));
      if (!(gain > 0)) return 0;
      hp += gain;
      return gain;
    },

    addShield(amount: number): number {
      if (!alive || !(amount > 0)) return 0;
      const ms = maxShield();
      const gain = Math.min(amount, Math.max(0, ms - shield));
      if (!(gain > 0)) return 0;
      shield += gain;
      if (shield >= ms - EPS) {
        shield = ms;
        regenerating = false;
      }
      return gain;
    },

    protect(seconds: number): void {
      if (seconds > invuln) invuln = seconds;
    },
    setUntouchable(): void {
      untouchable = true;
    },
    checkLow,

    reset(): void {
      hp = maxHp();
      shield = maxShield();
      alive = true;
      sinceDamage = 1e6;
      regenerating = false;
      invuln = 0;
      untouchable = false;
      lastStandUsed = 0;
      low = false;
      clearOutcome();
      clearDamageResult(result);
      events.regenStarted = false;
      events.recharged = false;
      events.lowChanged = 0;
    },
  };
}
