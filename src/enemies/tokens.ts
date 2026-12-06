/**
 * The global attack-token budget: so the player is never shot by everything at once, and so that the
 * same few machines do not get every turn.
 *
 * FAIR ROTATION. A request that cannot be served joins a first-come queue and keeps its place for as
 * long as its owner keeps asking (at least every REQUEST_FRESH seconds — kinds ask every frame while
 * they want to attack). Free capacity goes to the head of the queue: a later request is refused while
 * an earlier one could be served instead. A heavy request that does not fit yet lets lighter ones pass
 * at first, but once it has waited STARVE_SECONDS it blocks everything behind it until the bank has
 * drained far enough. An empty bank admits any one request, however heavy, so a cost above the whole
 * budget can never dead-lock.
 *
 * Pure bookkeeping on plain number arrays: no allocation per call, no dependency on the game.
 */

/** A queued request is forgotten when its owner has not asked again for this long. */
export const REQUEST_FRESH = 0.6;
/** A queued request that still does not fit after this long reserves the capacity ahead of later ones. */
export const STARVE_SECONDS = 1.5;

export interface TokenBank {
  /** Sum of the weights currently held. */
  readonly inUse: number;
  /** Number of holders / of queued requests (tests, debug). */
  readonly holders: number;
  readonly waiting: number;
  holds(id: number): boolean;
  /**
   * Ask for `weight` out of `budget` at manager time `now`. True when the token is held afterwards
   * (asking again while holding is true; a weight <= 0 is always true and holds nothing).
   */
  tryAcquire(id: number, weight: number, budget: number, now: number): boolean;
  /** Give the token back and leave the queue. Returns whether a token was held. */
  release(id: number): boolean;
  /** Free every token and empty the queue. */
  releaseAll(): void;
  /** Free every token held for longer than `maxSeconds`; returns how many. */
  expire(now: number, maxSeconds: number): number;
}

export function createTokenBank(): TokenBank {
  // Holders, in the order they acquired.
  const holdId: number[] = [];
  const holdWeight: number[] = [];
  const holdSince: number[] = [];
  // Queue, oldest request first.
  const waitId: number[] = [];
  const waitWeight: number[] = [];
  const waitSince: number[] = [];
  const waitAsked: number[] = [];
  let inUse = 0;

  const removeHolder = (i: number): void => {
    inUse -= holdWeight[i] as number;
    const last = holdId.length - 1;
    for (let k = i; k < last; k++) {
      holdId[k] = holdId[k + 1] as number;
      holdWeight[k] = holdWeight[k + 1] as number;
      holdSince[k] = holdSince[k + 1] as number;
    }
    holdId.length = holdWeight.length = holdSince.length = last;
    if (last === 0) inUse = 0;
  };

  const removeWaiter = (i: number): void => {
    const last = waitId.length - 1;
    for (let k = i; k < last; k++) {
      waitId[k] = waitId[k + 1] as number;
      waitWeight[k] = waitWeight[k + 1] as number;
      waitSince[k] = waitSince[k + 1] as number;
      waitAsked[k] = waitAsked[k + 1] as number;
    }
    waitId.length = waitWeight.length = waitSince.length = waitAsked.length = last;
  };

  const bank: TokenBank = {
    get inUse(): number {
      return inUse;
    },
    get holders(): number {
      return holdId.length;
    },
    get waiting(): number {
      return waitId.length;
    },
    holds(id: number): boolean {
      return holdId.indexOf(id) >= 0;
    },

    tryAcquire(id: number, weight: number, budget: number, now: number): boolean {
      if (holdId.indexOf(id) >= 0) return true;
      if (!(weight > 0)) return true;
      // Requests whose owners went quiet lose their place.
      for (let i = waitId.length - 1; i >= 0; i--) {
        if (now - (waitAsked[i] as number) > REQUEST_FRESH) removeWaiter(i);
      }
      let at = waitId.indexOf(id);
      if (at < 0) {
        at = waitId.length;
        waitId.push(id);
        waitWeight.push(weight);
        waitSince.push(now);
        waitAsked.push(now);
      } else {
        waitWeight[at] = weight;
        waitAsked[at] = now;
      }
      const free = budget - inUse;
      const empty = holdId.length === 0;
      if (!(weight <= free || empty)) return false;
      // Anyone earlier in the queue with a claim on this capacity goes first.
      for (let i = 0; i < at; i++) {
        const fits = (waitWeight[i] as number) <= free || empty;
        if (fits || now - (waitSince[i] as number) >= STARVE_SECONDS) return false;
      }
      removeWaiter(at);
      holdId.push(id);
      holdWeight.push(weight);
      holdSince.push(now);
      inUse += weight;
      return true;
    },

    release(id: number): boolean {
      const queued = waitId.indexOf(id);
      if (queued >= 0) removeWaiter(queued);
      const held = holdId.indexOf(id);
      if (held < 0) return false;
      removeHolder(held);
      return true;
    },

    releaseAll(): void {
      holdId.length = holdWeight.length = holdSince.length = 0;
      waitId.length = waitWeight.length = waitSince.length = waitAsked.length = 0;
      inUse = 0;
    },

    expire(now: number, maxSeconds: number): number {
      let freed = 0;
      for (let i = holdId.length - 1; i >= 0; i--) {
        if (now - (holdSince[i] as number) > maxSeconds) {
          removeHolder(i);
          freed++;
        }
      }
      return freed;
    },
  };
  return bank;
}
