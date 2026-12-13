/**
 * Shot / hit accounting of the four guns (the director turns it into accuracy).
 *   - hitscan, pellet and beam pulls are settled at fire time;
 *   - projectile pulls stay OPEN: each 'hit:confirmed' of that weapon credits the oldest open pull, and a
 *     pull nobody confirmed within PULL_EXPIRY_SECONDS is closed as a miss.
 * Grenades, melee and perk procs never count.
 */
import { WEAPON_IDS } from '../core/constants';
import type { WeaponId } from '../core/types';
import { PULL_CAPACITY, PULL_EXPIRY_SECONDS } from './tuning';

/** Fixed ring of expiry times, oldest first. */
class PullRing {
  private readonly expiry = new Float64Array(PULL_CAPACITY);
  private head = 0;
  count = 0;

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  push(expiresAt: number): void {
    // Full: the oldest pull gives way (it is the next to expire anyway).
    if (this.count === PULL_CAPACITY) this.shift();
    this.expiry[(this.head + this.count) % PULL_CAPACITY] = expiresAt;
    this.count++;
  }

  shift(): void {
    if (this.count === 0) return;
    this.head = (this.head + 1) % PULL_CAPACITY;
    this.count--;
  }

  /** Drop the pulls that expired by `now`. */
  expire(now: number): void {
    while (this.count > 0 && (this.expiry[this.head] as number) <= now) this.shift();
  }
}

export class ShotLedger {
  shotsFired = 0;
  shotsHit = 0;
  private readonly open: Record<WeaponId, PullRing>;

  constructor() {
    const open = {} as Record<WeaponId, PullRing>;
    for (const id of WEAPON_IDS) open[id] = new PullRing();
    this.open = open;
  }

  reset(): void {
    this.shotsFired = 0;
    this.shotsHit = 0;
    for (const id of WEAPON_IDS) this.open[id].clear();
  }

  /** A pull whose outcome is known at once. */
  settle(hit: boolean): void {
    this.shotsFired++;
    if (hit) this.shotsHit++;
  }

  /** A projectile pull: counted as a shot now, as a hit when confirmed. `now` in seconds of the player's clock. */
  openPull(weapon: WeaponId, now: number): void {
    this.shotsFired++;
    this.open[weapon].push(now + PULL_EXPIRY_SECONDS);
  }

  /** A hit of `weapon` was confirmed: credit its oldest open pull. Returns whether one was open. */
  confirm(weapon: WeaponId, now: number): boolean {
    const ring = this.open[weapon];
    ring.expire(now);
    if (ring.count === 0) return false;
    ring.shift();
    this.shotsHit++;
    return true;
  }

  /** Close the pulls that ran out of time. */
  update(now: number): void {
    for (let i = 0; i < WEAPON_IDS.length; i++) this.open[WEAPON_IDS[i] as WeaponId].expire(now);
  }

  /** Open pulls of one weapon (tests, debug). */
  openCount(weapon: WeaponId): number {
    return this.open[weapon].count;
  }
}
