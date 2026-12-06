/**
 * Spatial hash over the live enemies and the separation ("push apart") maths built on it.
 *
 * The hash is rebuilt once per substep (and whenever the set of actors changes); positions are read live
 * from the actors during a query, the hash only narrows down the candidates. Bosses are never inserted:
 * nothing pushes them and they push nothing.
 */
import { MAX_ENEMIES } from '../core/constants';
import type { Vec3Like } from '../core/types';

/** What the hash needs from an actor (ManagedActor satisfies it). */
export interface SpatialBody {
  readonly id: number;
  readonly position: Vec3Like;
  readonly aimPoint: Vec3Like;
  readonly radius: number;
  readonly height: number;
  readonly alive: boolean;
  readonly spawning: boolean;
  readonly isBoss: boolean;
  readonly def: { readonly mass: number };
  cellX: number;
  cellZ: number;
  hashNext: number;
  hashed: boolean;
}

/** Edge of a hash cell in metres. */
export const CELL_SIZE = 3;
/** Extra gap two hulls keep between each other in the integrators' size-aware mode. */
export const PERSONAL_SPACE = 0.25;
/** How far an actor may have moved since the last rebuild and still be found (m). */
const STALE_MARGIN = 0.75;
const BUCKETS = 256;
/** Golden angle: spreads the fallback directions of exactly stacked units. */
const GOLDEN = 2.399963229728653;

function bucketOf(cx: number, cz: number): number {
  // Two large odd primes; the table size is a power of two.
  return ((cx * 73856093) ^ (cz * 19349663)) & (BUCKETS - 1);
}

export interface SpatialHash {
  /** Re-insert every live, landed, non-boss body of `bodies[0..count-1]`. */
  rebuild(bodies: readonly SpatialBody[], count: number): void;
  /**
   * Push-away vector for `self` from its neighbours into `out` (XZ, y = 0, length 0..1).
   *   radius > 0  — LITERAL mode: every neighbour whose centre is within `radius` (XZ) pushes with
   *                 weight 1 - d / radius.
   *   radius <= 0 — SIZE-AWARE mode (the integrators): a neighbour pushes while the hulls are closer
   *                 than PERSONAL_SPACE, i.e. d < self.radius + other.radius + PERSONAL_SPACE, weighted
   *                 by the mass ratio so a heavy frame shoves light units aside and barely yields.
   * Units on different levels (no vertical overlap) ignore each other. Returns `out`.
   */
  push<T extends Vec3Like>(self: SpatialBody, radius: number, out: T): T;
  /** Largest hull radius inserted by the last rebuild. */
  readonly maxRadius: number;
}

export function createSpatialHash(): SpatialHash {
  const heads = new Int16Array(BUCKETS).fill(-1);
  /**
   * Bodies of the last rebuild by insertion index (the chain links are indices into it). Only the first
   * `used` entries count: the array is never shortened, because a JS array that is emptied and refilled
   * every substep allocates a new backing store every substep.
   */
  const items: SpatialBody[] = [];
  let used = 0;
  /** In an object, not a captured `let`: writing a fraction to a closure variable allocates. */
  const stats = { maxRadius: 0 };

  const hash: SpatialHash = {
    get maxRadius(): number {
      return stats.maxRadius;
    },

    rebuild(bodies: readonly SpatialBody[], count: number): void {
      heads.fill(-1);
      for (let i = 0; i < used; i++) (items[i] as SpatialBody).hashed = false;
      used = 0;
      stats.maxRadius = 0;
      const n = Math.min(count, bodies.length, MAX_ENEMIES);
      for (let i = 0; i < n; i++) {
        const body = bodies[i] as SpatialBody;
        if (!body.alive || body.spawning || body.isBoss) continue;
        const x = body.position.x;
        const z = body.position.z;
        if (!(x === x && z === z) || Math.abs(x) > 1e7 || Math.abs(z) > 1e7) continue;
        const cx = Math.floor(x / CELL_SIZE);
        const cz = Math.floor(z / CELL_SIZE);
        const b = bucketOf(cx, cz);
        const index = used;
        items[used++] = body;
        body.cellX = cx;
        body.cellZ = cz;
        body.hashNext = heads[b] as number;
        body.hashed = true;
        heads[b] = index;
        if (body.radius > stats.maxRadius) stats.maxRadius = body.radius;
      }
    },

    push<T extends Vec3Like>(self: SpatialBody, radius: number, out: T): T {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      if (self.isBoss || used === 0) return out;
      const sizeAware = !(radius > 0);
      // reach = hulls * (r1 + r2) + gap covers both modes with plain arithmetic. (A `mode ? sum : radius`
      // would make the engine box the computed sum on every call to match the parameter's representation.)
      const hulls = sizeAware ? 1 : 0;
      const gap = sizeAware ? PERSONAL_SPACE : radius;
      const sx = self.position.x;
      const sz = self.position.z;
      if (!(sx === sx && sz === sz)) return out;
      const sy = self.aimPoint.y;
      const reachMax = hulls * (self.radius + stats.maxRadius) + gap + STALE_MARGIN;
      const x0 = Math.floor((sx - reachMax) / CELL_SIZE);
      const x1 = Math.floor((sx + reachMax) / CELL_SIZE);
      const z0 = Math.floor((sz - reachMax) / CELL_SIZE);
      const z1 = Math.floor((sz + reachMax) / CELL_SIZE);
      let px = 0;
      let pz = 0;
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          let index = heads[bucketOf(cx, cz)] as number;
          while (index >= 0) {
            const other = items[index] as SpatialBody;
            index = other.hashNext;
            // Another cell that shares the bucket, the asker itself, or someone who died since.
            if (other.cellX !== cx || other.cellZ !== cz || other === self || !other.alive || other.spawning) continue;
            const dy = other.aimPoint.y - sy;
            const tall = (other.height + self.height) * 0.5 + 0.3;
            if (dy > tall || dy < -tall) continue;
            const reach = hulls * (self.radius + other.radius) + gap;
            let dx = sx - other.position.x;
            let dz = sz - other.position.z;
            const d2 = dx * dx + dz * dz;
            if (!(d2 < reach * reach)) continue;
            const d = Math.sqrt(d2);
            let w = 1 - d / reach;
            if (sizeAware) {
              const m = other.def.mass;
              const share = (2 * m) / (m + self.def.mass);
              w *= share < 1.6 ? share : 1.6;
            }
            if (d > 1e-4) {
              dx /= d;
              dz /= d;
            } else {
              // Exactly stacked: each one leaves in its own direction, the same every frame.
              const first = self.id > other.id;
              const a = ((first ? other.id : self.id) * 31 + (first ? self.id : other.id)) * GOLDEN;
              dx = first ? Math.cos(a) : -Math.cos(a);
              dz = first ? Math.sin(a) : -Math.sin(a);
            }
            px += dx * w;
            pz += dz * w;
          }
        }
      }
      const len = Math.sqrt(px * px + pz * pz);
      if (len > 1) {
        px /= len;
        pz /= len;
      }
      out.x = px;
      out.z = pz;
      return out;
    },
  };
  return hash;
}
