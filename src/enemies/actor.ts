/**
 * The manager's own view of one pooled enemy slot, and the hit target it registers with combat.
 * Kinds only ever see the EnemyActor part; everything below `ManagerFields` is private to the manager.
 */
import * as THREE from 'three';
import type {
  Aabb,
  DamageInfo,
  DamageResult,
  EnemyActor,
  EnemyBehavior,
  EnemyDef,
  EnemyHandle,
  EnemyKind,
  EnemyType,
  Faction,
  HitSphere,
  HitTarget,
} from '../core/types';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface ManagerFields {
  /** The kind that built this slot (a slot of a replaced kind is not returned to the pool). */
  kind: EnemyKind;
  behavior: EnemyBehavior;
  /** The hit target of the current spawn (a fresh object per spawn; null while the slot is pooled). */
  target: EnemyTarget | null;
  /** In the manager's `list` right now. */
  inScene: boolean;
  /** A behaviour call threw: the slot is retired instead of being pooled again. */
  broken: boolean;
  /** The rectangle of `zone` (null with it): while the actor stays inside, the zone needs no lookup. */
  zoneBox: Readonly<Aabb> | null;
  /** Seconds of arrival telegraph left (world clock). */
  arrival: number;
  /** Seconds of corpse time left (player clock). */
  corpse: number;
  /** Cached line of sight to the player and the manager-clock time of its next refresh. */
  los: boolean;
  losValid: boolean;
  losNext: number;
  /** Last floor height the integrators saw under the actor (fallback over cells without a floor). */
  floorY: number;
  /** Spatial hash: cell coordinates and chain link of the last rebuild (-1 = not in the hash). */
  cellX: number;
  cellZ: number;
  hashNext: number;
  hashed: boolean;
}

/** One pooled slot: the mutable actor shared with its kind plus the manager's bookkeeping. */
export type ManagedActor = Mutable<EnemyActor> & ManagerFields;

/** The answer of a behaviour that was never attached (only exists between makeActor and kind.create). */
const NO_BEHAVIOR: EnemyBehavior = {
  onSpawn(): void {},
  update(): void {},
  animate(): void {},
  onKilled(): void {},
  onDespawn(): void {},
};

/** A blank slot for `type`; the caller parents `root` and attaches the kind's behaviour. */
export function makeActor(type: EnemyType, def: Readonly<EnemyDef>, kind: EnemyKind): ManagedActor {
  const root = new THREE.Group();
  root.name = `enemy:${type}`;
  root.visible = false;
  return {
    id: 0,
    type,
    def,
    root,
    spheres: [],
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    aimPoint: new THREE.Vector3(),
    knock: new THREE.Vector3(),
    radius: def.radius,
    height: def.height,
    yaw: 0,
    hp: 0,
    maxHp: 0,
    alive: false,
    spawning: false,
    dying: false,
    zone: null,
    isBoss: type === 'conductor',
    summoned: false,
    speed: def.speed,
    stun: 0,
    age: 0,
    name: def.name,
    phase: 1,
    phaseCount: 1,
    invulnerable: false,

    kind,
    behavior: NO_BEHAVIOR,
    target: null,
    inScene: false,
    broken: false,
    zoneBox: null,
    arrival: 0,
    corpse: 0,
    los: false,
    losValid: false,
    losNext: 0,
    floorY: 0,
    cellX: 0,
    cellZ: 0,
    hashNext: -1,
    hashed: false,
  };
}

/**
 * The HitTarget of one spawn. A fresh object per spawn on purpose: whoever still holds the target of an
 * earlier life of the slot (a blast walking its victim list) keeps seeing `alive === false` for ever.
 */
export class EnemyTarget implements HitTarget {
  readonly id: number;
  faction: Faction = 'enemy';
  alive = true;
  center: THREE.Vector3;
  boundRadius: number;
  spheres: HitSphere[];
  enemy: EnemyHandle;
  private readonly actor: ManagedActor;
  private readonly resolve: (actor: ManagedActor, target: EnemyTarget, info: DamageInfo) => DamageResult;

  constructor(
    actor: ManagedActor,
    resolve: (actor: ManagedActor, target: EnemyTarget, info: DamageInfo) => DamageResult,
  ) {
    this.id = actor.id;
    this.actor = actor;
    this.center = actor.aimPoint;
    this.spheres = actor.spheres;
    this.enemy = actor;
    this.boundRadius = Math.max(actor.def.radius, actor.def.height * 0.5);
    this.resolve = resolve;
  }

  takeDamage(info: DamageInfo): DamageResult {
    return this.resolve(this.actor, this, info);
  }

  /** Radius around the aim point that encloses every hit sphere as it is posed right now. */
  measure(): void {
    const c = this.center;
    let r = 0;
    for (let i = 0; i < this.spheres.length; i++) {
      const s = this.spheres[i] as HitSphere;
      const far = Math.sqrt(c.distanceToSquared(s.center)) + s.radius;
      if (far > r) r = far;
    }
    const fallback = Math.max(this.actor.def.radius, this.actor.def.height * 0.5);
    this.boundRadius = r > 0 && Number.isFinite(r) ? r : fallback;
  }
}
