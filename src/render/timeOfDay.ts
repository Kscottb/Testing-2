/**
 * Blend between time-of-day looks on real time. Pure state: no three.js objects are touched here, the
 * render system reads `current` every frame.
 */
import { TIME_OF_DAY_IDS } from '../core/constants';
import type { TimeOfDayId } from '../core/types';
import { L, LOOKS, blendLooksBy, sunsFurtherApart } from './looks';
import type { BlendWeights, Look } from './looks';

/** Key-light directions further apart than this (radians) are not swept across the sky at full strength. */
const TRAVEL_ANGLE = 0.3;

/** Share of a travelling blend after which the key light is dark, and from which it comes back. */
const TRAVEL_OUT = 0.36;
const TRAVEL_IN = 0.64;

export class TimeOfDayBlend {
  /** The look drawn right now (possibly mid-blend). */
  readonly current: Look = new Float32Array(L.COUNT);
  /** The time of day being blended to. */
  target: TimeOfDayId = 'dusk';
  /** True while a blend is running. */
  blending = false;
  /**
   * 0..1 strength of the key light and its disc. Below 1 only while the light travels between two far
   * apart positions: it fades out, moves in the dark and fades back in, so shadows never sweep the deck.
   */
  sunDim = 1;
  /** Increments whenever `current` changed. */
  version = 0;

  private readonly from: Look = new Float32Array(L.COUNT);
  private to: Look = LOOKS.dusk;
  private t = 1;
  private duration = 0;
  private travels = false;
  /** Weights of the running blend (handed to blendLooksBy in fields). */
  private readonly weights: BlendWeights = { k: 0.5, directionK: 0.5 };

  constructor(private readonly looks: Readonly<Record<TimeOfDayId, Look>> = LOOKS) {
    this.to = looks.dusk;
    this.current.set(this.to);
  }

  /**
   * Start a blend toward `id` over `seconds` of real time (<= 0 snaps) from whatever is drawn right now.
   * Returns true when the target id changed.
   */
  set(id: TimeOfDayId, seconds = 0): boolean {
    if (!TIME_OF_DAY_IDS.includes(id)) return false;
    const changed = id !== this.target;
    this.target = id;
    this.to = this.looks[id];
    const s = Number.isFinite(seconds) ? seconds : 0;
    if (s <= 0) {
      this.current.set(this.to);
      this.from.set(this.to);
      this.t = 1;
      this.duration = 0;
      this.blending = false;
      this.travels = false;
      this.sunDim = 1;
      this.version++;
      return changed;
    }
    // Continue from the drawn state, including a key light that is dimmed for travel right now.
    this.from.set(this.current);
    this.from[L.SUN_INTENSITY] = (this.from[L.SUN_INTENSITY] as number) * this.sunDim;
    this.from[L.SUN_DISC] = (this.from[L.SUN_DISC] as number) * this.sunDim;
    this.sunDim = 1;
    this.t = 0;
    this.duration = s;
    this.blending = true;
    this.travels = sunsFurtherApart(this.from, this.to, TRAVEL_ANGLE);
    return changed;
  }

  /** Advance by `dt` real seconds. Returns true while the drawn look changed. */
  update(dt: number): boolean {
    if (!this.blending || !(dt > 0)) return false;
    this.t = Math.min(1, this.t + dt / this.duration);
    // The curves are written out (no helper takes or returns a fractional number per frame).
    const x = this.t;
    const k = x * x * x * (x * (x * 6 - 15) + 10);
    if (this.t >= 1) {
      this.current.set(this.to);
      this.blending = false;
      this.sunDim = 1;
    } else if (this.travels) {
      // The light fades out over the first part of the blend, moves in the dark, fades back in.
      let move = (k - TRAVEL_OUT) / (TRAVEL_IN - TRAVEL_OUT);
      move = move < 0 ? 0 : move > 1 ? 1 : move;
      let out = k / TRAVEL_OUT;
      out = out > 1 ? 1 : out;
      let back = (k - TRAVEL_IN) / (1 - TRAVEL_IN);
      back = back < 0 ? 0 : back;
      const fadeOut = 1 - out * out * (3 - 2 * out);
      const fadeIn = back * back * (3 - 2 * back);
      this.weights.k = k;
      this.weights.directionK = move * move * (3 - 2 * move);
      blendLooksBy(this.current, this.from, this.to, this.weights);
      this.sunDim = fadeOut > fadeIn ? fadeOut : fadeIn;
    } else {
      this.weights.k = k;
      this.weights.directionK = k;
      blendLooksBy(this.current, this.from, this.to, this.weights);
      this.sunDim = 1;
    }
    this.version++;
    return true;
  }
}
