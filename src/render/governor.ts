/**
 * Dynamic-resolution governor (RenderSystem doc: DYNAMIC RESOLUTION). It owns exactly one number,
 * `scale`, and knows nothing about the renderer.
 */

export const GOVERNOR = {
  MIN_SCALE: 0.5,
  MAX_SCALE: 1,
  /** Below this frame rate the scale goes down, above UP_FPS it may go up. */
  DOWN_FPS: 52,
  UP_FPS: 58,
  /** Far below the target the governor takes the full step at once. */
  PANIC_FPS: 40,
  STEP: 0.05,
  PANIC_STEP: 0.1,
  /** Measuring window = the minimum time between two changes. */
  WINDOW_SECONDS: 1,
  /** Frames at least this long are hitches, not a frame rate. */
  HITCH_SECONDS: 0.1,
  /**
   * ... unless they come in an unbroken row of this many: a single long frame is a compile, a collection
   * or a tab switch, a run of them is a machine that cannot hold 10 fps — the one that needs the governor
   * most (core clamps realDt to 0.1 s, so without this rule it would never be measured at all).
   */
  SUSTAINED_HITCH_FRAMES: 5,
  /** Nothing is measured for this long after a mode change, a resize or a preset change. */
  SETTLE_SECONDS: 2,
  /** After a scale proved too expensive it is not tried again for this long (doubles up to the maximum). */
  RETRY_SECONDS: 8,
  RETRY_MAX_SECONDS: 64,
} as const;

/** Round to the 0.05 grid so the scale never drifts by float error. */
function grid(v: number): number {
  return Math.round(v * 20) / 20;
}

export class ResolutionGovernor {
  /** Current factor, MIN_SCALE .. 1. */
  scale = 1;

  private time = 0;
  private frames = 0;
  private settle: number = GOVERNOR.SETTLE_SECONDS;
  /** Scale that was too slow last time, and how long it stays off limits. */
  private blocked = Infinity;
  private blockedLeft = 0;
  private retry: number = GOVERNOR.RETRY_SECONDS;
  /** Seconds without a step down (a long calm run forgives the back-off). */
  private calm = 0;
  /** Length of the current unbroken run of hitch frames. */
  private hitches = 0;

  /** A mode change, resize, preset change or a hidden page: measure nothing for SETTLE_SECONDS. */
  disturb(): void {
    this.settle = GOVERNOR.SETTLE_SECONDS;
    this.time = 0;
    this.frames = 0;
    this.hitches = 0;
  }

  /** Back to full resolution with a clean history (the governor was switched off). */
  reset(): void {
    this.scale = 1;
    this.time = 0;
    this.frames = 0;
    this.settle = GOVERNOR.SETTLE_SECONDS;
    this.blocked = Infinity;
    this.blockedLeft = 0;
    this.retry = GOVERNOR.RETRY_SECONDS;
    this.calm = 0;
    this.hitches = 0;
  }

  /**
   * Feed one frame. `enabled` false (test mode, setting off) pins the scale to 1.
   * Returns true when the scale changed.
   */
  update(realDt: number, enabled: boolean): boolean {
    if (!enabled) {
      const changed = this.scale !== 1;
      if (changed || this.time > 0 || this.blocked !== Infinity) this.reset();
      return changed;
    }
    if (!(realDt > 0)) return false;
    if (this.blockedLeft > 0) this.blockedLeft = Math.max(0, this.blockedLeft - realDt);
    if (this.settle > 0) {
      this.settle = Math.max(0, this.settle - realDt);
      return false;
    }
    if (realDt >= GOVERNOR.HITCH_SECONDS) {
      // A hitch says nothing about the frame rate; a sustained run of them is the frame rate.
      if (++this.hitches < GOVERNOR.SUSTAINED_HITCH_FRAMES) return false;
    } else {
      this.hitches = 0;
    }
    this.time += realDt;
    this.frames++;
    this.calm += realDt;
    if (this.time < GOVERNOR.WINDOW_SECONDS) return false;

    const fps = this.frames / this.time;
    this.time = 0;
    this.frames = 0;
    const before = this.scale;

    if (fps < GOVERNOR.DOWN_FPS) {
      if (this.scale > GOVERNOR.MIN_SCALE) {
        const step = fps < GOVERNOR.PANIC_FPS ? GOVERNOR.PANIC_STEP : GOVERNOR.STEP;
        // The scale we are leaving was too expensive: stay below it for a while, longer every time.
        this.blocked = this.scale;
        this.blockedLeft = this.retry;
        this.retry = Math.min(GOVERNOR.RETRY_MAX_SECONDS, this.retry * 2);
        this.calm = 0;
        this.scale = Math.max(GOVERNOR.MIN_SCALE, grid(this.scale - step));
      }
    } else if (fps > GOVERNOR.UP_FPS && this.scale < GOVERNOR.MAX_SCALE) {
      const next = Math.min(GOVERNOR.MAX_SCALE, grid(this.scale + GOVERNOR.STEP));
      if (next < this.blocked || this.blockedLeft <= 0) {
        this.scale = next;
        if (next >= this.blocked) this.blocked = Infinity;
      }
    }
    if (this.calm > GOVERNOR.RETRY_MAX_SECONDS * 2) this.retry = GOVERNOR.RETRY_SECONDS;
    return this.scale !== before;
  }
}
