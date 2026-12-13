/**
 * Fire control: WHEN a shot leaves. Pure timing — no ammo, no aiming, no feedback. The owner tells it
 * what the finger does and gets `shoot()` calls back, as many as the elapsed time holds, so the rate of
 * fire is exact whatever the frame rate.
 */
import { MAX_SHOTS_PER_STEP } from './tuning';

export type TriggerMode = 'auto' | 'semi' | 'charge';

/** What the trigger needs from its owner. */
export interface TriggerHost {
  /** Is there a round for the next shot (magazine, or free ammo)? */
  hasRound(): boolean;
  /** Release one shot now. */
  shoot(): void;
  /** The trigger was pulled but nothing can leave (empty). Called once per attempt of a step. */
  dry(): void;
  /** A charge started building. */
  chargeStart(): void;
  /** A charge was abandoned before it completed (finger lifted, weapon blocked). */
  chargeCancel(): void;
}

/** The finger and the gun for one step. */
export interface TriggerFrame {
  mode: TriggerMode;
  /** Seconds between two shots (charge weapons: the minimum cycle after a shot). */
  interval: number;
  /** Seconds of hold for a full charge (charge mode). */
  chargeSeconds: number;
  /** Fire is held down. */
  held: boolean;
  /** A (buffered) press is waiting — what a semi-automatic trigger obeys. */
  pressed: boolean;
  /** The weapon cannot fire right now (switching, reloading, busy hands). */
  blocked: boolean;
}

export class Trigger {
  /** Seconds until the next shot may leave; <= 0 means ready. */
  cooldown = 0;
  /** 0..1 charge of a charge trigger. */
  charge = 0;
  charging = false;

  reset(): void {
    this.cooldown = 0;
    this.charge = 0;
    this.charging = false;
  }

  /** Impose a delay before the next shot (raise after a switch, interrupted reload). Never shortens one. */
  delay(seconds: number): void {
    if (seconds > this.cooldown) this.cooldown = seconds;
  }

  /** Drop a charge in progress; returns whether there was one. The owner decides about the feedback. */
  dropCharge(): boolean {
    const had = this.charging;
    this.charging = false;
    this.charge = 0;
    return had;
  }

  /** Advance by `dt` seconds (0 is fine) and release the shots that fall into it. */
  step(dt: number, frame: Readonly<TriggerFrame>, host: TriggerHost): void {
    // A gun that was ready before this step is ready "now"; one that became ready during it carries the
    // negative remainder, which is exactly the time it has been ready for.
    const wasReady = this.cooldown <= 0;
    const wasCharging = this.charging;
    this.cooldown = wasReady ? 0 : this.cooldown - dt;

    if (frame.blocked) {
      if (this.dropCharge()) host.chargeCancel();
      if (this.cooldown < 0) this.cooldown = 0;
      return;
    }
    const interval = frame.interval > 1e-4 ? frame.interval : 1e-4;

    if (frame.mode === 'auto') {
      let shots = 0;
      while (frame.held && this.cooldown <= 0 && shots < MAX_SHOTS_PER_STEP) {
        if (!host.hasRound()) {
          host.dry();
          break;
        }
        host.shoot();
        this.cooldown += interval;
        shots++;
      }
      // An idle gun keeps no debt: the next pull starts a fresh rhythm.
      if (this.cooldown < 0) this.cooldown = 0;
      return;
    }

    if (frame.mode === 'semi') {
      if (frame.pressed && this.cooldown <= 0) {
        if (host.hasRound()) {
          host.shoot();
          // A press is an event of "now": the cycle counts from it, not from when the gun became ready.
          this.cooldown = interval;
        } else {
          host.dry();
        }
      }
      if (this.cooldown < 0) this.cooldown = 0;
      return;
    }

    // --- charge: hold to build, fires by itself when full, lifting the finger cancels ---
    if (!frame.held) {
      if (this.dropCharge()) host.chargeCancel();
      if (this.cooldown < 0) this.cooldown = 0;
      return;
    }
    const chargeSeconds = frame.chargeSeconds > 1e-4 ? frame.chargeSeconds : 1e-4;
    // Seconds of this step in which the charge can build.
    let budget = wasCharging || wasReady ? dt : -this.cooldown;
    let shots = 0;
    while (this.cooldown <= 0 && shots < MAX_SHOTS_PER_STEP) {
      if (!host.hasRound()) {
        if (this.dropCharge()) host.chargeCancel();
        if (frame.pressed) host.dry();
        break;
      }
      if (!this.charging) {
        this.charging = true;
        this.charge = 0;
        host.chargeStart();
      }
      const need = (1 - this.charge) * chargeSeconds;
      if (budget < need) {
        this.charge += budget / chargeSeconds;
        budget = 0;
        break;
      }
      // Full inside this step: the shot leaves by itself and the rest of the step counts toward the cycle.
      budget -= need;
      this.charging = false;
      this.charge = 0;
      host.shoot();
      shots++;
      this.cooldown = interval - budget;
      // Only a step longer than a whole cycle gets here with time to spare.
      budget = this.cooldown < 0 ? -this.cooldown : 0;
    }
    if (!this.charging && this.cooldown < 0) this.cooldown = 0;
  }
}
