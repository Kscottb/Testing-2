/**
 * Overclock: the charge meter, activation and the countdown. While it runs the world is slowed through
 * the player's own 'overclock' time-scale request; the player itself keeps running on unscaled time, so
 * the countdown here is in real play seconds and stops by itself while the game is paused or frozen.
 * Presentation (post level, loop, sounds, fx, events) is driven by the caller from the return values.
 */
import { PLAYER } from '../core/constants';
import { clamp } from '../core/math';
import type { GameContext, OverclockState } from '../core/types';

type MutableOverclock = { -readonly [K in keyof OverclockState]: OverclockState[K] };

export interface Overclock {
  readonly state: OverclockState;
  /** Add charge points (ctx.mods.overclockGainMul applied here). Returns true when it just became ready. */
  addCharge(points: number): boolean;
  /** Start if ready. Returns whether it started. */
  activate(): boolean;
  /** Count down. Returns true when the effect ran out during this update. */
  update(dt: number): boolean;
  /** Stop a running Overclock now (death, leaving the run). Returns whether one was running. */
  end(): boolean;
  /** Zero charge, nothing running, time scale released. */
  reset(): void;
}

const FULL = 100;

export function createOverclock(ctx: GameContext): Overclock {
  const state: MutableOverclock = {
    charge: 0,
    ready: false,
    active: false,
    timeLeft: 0,
    duration: PLAYER.OVERCLOCK_SECONDS,
  };

  const duration = (): number => {
    const bonus = Number.isFinite(ctx.mods.overclockDurationBonus) ? ctx.mods.overclockDurationBonus : 0;
    return Math.max(0.5, PLAYER.OVERCLOCK_SECONDS + bonus);
  };

  const stop = (): void => {
    state.active = false;
    state.timeLeft = 0;
    ctx.time.clearScale('overclock');
  };

  return {
    state,

    addCharge(points: number): boolean {
      // Nothing is gained while it burns (the contract's "no gain while active").
      if (state.active) return false;
      const gain = Number.isFinite(ctx.mods.overclockGainMul) ? Math.max(0, ctx.mods.overclockGainMul) : 1;
      const add = points * gain;
      if (!(add > 0)) return false;
      const was = state.ready;
      state.charge = clamp(state.charge + add, 0, FULL);
      state.ready = state.charge >= FULL;
      return state.ready && !was;
    },

    activate(): boolean {
      if (!state.ready || state.active) return false;
      state.active = true;
      state.ready = false;
      state.charge = 0;
      state.duration = duration();
      state.timeLeft = state.duration;
      // No expiry: this module ends it, so the request and the countdown can never drift apart.
      ctx.time.setScale('overclock', PLAYER.OVERCLOCK_SCALE);
      return true;
    },

    update(dt: number): boolean {
      if (!state.active) {
        state.duration = duration();
        return false;
      }
      if (dt > 0) state.timeLeft -= dt;
      if (state.timeLeft > 0) return false;
      stop();
      return true;
    },

    end(): boolean {
      if (!state.active) return false;
      stop();
      return true;
    },

    reset(): void {
      state.charge = 0;
      state.ready = false;
      state.active = false;
      state.timeLeft = 0;
      state.duration = duration();
      ctx.time.clearScale('overclock');
    },
  };
}
