/**
 * Attack tokens: the budget, fair rotation among those who keep asking, and every way the manager takes
 * a token back by itself.
 */
import { describe, expect, it } from 'vitest';
import { createEnemyRig, scriptedKind } from './testkit';
import { TOKEN_TIMEOUT_SECONDS } from './index';
import { createTokenBank, REQUEST_FRESH, STARVE_SECONDS } from './tokens';

describe('token bank', () => {
  it('never hands out more than the budget', () => {
    const bank = createTokenBank();
    expect(bank.tryAcquire(1, 1, 3, 0)).toBe(true);
    expect(bank.tryAcquire(2, 2, 3, 0)).toBe(true);
    expect(bank.tryAcquire(3, 1, 3, 0)).toBe(false);
    expect(bank.inUse).toBe(3);
    expect(bank.holders).toBe(2);
    expect(bank.waiting).toBe(1);
  });

  it('answers true to a holder asking again and to a free request', () => {
    const bank = createTokenBank();
    expect(bank.tryAcquire(1, 2, 2, 0)).toBe(true);
    expect(bank.tryAcquire(1, 2, 2, 1)).toBe(true);
    expect(bank.inUse).toBe(2);
    expect(bank.tryAcquire(9, 0, 2, 1)).toBe(true);
    expect(bank.holds(9)).toBe(false);
    expect(bank.inUse).toBe(2);
  });

  it('serves those who wait in the order they asked', () => {
    const bank = createTokenBank();
    let now = 0;
    const turns: number[] = [];
    bank.tryAcquire(1, 1, 1, now);
    // 2, 3 and 4 ask every frame; whoever holds gives the token back after a while.
    for (let frame = 0; frame < 400; frame++) {
      now += 1 / 60;
      for (const id of [4, 3, 2]) {
        if (!bank.holds(id) && bank.tryAcquire(id, 1, 1, now)) turns.push(id);
      }
      // Only the holder gives up: release() also means "I no longer want one" and leaves the queue.
      if (frame % 60 === 59) for (const id of [1, 2, 3, 4]) if (bank.holds(id)) bank.release(id);
    }
    // The first frame queued them as 4, 3, 2 — and that is the order they are served in, again and again.
    expect(turns.slice(0, 6)).toEqual([4, 3, 2, 4, 3, 2]);
  });

  it('takes a waiting request out of the queue when its owner releases', () => {
    const bank = createTokenBank();
    bank.tryAcquire(1, 1, 1, 0);
    bank.tryAcquire(2, 1, 1, 0);
    expect(bank.waiting).toBe(1);
    expect(bank.release(2)).toBe(false);
    expect(bank.waiting).toBe(0);
    expect(bank.release(1)).toBe(true);
    expect(bank.inUse).toBe(0);
  });

  it('does not let a newcomer jump the queue when capacity frees up', () => {
    const bank = createTokenBank();
    bank.tryAcquire(1, 1, 1, 0);
    expect(bank.tryAcquire(2, 1, 1, 0.1)).toBe(false);
    bank.release(1);
    expect(bank.tryAcquire(3, 1, 1, 0.2)).toBe(false);
    expect(bank.tryAcquire(2, 1, 1, 0.2)).toBe(true);
  });

  it('forgets a queued request whose owner stopped asking', () => {
    const bank = createTokenBank();
    bank.tryAcquire(1, 1, 1, 0);
    bank.tryAcquire(2, 1, 1, 0);
    bank.release(1);
    // 2 went quiet; much later 3 asks and is not held up by the stale claim.
    expect(bank.tryAcquire(3, 1, 1, REQUEST_FRESH + 0.2)).toBe(true);
    expect(bank.waiting).toBe(0);
  });

  it('lets light requests pass a heavy one at first, then reserves capacity for it', () => {
    const bank = createTokenBank();
    bank.tryAcquire(1, 2, 3, 0);
    let now = 0;
    // The heavy one (2) does not fit next to holder 1; a light one (1) does.
    expect(bank.tryAcquire(10, 2, 3, now)).toBe(false);
    expect(bank.tryAcquire(11, 1, 3, now)).toBe(true);
    bank.release(11);
    // Keep asking until the heavy request has starved: now the light one is refused although it fits.
    while (now < STARVE_SECONDS + 0.1) {
      now += 0.1;
      bank.tryAcquire(10, 2, 3, now);
    }
    expect(bank.tryAcquire(12, 1, 3, now)).toBe(false);
    bank.release(1);
    expect(bank.tryAcquire(10, 2, 3, now)).toBe(true);
  });

  it('admits one request above the whole budget into an empty bank', () => {
    const bank = createTokenBank();
    expect(bank.tryAcquire(1, 5, 2, 0)).toBe(true);
    expect(bank.tryAcquire(2, 1, 2, 0)).toBe(false);
    bank.release(1);
    expect(bank.inUse).toBe(0);
    expect(bank.tryAcquire(2, 1, 2, 0)).toBe(true);
  });

  it('expires tokens held too long and clears everything on releaseAll', () => {
    const bank = createTokenBank();
    bank.tryAcquire(1, 1, 3, 0);
    bank.tryAcquire(2, 1, 3, 5);
    expect(bank.expire(8.5, 8)).toBe(1);
    expect(bank.holds(1)).toBe(false);
    expect(bank.holds(2)).toBe(true);
    bank.tryAcquire(3, 3, 3, 9);
    bank.releaseAll();
    expect(bank.inUse).toBe(0);
    expect(bank.holders).toBe(0);
    expect(bank.waiting).toBe(0);
  });
});

describe('manager tokens', () => {
  const rigWith = () => {
    const kind = scriptedKind('riveter');
    const rig = createEnemyRig({ kinds: [kind] });
    rig.mods.attackTokens = 2;
    return rig;
  };

  it('uses the modifier budget and the kind\'s table cost by default', () => {
    const rig = rigWith();
    const a = rig.spawn('riveter', 5, 0, { instant: true })!;
    const b = rig.spawn('riveter', 8, 0, { instant: true })!;
    const c = rig.spawn('riveter', 11, 0, { instant: true })!;
    rig.step();
    expect(rig.enemies.tryAcquireAttackToken(a.id)).toBe(true);
    expect(rig.enemies.tryAcquireAttackToken(b.id)).toBe(true);
    expect(rig.enemies.tryAcquireAttackToken(c.id)).toBe(false);
    expect(rig.enemies.tokensInUse).toBe(2);
    expect(rig.enemies.tryAcquireAttackToken(a.id)).toBe(true);
    expect(rig.enemies.tokensInUse).toBe(2);
    rig.enemies.releaseAttackToken(a.id);
    expect(rig.enemies.tokensInUse).toBe(1);
    expect(rig.enemies.tryAcquireAttackToken(c.id)).toBe(true);
  });

  it('grants a cost of zero always and nothing to unknown, arriving or dead actors', () => {
    const rig = rigWith();
    const a = rig.spawn('riveter', 5, 0, { instant: true })!;
    const arriving = rig.spawn('riveter', 9, 0)!;
    rig.step();
    expect(rig.enemies.tryAcquireAttackToken(a.id, 0)).toBe(true);
    expect(rig.enemies.tokensInUse).toBe(0);
    expect(rig.enemies.tryAcquireAttackToken(12345)).toBe(false);
    expect(rig.enemies.tryAcquireAttackToken(arriving.id)).toBe(false);
    const id = a.id;
    rig.enemies.kill(id);
    expect(rig.enemies.tryAcquireAttackToken(id)).toBe(false);
  });

  it('refuses while enemies may not attack and while the asker is stunned', () => {
    const rig = rigWith();
    const a = rig.spawn('riveter', 5, 0, { instant: true })!;
    rig.step();
    rig.debug.freezeAi = true;
    expect(rig.enemies.tryAcquireAttackToken(a.id)).toBe(false);
    rig.debug.freezeAi = false;
    rig.hit(a.id, 1, { type: 'melee' });
    expect(a.stun).toBeGreaterThan(0);
    expect(rig.enemies.tryAcquireAttackToken(a.id)).toBe(false);
    rig.run(0.5);
    expect(rig.enemies.tryAcquireAttackToken(a.id)).toBe(true);
  });

  it('frees the token of an actor that dies, is stunned or is despawned', () => {
    const rig = rigWith();
    const a = rig.spawn('riveter', 5, 0, { instant: true })!;
    const b = rig.spawn('riveter', 8, 0, { instant: true })!;
    rig.step();
    rig.enemies.tryAcquireAttackToken(a.id);
    rig.enemies.tryAcquireAttackToken(b.id);
    rig.hit(a.id, 1, { type: 'rail' });
    expect(rig.enemies.tokensInUse).toBe(1);
    rig.hit(b.id, 1e6);
    expect(rig.enemies.tokensInUse).toBe(0);
    const c = rig.spawn('riveter', 11, 0, { instant: true })!;
    rig.run(0.5);
    rig.enemies.tryAcquireAttackToken(c.id);
    expect(rig.enemies.tokensInUse).toBe(1);
    rig.enemies.reset();
    expect(rig.enemies.tokensInUse).toBe(0);
  });

  it('frees every token the moment enemies have to stand down', () => {
    const rig = rigWith();
    const a = rig.spawn('riveter', 5, 0, { instant: true })!;
    rig.step();
    rig.enemies.tryAcquireAttackToken(a.id);
    rig.player.alive = false;
    rig.step();
    expect(rig.enemies.tokensInUse).toBe(0);
  });

  it('frees a token that was held for more than eight seconds', () => {
    const rig = rigWith();
    const a = rig.spawn('riveter', 5, 0, { instant: true })!;
    rig.step();
    rig.enemies.tryAcquireAttackToken(a.id);
    rig.run(TOKEN_TIMEOUT_SECONDS - 0.5, 1 / 30);
    expect(rig.enemies.tokensInUse).toBe(1);
    rig.run(1, 1 / 30);
    expect(rig.enemies.tokensInUse).toBe(0);
  });
});
