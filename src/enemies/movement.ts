/**
 * The two integrators kinds move their actors with (EnemySystem.moveGround / moveFlying). They are the
 * only place where knockback, separation and floor following are applied: a kind hands in what it WANTS
 * to do and reads back, in actor.velocity, what it achieved.
 */
import * as THREE from 'three';
import { COL } from '../core/constants';
import { clamp } from '../core/math';
import type { GameContext, Vec3Like } from '../core/types';
import type { ManagedActor } from './actor';
import type { SpatialHash } from './spatial';

/** Speed at which separation pushes units apart: a share of their own speed, within these bounds (m/s). */
const SEPARATION_SHARE = 0.6;
const SEPARATION_MIN = 2;
const SEPARATION_MAX = 5;
/** Sharpness (1/s) with which a ground unit's y follows the floor of its nav cell. */
const FLOOR_EASE = 16;
/** Ground units keep this gap to the player's body, and are pushed out of it at up to this speed. */
const PLAYER_GAP = 0.05;
const PLAYER_PUSH = 6;
/** Off the nav grid a unit may only move back toward the grid; the nearest cell is searched this far. */
const OFF_GRID_SEARCH = 3.5;
/** Flyers look this many seconds ahead (at least this many metres beyond their hull) for geometry. */
const LOOK_SECONDS = 0.3;
const LOOK_MIN = 0.75;
const SIN_60 = 0.8660254037844386;
const COS_60 = 0.5;

function finite(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

export interface Integrators {
  moveGround(actor: ManagedActor, desired: Vec3Like, dt: number): void;
  moveFlying(actor: ManagedActor, desired: Vec3Like, dt: number, minAltitude: number): void;
}

export function createIntegrators(ctx: GameContext, spatial: SpatialHash): Integrators {
  const sep = new THREE.Vector3();
  const to = new THREE.Vector3();
  const near = new THREE.Vector3();
  const probe = new THREE.Vector3();

  /** Move along (dx, dz) when the straight line stays on walkable, step-connected cells. */
  const tryWalk = (p: THREE.Vector3, dx: number, dz: number): boolean => {
    if (dx === 0 && dz === 0) return false;
    to.x = p.x + dx;
    to.y = p.y;
    to.z = p.z + dz;
    if (!ctx.nav.isLineWalkable(p, to)) return false;
    p.x = to.x;
    p.z = to.z;
    return true;
  };

  const separationSpeed = (actor: ManagedActor): number =>
    clamp(actor.speed * SEPARATION_SHARE, SEPARATION_MIN, SEPARATION_MAX);

  const blocked = (x: number, y: number, z: number, radius: number): boolean => {
    probe.x = x;
    probe.y = y;
    probe.z = z;
    return ctx.collision.overlapSphere(probe, radius, COL.ENEMY);
  };

  return {
    moveGround(actor: ManagedActor, desired: Vec3Like, dt: number): void {
      if (!(dt > 0)) return;
      const nav = ctx.nav;
      const p = actor.position;
      const fromX = p.x;
      const fromY = p.y;
      const fromZ = p.z;
      let vx = finite(desired.x);
      let vz = finite(desired.z);

      if (nav.isWalkable(p.x, p.z)) {
        vx += actor.knock.x;
        vz += actor.knock.z;
        spatial.push(actor, 0, sep);
        const push = separationSpeed(actor);
        vx += sep.x * push;
        vz += sep.z * push;
        // Nobody stands inside the player: the camera never ends up within a hull.
        const player = ctx.player;
        if (player.alive) {
          const dy = p.y - player.position.y;
          if (dy < player.height && dy > -actor.height) {
            const ax = p.x - player.position.x;
            const az = p.z - player.position.z;
            const reach = actor.radius + player.halfWidth + PLAYER_GAP;
            const d2 = ax * ax + az * az;
            if (d2 < reach * reach && d2 > 1e-8) {
              const d = Math.sqrt(d2);
              const out = ((1 - d / reach) * PLAYER_PUSH) / d;
              vx += ax * out;
              vz += az * out;
            }
          }
        }
        const dx = vx * dt;
        const dz = vz * dt;
        // The whole step, else slide along the axis that is still free (the larger one first).
        if (!tryWalk(p, dx, dz)) {
          if (Math.abs(dx) >= Math.abs(dz)) {
            if (!tryWalk(p, dx, 0)) tryWalk(p, 0, dz);
          } else if (!tryWalk(p, 0, dz)) {
            tryWalk(p, dx, 0);
          }
        }
      } else {
        // Off the grid (spawned there, or the cell was closed under it): nothing pushes it any further,
        // and its own intent only counts where it leads back (ctx.nav.sampleFlow steers that way).
        const nx = p.x + vx * dt;
        const nz = p.z + vz * dt;
        if (nav.isWalkable(nx, nz)) {
          p.x = nx;
          p.z = nz;
        } else if (nav.nearestWalkable(p, OFF_GRID_SEARCH, near)) {
          const before = (near.x - p.x) * (near.x - p.x) + (near.z - p.z) * (near.z - p.z);
          const after = (near.x - nx) * (near.x - nx) + (near.z - nz) * (near.z - nz);
          if (after < before) {
            p.x = nx;
            p.z = nz;
          }
        }
      }

      const floor = nav.heightAt(p.x, p.z, actor.floorY);
      actor.floorY = floor;
      const dy = floor - p.y;
      p.y = Math.abs(dy) < 1e-3 ? floor : p.y + dy * (1 - Math.exp(-FLOOR_EASE * dt));
      actor.velocity.set((p.x - fromX) / dt, (p.y - fromY) / dt, (p.z - fromZ) / dt);
    },

    moveFlying(actor: ManagedActor, desired: Vec3Like, dt: number, minAltitude: number): void {
      if (!(dt > 0)) return;
      const p = actor.position;
      const r = actor.radius;
      let vx = finite(desired.x) + actor.knock.x;
      let vy = finite(desired.y) + actor.knock.y;
      let vz = finite(desired.z) + actor.knock.z;
      spatial.push(actor, 0, sep);
      const push = separationSpeed(actor);
      vx += sep.x * push;
      vz += sep.z * push;

      // --- steer away from geometry that lies ahead ------------------------------------------------
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (speed > 0.05) {
        const look = r + Math.max(LOOK_MIN, speed * LOOK_SECONDS);
        const ux = vx / speed;
        const uy = vy / speed;
        const uz = vz / speed;
        if (blocked(p.x + ux * look, p.y + uy * look, p.z + uz * look, r)) {
          // Over it, else around it (odd and even ids prefer opposite sides, so a flock splits), else up.
          const side = (actor.id & 1) === 0 ? 1 : -1;
          const overLen = Math.sqrt(ux * ux + (uy + 1.2) * (uy + 1.2) + uz * uz) || 1;
          const ox = ux / overLen;
          const oy = (uy + 1.2) / overLen;
          const oz = uz / overLen;
          // Heading turned by +-60 degrees about the vertical.
          const ax = ux * COS_60 + uz * SIN_60 * side;
          const az = uz * COS_60 - ux * SIN_60 * side;
          const bx = ux * COS_60 - uz * SIN_60 * side;
          const bz = uz * COS_60 + ux * SIN_60 * side;
          if (!blocked(p.x + ox * look, p.y + oy * look, p.z + oz * look, r)) {
            vx = ox * speed;
            vy = oy * speed;
            vz = oz * speed;
          } else if (!blocked(p.x + ax * look, p.y + uy * look, p.z + az * look, r)) {
            vx = ax * speed;
            vz = az * speed;
          } else if (!blocked(p.x + bx * look, p.y + uy * look, p.z + bz * look, r)) {
            vx = bx * speed;
            vz = bz * speed;
          } else {
            vx = 0;
            vz = 0;
            vy = Math.max(speed, actor.speed);
          }
        }
      }

      // --- integrate, never into geometry ----------------------------------------------------------
      let x = p.x + vx * dt;
      let y = p.y + vy * dt;
      let z = p.z + vz * dt;
      if (blocked(x, y, z, r)) {
        if (blocked(p.x, p.y, p.z, r)) {
          // Already inside something (spawned there): climb out of it.
          x = p.x;
          y = p.y + Math.max(actor.speed, 2) * dt;
          z = p.z;
        } else if (!blocked(p.x + vx * dt, p.y, p.z + vz * dt, r)) {
          y = p.y;
        } else if (!blocked(p.x, p.y + vy * dt, p.z, r)) {
          x = p.x;
          z = p.z;
        } else {
          x = p.x;
          y = p.y;
          z = p.z;
        }
      }

      // --- inside the world, above the floor -------------------------------------------------------
      const b = ctx.world.bounds;
      if (b.maxX - b.minX > 2 * r) x = clamp(x, b.minX + r, b.maxX - r);
      if (b.maxZ - b.minZ > 2 * r) z = clamp(z, b.minZ + r, b.maxZ - r);
      const floor = ctx.nav.heightAt(x, z, actor.floorY);
      actor.floorY = floor;
      const lowest = floor + (minAltitude > 0 && Number.isFinite(minAltitude) ? minAltitude : 0);
      if (y < lowest) y = lowest;
      if (y > b.maxY - r) y = b.maxY - r;

      actor.velocity.set((x - p.x) / dt, (y - p.y) / dt, (z - p.z) / dt);
      p.x = x;
      p.y = y;
      p.z = z;
    },
  };
}
