/**
 * A tiny state machine for enemy kinds: a state name, the previous one and the seconds spent in the
 * current state. Kinds branch on `state` in update() and call go() to change it.
 */
export class StateMachine<S extends string> {
  state: S;
  previous: S;
  /** Seconds spent in `state` (advanced by tick). */
  time = 0;
  /** Number of transitions since the last reset (tests, debugging). */
  transitions = 0;

  constructor(initial: S) {
    this.state = initial;
    this.previous = initial;
  }

  /** Back to `initial` as if nothing ever happened (a fresh spawn of a pooled actor). */
  reset(initial: S): void {
    this.state = initial;
    this.previous = initial;
    this.time = 0;
    this.transitions = 0;
  }

  /** Enter `next`. Entering the state it is already in restarts the timer. */
  go(next: S): void {
    this.previous = this.state;
    this.state = next;
    this.time = 0;
    this.transitions++;
  }

  is(state: S): boolean {
    return this.state === state;
  }

  tick(dt: number): void {
    this.time += dt;
  }
}
