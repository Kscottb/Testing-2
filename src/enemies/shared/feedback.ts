/**
 * One-line sound and effect calls for kinds, on shared scratch option objects (nothing is allocated
 * per call, nothing is retained by fx or audio).
 *
 * OWNER RULE (core/types.ts, EnemyKindSoundId): idle, telegraph, attack and hurt sounds belong to the
 * actor — sayOwned() — and end with it. Everything that must ring out after the actor is gone — every
 * death sound, anything started in onKilled / updateDying or right before a self-kill — is say().
 */
import { clearFxOptions, makeFxOptions, makeSoundOptions } from '../../core/make';
import type { FxOptionsScratch } from '../../core/make';
import type { BeamHandle, EnemyKindFxId, EnemyKindSoundId, GameContext, LoopHandle, TelegraphHandle, Vec3Like } from '../../core/types';

const sound = makeSoundOptions();
const fx = makeFxOptions();

/** What a kind holds before it has started its loop (and after the loop was stopped for it). */
export const NO_LOOP: LoopHandle = Object.freeze({
  active: false,
  setPosition(): void {},
  setVolume(): void {},
  setPitch(): void {},
  stop(): void {},
});

/** What a kind holds while it shows no ground marker. */
export const NO_TELEGRAPH: TelegraphHandle = Object.freeze({
  active: false,
  setPosition(): void {},
  setRadius(): void {},
  setProgress(): void {},
  cancel(): void {},
});

/** What a kind holds while it draws no beam. */
export const NO_BEAM: BeamHandle = Object.freeze({
  active: false,
  set(): void {},
  setIntensity(): void {},
  setColor(): void {},
  stop(): void {},
});

/** Positional one-shot bound to the actor: cut when it dies, stands down or is removed. */
export function sayOwned(
  ctx: GameContext,
  id: EnemyKindSoundId,
  at: Vec3Like,
  owner: number,
  volume = 1,
  pitch = 1,
  priority = 1,
): void {
  sound.volume = volume;
  sound.pitch = pitch;
  sound.delay = 0;
  sound.priority = priority;
  sound.owner = owner;
  ctx.audio.playAt(id, at, sound);
}

/** Positional one-shot that outlives its actor (no owner). */
export function say(ctx: GameContext, id: EnemyKindSoundId, at: Vec3Like, volume = 1, pitch = 1, priority = 1): void {
  sound.volume = volume;
  sound.pitch = pitch;
  sound.delay = 0;
  sound.priority = priority;
  sound.owner = 0;
  ctx.audio.playAt(id, at, sound);
}

/** The shared effect options, reset to their defaults: fill in what differs, then call puff(). */
export function fxOptions(): FxOptionsScratch {
  return clearFxOptions(fx);
}

/** Spawn a kind effect with the shared options as they stand (call fxOptions() first to reset them). */
export function puff(ctx: GameContext, id: EnemyKindFxId, at: Vec3Like): void {
  ctx.fx.spawn(id, at, fx);
}

/** Spawn a kind effect with default options. */
export function burst(ctx: GameContext, id: EnemyKindFxId, at: Vec3Like, scale = 1): void {
  clearFxOptions(fx).scale = scale;
  ctx.fx.spawn(id, at, fx);
}
