/**
 * One weapon slot: magazine, reserve and the reload state machine. Pure state — the arsenal decides when
 * to start, feed and stop it and turns its cues into sound, animation and events.
 *
 * Magazine reload (rifle, rail, launcher):   out -> in (the rounds are in the gun from here) -> ready.
 * Shell-by-shell reload (scattergun):        open -> one shell at a time -> close; every shell that
 *                                            clicked home stays, whatever interrupts the rest.
 */
import type { Modifiers, WeaponDef, WeaponId, WeaponState } from '../core/types';
import { MAGAZINE_RELOAD, ROUND_RELOAD } from './tuning';

export type ReloadPhase = 'none' | 'magazine' | 'open' | 'insert' | 'close';
/** What a reload step reports: the three audible stages, the moment rounds arrive, and the end. */
export type ReloadCue = 'first' | 'middle' | 'last' | 'loaded' | 'done';

export interface ReloadListener {
  (cue: ReloadCue): void;
}

export class WeaponSlot implements WeaponState {
  readonly id: WeaponId;
  unlocked = false;
  mag = 0;
  reserve = 0;
  charge = 0;

  phase: ReloadPhase = 'none';
  /** Seconds into the current phase and its length, both in reload time (already divided by the speed perk). */
  phaseTime = 0;
  phaseLength = 0;
  /** Seconds this reload has run and what it was planned to take (progress = elapsed / planned). */
  private elapsed = 0;
  private planned = 0;
  /** Stages of the current phase that already fired their cue (bit 0 first, 1 middle, 2 last). */
  private fired = 0;
  /** Shells pushed in during this reload (shell-by-shell). */
  shellsLoaded = 0;

  constructor(
    readonly def: Readonly<WeaponDef>,
    private readonly mods: Pick<Modifiers, 'magSizeMul' | 'reloadSpeedMul'>,
  ) {
    this.id = def.id;
  }

  get magSize(): number {
    const mul = Number.isFinite(this.mods.magSizeMul) ? this.mods.magSizeMul : 1;
    return Math.max(1, Math.round(this.def.magSize * mul));
  }

  get reserveMax(): number {
    return this.def.reserveMax;
  }

  get reloading(): boolean {
    return this.phase !== 'none';
  }

  get reloadProgress(): number {
    if (this.phase === 'none' || this.planned <= 0) return 0;
    const p = this.elapsed / this.planned;
    return p < 0 ? 0 : p > 1 ? 1 : p;
  }

  /** 0..1 inside the current phase (0 when idle). */
  get phaseProgress(): number {
    if (this.phase === 'none' || this.phaseLength <= 0) return 0;
    const p = this.phaseTime / this.phaseLength;
    return p < 0 ? 0 : p > 1 ? 1 : p;
  }

  /** Factory state of a locked slot. */
  clear(): void {
    this.unlocked = false;
    this.mag = 0;
    this.reserve = 0;
    this.charge = 0;
    this.stopReload();
  }

  /** Full magazine; the reserve is left alone. */
  fillMagazine(): void {
    this.mag = this.magSize;
    this.stopReload();
  }

  /** Unlock with a full magazine and the starting reserve. */
  grant(): void {
    this.unlocked = true;
    this.reserve = Math.min(this.def.reserveStart, this.def.reserveMax);
    this.charge = 0;
    this.fillMagazine();
  }

  /** Add reserve rounds; returns how many fitted. */
  addReserve(rounds: number): number {
    if (!this.unlocked || !(rounds > 0)) return 0;
    const gain = Math.min(Math.ceil(rounds), this.def.reserveMax - this.reserve);
    if (gain <= 0) return 0;
    this.reserve += gain;
    return gain;
  }

  /** A reload would do something. */
  get canReload(): boolean {
    return this.unlocked && this.phase === 'none' && this.mag < this.magSize && this.reserve > 0;
  }

  private speed(): number {
    const mul = this.mods.reloadSpeedMul;
    return Number.isFinite(mul) && mul > 0.05 ? mul : 1;
  }

  /** Seconds a reload started now would take (for 'weapon:reloadStart'). */
  estimateSeconds(): number {
    const per = this.def.reloadSeconds / this.speed();
    if (!this.def.reloadPerRound) return per;
    const shells = Math.max(0, Math.min(this.magSize - this.mag, this.reserve));
    return per * (ROUND_RELOAD.open + shells + ROUND_RELOAD.close);
  }

  /** Begin reloading; false when there is nothing to do. */
  startReload(): boolean {
    if (!this.canReload) return false;
    const per = this.def.reloadSeconds / this.speed();
    this.elapsed = 0;
    this.planned = this.estimateSeconds();
    this.phaseTime = 0;
    this.fired = 0;
    this.shellsLoaded = 0;
    if (this.def.reloadPerRound) {
      this.phase = 'open';
      this.phaseLength = per * ROUND_RELOAD.open;
    } else {
      this.phase = 'magazine';
      this.phaseLength = per;
    }
    return true;
  }

  /** Abandon the reload where it stands. Rounds that already arrived stay. Returns whether one was running. */
  stopReload(): boolean {
    const was = this.phase !== 'none';
    this.phase = 'none';
    this.phaseTime = 0;
    this.phaseLength = 0;
    this.elapsed = 0;
    this.planned = 0;
    this.fired = 0;
    this.shellsLoaded = 0;
    return was;
  }

  /** Move rounds from the reserve into the magazine; returns how many moved. */
  private load(rounds: number): number {
    const take = Math.max(0, Math.min(rounds, this.magSize - this.mag, this.reserve));
    this.mag += take;
    this.reserve -= take;
    return take;
  }

  private cue(bit: number, cue: ReloadCue, listener: ReloadListener): void {
    if ((this.fired & bit) !== 0) return;
    this.fired |= bit;
    listener(cue);
  }

  /** Advance the reload by `dt` seconds of the player's clock. Cues are reported in order. */
  stepReload(dt: number, listener: ReloadListener): void {
    if (this.phase === 'none' || !(dt >= 0)) return;
    // The speed perk is read live: a perk taken mid-reload speeds up the rest of it.
    const per = this.def.reloadSeconds / this.speed();
    let left = dt;
    // A phase boundary inside the step hands the remainder to the next phase.
    for (let guard = 0; guard < 64 && this.phase !== 'none'; guard++) {
      const room = this.phaseLength - this.phaseTime;
      const use = left < room ? left : room;
      this.phaseTime += use;
      this.elapsed += use;
      left -= use;
      const p = this.phaseLength > 0 ? this.phaseTime / this.phaseLength : 1;

      if (this.phase === 'magazine') {
        const spec = MAGAZINE_RELOAD[this.id];
        if (p >= spec.out) this.cue(1, 'first', listener);
        if (p >= spec.in && (this.fired & 2) === 0) {
          this.cue(2, 'middle', listener);
          this.load(this.magSize);
          listener('loaded');
        }
        if (p >= spec.ready) this.cue(4, 'last', listener);
        if (this.phaseTime < this.phaseLength) return;
        this.stopReload();
        listener('done');
        return;
      }

      if (this.phase === 'open') {
        this.cue(1, 'first', listener);
        if (this.phaseTime < this.phaseLength) return;
        this.enterInsert(per);
        continue;
      }

      if (this.phase === 'insert') {
        if (p >= ROUND_RELOAD.insertAt && (this.fired & 2) === 0) {
          this.fired |= 2;
          if (this.load(1) > 0) {
            this.shellsLoaded++;
            listener('middle');
            listener('loaded');
          }
        }
        if (this.phaseTime < this.phaseLength) return;
        if (this.mag < this.magSize && this.reserve > 0) this.enterInsert(per);
        else this.enterClose(per);
        continue;
      }

      // close
      this.cue(4, 'last', listener);
      if (this.phaseTime < this.phaseLength) return;
      this.stopReload();
      listener('done');
      return;
    }
  }

  private enterInsert(per: number): void {
    if (this.mag >= this.magSize || this.reserve <= 0) {
      this.enterClose(per);
      return;
    }
    this.phase = 'insert';
    this.phaseTime = 0;
    this.phaseLength = per;
    this.fired = 0;
  }

  private enterClose(per: number): void {
    this.phase = 'close';
    this.phaseTime = 0;
    this.phaseLength = per * ROUND_RELOAD.close;
    this.fired = 0;
    // The plan may have been off (a perk changed the magazine): the bar ends when the action closes.
    this.planned = this.elapsed + this.phaseLength;
  }
}
