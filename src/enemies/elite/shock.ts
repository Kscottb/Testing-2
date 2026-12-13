/**
 * The bulwark's stomp as a moving front: a ring on the floor that grows from under the foot at a fixed
 * speed. The ground marker is drawn at the very radius these functions give, so what the player sees
 * coming is what hits him — and what he jumps over.
 */

/** Radius of the front `time` seconds after the slam. */
export function shockFront(time: number, startRadius: number, speed: number, maxRadius: number): number {
  const r = startRadius + speed * (time > 0 ? time : 0);
  return r < maxRadius ? r : maxRadius;
}

/**
 * Did the front, growing from `before` to `after` in this step, sweep over something `distance` metres
 * from the centre? `pad` is the half width of what is swept (it is caught as soon as the front touches
 * it, and for as long as the front is inside it).
 */
export function shockSweeps(before: number, after: number, distance: number, pad: number): boolean {
  return distance <= after + pad && distance >= before - pad;
}

/**
 * Does a front running along the floor at `ringY` reach feet at `feetY`? It is `height` metres tall —
 * a jump clears it — and it does not reach down a ledge of more than `drop` metres.
 */
export function shockReaches(ringY: number, feetY: number, height: number, drop = 1.2): boolean {
  const above = feetY - ringY;
  return above <= height && above >= -drop;
}
