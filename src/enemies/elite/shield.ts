/**
 * The bulwark's frontal energy shield as a pool of points: which hits it covers, how it soaks them, how
 * it breaks and how it comes back. Pure functions on a plain state object.
 */

export interface ShieldPool {
  /** Points left (0..max). */
  hp: number;
  max: number;
  /** Online: hits inside the arc are soaked. A broken shield stays offline until it has recharged. */
  up: boolean;
  /** Seconds since it last soaked a hit (online) or since it broke (offline). */
  quiet: number;
}

export function makeShieldPool(): ShieldPool {
  return { hp: 0, max: 0, up: false, quiet: 0 };
}

/** A full, online shield of `max` points. */
export function resetShield(pool: ShieldPool, max: number): ShieldPool {
  pool.max = max > 0 ? max : 0;
  pool.hp = pool.max;
  pool.up = pool.max > 0;
  pool.quiet = 0;
  return pool;
}

/**
 * Is a hit that arrives from the horizontal direction (fromX, fromZ) — pointing from the machine toward
 * the source — within `arc` radians of where a machine with this `yaw` faces? A hit without direction
 * is never covered.
 */
export function inShieldArc(yaw: number, fromX: number, fromZ: number, arc: number): boolean {
  const len = Math.sqrt(fromX * fromX + fromZ * fromZ);
  if (!(len > 1e-6)) return false;
  // Facing of yaw: (-sin, -cos).
  const cos = (-Math.sin(yaw) * fromX - Math.cos(yaw) * fromZ) / len;
  return cos >= Math.cos(arc);
}

/**
 * Take `amount` out of an online pool; returns what the shield soaked (the rest went through). The hit
 * that empties it breaks it: `up` turns false and the offline time starts.
 */
export function soakShield(pool: ShieldPool, amount: number): number {
  if (!pool.up || !(amount > 0) || !Number.isFinite(amount)) return 0;
  const soaked = amount < pool.hp ? amount : pool.hp;
  pool.hp -= soaked;
  pool.quiet = 0;
  if (pool.hp <= 1e-6) {
    pool.hp = 0;
    pool.up = false;
  }
  return soaked;
}

/**
 * Advance the recharge by `dt`: after `delay` quiet seconds the pool refills at `rate` points per
 * second. An offline shield comes back online once it holds `restore` (0..1) of its pool — not at the
 * first point, or the next stray bullet would break it again. Returns true in the step it comes back.
 */
export function regenShield(pool: ShieldPool, dt: number, delay: number, rate: number, restore: number): boolean {
  if (!(pool.max > 0) || !(dt > 0)) return false;
  pool.quiet += dt;
  if (pool.quiet < delay || pool.hp >= pool.max) return false;
  pool.hp = Math.min(pool.max, pool.hp + rate * dt);
  if (!pool.up && pool.hp >= pool.max * restore) {
    pool.up = true;
    pool.quiet = 0;
    return true;
  }
  return false;
}
