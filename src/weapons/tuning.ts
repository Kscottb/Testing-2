/**
 * Everything the contract and the weapon table leave to the weapons team's judgement. The numbers of the
 * arsenal itself (damage, rates, magazines, spread, recoil amounts ...) live in data/weapons.ts and are
 * never copied here: this file only holds how a weapon is HANDLED and PRESENTED.
 */
import type { SurfaceType, WeaponId, WeaponsFxId, WeaponsSoundId, SharedFxId, SharedSoundId, DecalKind } from '../core/types';

/** A press of fire / reload / a weapon key that arrives this long before it can be obeyed is kept (seconds). */
export const INPUT_BUFFER_SECONDS = 0.12;

/** Most shots one update may release (a frame hitch never dumps a whole magazine). */
export const MAX_SHOTS_PER_STEP = 4;

export const SWITCH = {
  /** Seconds the old weapon takes to drop out of view before the new one is raised over its equipSeconds. */
  LOWER_SECONDS: 0.13,
  /** Share of the raise after which the new weapon may fire (the last bit is settle animation). */
  READY_AT: 0.85,
  /** Seconds the weapon takes to sink out of view when its owner dies. */
  DEATH_LOWER_SECONDS: 0.3,
} as const;

export const RELOAD = {
  /** An empty magazine starts its reload by itself this long after the last shot. */
  AUTO_DELAY: 0.2,
  /** Seconds after a shell-by-shell reload was interrupted by the trigger before the shot leaves. */
  INTERRUPT_SECONDS: 0.1,
} as const;

/**
 * Stage timing of a magazine reload as fractions of its duration: the old magazine leaves at `out`, the
 * new one seats at `in` — from then on the rounds are in the gun even if the rest is cut short — and the
 * action is charged at `ready`.
 */
export interface MagazineReloadSpec {
  readonly out: number;
  readonly in: number;
  readonly ready: number;
}

/**
 * Stage timing of a shell-by-shell reload in units of the per-shell time (WeaponDef.reloadSeconds):
 * opening the action, when within one shell's time the shell clicks home, and closing the action.
 */
export interface RoundReloadSpec {
  readonly open: number;
  readonly insertAt: number;
  readonly close: number;
}

export const MAGAZINE_RELOAD: Readonly<Record<WeaponId, MagazineReloadSpec>> = {
  vector: { out: 0.1, in: 0.6, ready: 0.84 },
  breaker: { out: 0.1, in: 0.6, ready: 0.85 },
  lance: { out: 0.12, in: 0.62, ready: 0.86 },
  hornet: { out: 0.1, in: 0.66, ready: 0.88 },
};

export const ROUND_RELOAD: RoundReloadSpec = { open: 0.75, insertAt: 0.55, close: 0.7 };

/** The shape of a weapon's recoil over a burst; the amounts are the weapon table's recoilPitch / recoilYaw. */
export interface RecoilSpec {
  /** Pitch multiplier per shot of a burst; the last entry repeats. */
  readonly climb: readonly number[];
  /** Signed yaw multiplier per shot of a burst (-1 left .. +1 right); cycles from `loopFrom` once used up. */
  readonly drift: readonly number[];
  readonly loopFrom: number;
  /** 0 = the drift pattern exactly, 1 = fully random yaw. */
  readonly jitter: number;
  /** Seconds without a shot after which the burst counts as over. */
  readonly resetSeconds: number;
}

export const RECOIL: Readonly<Record<WeaponId, RecoilSpec>> = {
  // Strong first kicks, then a settled climb; the muzzle walks right, back across to the left and returns.
  vector: {
    climb: [1.3, 1.2, 1.1, 1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.66, 0.62],
    drift: [0, 0.25, 0.55, 0.8, 0.7, 0.35, -0.1, -0.5, -0.85, -0.9, -0.55, -0.15, 0.3, 0.7],
    loopFrom: 2,
    jitter: 0.3,
    resetSeconds: 0.32,
  },
  breaker: { climb: [1], drift: [0.2, -0.2], loopFrom: 0, jitter: 0.85, resetSeconds: 0.9 },
  lance: { climb: [1], drift: [0.35, -0.35], loopFrom: 0, jitter: 0.6, resetSeconds: 1 },
  hornet: { climb: [1], drift: [-0.3, 0.3], loopFrom: 0, jitter: 0.75, resetSeconds: 0.9 },
};

/** How quickly the stance multiplier of the spread follows the player's state (1/s). */
export const SPREAD_STANCE_SHARPNESS = 14;

/** Bullet magnetism: ray thickness in metres for target tests, only while ctx.input.aimAssist. */
export const MAGNETISM = { hitscan: 0.22, pellets: 0.08, beam: 0.3 } as const;

/** Chain-lightning perk (numbers from the Modifiers doc of the contract). */
export const CHAIN = {
  RADIUS: 7,
  DAMAGE_SHARE: 0.35,
  /** Push of an arc in m/s for mass 1. */
  KNOCKBACK: 1.2,
  /** Arcs that can be waiting for the next update (rocket direct hits arrive through events). */
  QUEUE: 8,
} as const;

/** Explosive-crit perk (numbers from the Modifiers doc of the contract). */
export const EXPLOSIVE_CRIT = { RADIUS: 3.5, DAMAGE_PER_STACK: 40, KNOCKBACK: 5 } as const;

/** A projectile pull that was not confirmed as a hit after this long is closed as a miss (contract). */
export const PULL_EXPIRY_SECONDS = 10;
/** Open projectile pulls remembered per weapon. */
export const PULL_CAPACITY = 16;
/** Projectiles leave from the eye this far along the aim (contract). */
export const PROJECTILE_SPAWN_AHEAD = 0.6;

export const GRENADE_THROW = {
  /** Seconds from the press (pin) to the release of the grenade, and the whole hand animation. */
  RELEASE: 0.17,
  SECONDS: 0.5,
  /** The throw is aimed this much above the view direction (radians) so it arcs. */
  LOFT: 0.14,
  /** Share of the player's own velocity the grenade inherits. */
  INHERIT: 0.6,
  /** Firing is held back for this long after the press. */
  FIRE_LOCK: 0.26,
} as const;

export const MELEE_STRIKE = {
  /** Seconds from the press to the contact frame, and the whole strike animation. */
  CONTACT: 0.085,
  SECONDS: 0.42,
  /** Firing and reloading are held back for this long after the press. */
  LOCK: 0.34,
  /** Most targets one strike can hit. */
  MAX_TARGETS: 4,
  /** Share of MeleeDef.lunge applied when nothing hostile is within reach of the lunge. */
  AIR_LUNGE: 0.35,
  /** A hostile target within range * this ahead of the player earns the full lunge. */
  LUNGE_REACH: 2.1,
  /** World time frozen on a connect (seconds, see TimeState.hitstop). */
  HITSTOP: 0.06,
  SHAKE_HIT: 0.3,
  SHAKE_WORLD: 0.16,
} as const;

/** Rail kills freeze the world for a moment (seconds, see TimeState.hitstop). */
export const RAIL_KILL_HITSTOP = 0.07;

/** Seconds between two tries to get a loop handle while audio refuses (locked, no free voice). */
export const LOOP_RETRY_SECONDS = 0.25;

/** The last rounds of a magazine announce themselves: share of the magazine and at least this many rounds. */
export const LOW_AMMO = { SHARE: 0.25, MIN_ROUNDS: 2, MAX_ROUNDS: 8, PITCH_RISE: 0.7, FIRE_PITCH_RISE: 0.09 } as const;

/** View-space shift (metres) of the point a spent case is released at when fully aimed; scaled by the aim amount. */
export const CASING_ADS_SHIFT = { x: 0.04, y: -0.035, z: -0.22 } as const;

/** ADS vignette level at full aim: plain sights and scoped weapons. */
export const ADS_VIGNETTE = { SIGHTS: 0.45, SCOPE: 1 } as const;

/** Per-weapon ids and strengths of the shot moment (the weapons half of it). */
export interface ShotFeel {
  readonly fire: WeaponsSoundId;
  readonly dry: WeaponsSoundId;
  readonly equip: WeaponsSoundId;
  readonly muzzleFx: WeaponsFxId;
  /** Casing effect and when it leaves: 'shot' with the shot, 'cycle' when the action is worked afterwards. */
  readonly casingFx: WeaponsFxId | null;
  readonly casingAt: 'shot' | 'cycle';
  /** Seconds after the shot at which the action is worked (pump / bolt sound, late casing); 0 = none. */
  readonly cycleAt: number;
  readonly cycleSound: WeaponsSoundId | null;
  /** render.muzzleFlash intensity 0..1 and the pooled world light (normalised, 0 = none). */
  readonly viewLight: number;
  readonly worldLight: number;
  readonly worldLightRadius: number;
  readonly worldLightSeconds: number;
  /** Tracer streak width in metres and speed in m/s (hitscan / pellets). */
  readonly tracerWidth: number;
  readonly tracerSpeed: number;
  /** Scale of the world-space muzzle effect (the flash glued to the model does the close-up work). */
  readonly muzzleFxScale: number;
  /** Bullet-hole size (diameter in metres) and the impact effect scale. */
  readonly decalSize: number;
  readonly impactScale: number;
  /** Most world-impact sounds one pull may play. */
  readonly impactSounds: number;
}

export const SHOT_FEEL: Readonly<Record<WeaponId, ShotFeel>> = {
  vector: {
    fire: 'vectorFire',
    dry: 'vectorDry',
    equip: 'vectorEquip',
    muzzleFx: 'muzzleVector',
    casingFx: 'casingVector',
    casingAt: 'shot',
    cycleAt: 0,
    cycleSound: null,
    viewLight: 0.85,
    worldLight: 1,
    worldLightRadius: 7,
    worldLightSeconds: 0.06,
    tracerWidth: 0.03,
    tracerSpeed: 340,
    muzzleFxScale: 0.55,
    decalSize: 0.14,
    impactScale: 1,
    impactSounds: 1,
  },
  breaker: {
    fire: 'breakerFire',
    dry: 'breakerDry',
    equip: 'breakerEquip',
    muzzleFx: 'muzzleBreaker',
    casingFx: 'casingBreaker',
    casingAt: 'cycle',
    cycleAt: 0.24,
    cycleSound: 'breakerPump',
    viewLight: 1,
    worldLight: 1.9,
    worldLightRadius: 10,
    worldLightSeconds: 0.09,
    tracerWidth: 0.02,
    tracerSpeed: 260,
    muzzleFxScale: 0.7,
    decalSize: 0.11,
    impactScale: 0.8,
    impactSounds: 2,
  },
  lance: {
    fire: 'lanceFire',
    dry: 'lanceDry',
    equip: 'lanceEquip',
    muzzleFx: 'muzzleLance',
    casingFx: null,
    casingAt: 'shot',
    cycleAt: 0,
    cycleSound: null,
    viewLight: 1,
    worldLight: 2.4,
    worldLightRadius: 12,
    worldLightSeconds: 0.14,
    tracerWidth: 0.05,
    tracerSpeed: 600,
    muzzleFxScale: 0.6,
    decalSize: 0.5,
    impactScale: 1,
    impactSounds: 1,
  },
  hornet: {
    fire: 'hornetFire',
    dry: 'hornetDry',
    equip: 'hornetEquip',
    muzzleFx: 'muzzleHornet',
    casingFx: null,
    casingAt: 'shot',
    cycleAt: 0,
    cycleSound: null,
    viewLight: 0.9,
    worldLight: 1.7,
    worldLightRadius: 9,
    worldLightSeconds: 0.12,
    tracerWidth: 0.04,
    tracerSpeed: 300,
    muzzleFxScale: 0.65,
    decalSize: 0.2,
    impactScale: 1,
    impactSounds: 1,
  },
};

/** Sounds of a reload, by stage. Magazine reloads use out / in / ready; shell-by-shell ones open / shell / close. */
export const RELOAD_SOUNDS: Readonly<
  Record<WeaponId, { readonly first: WeaponsSoundId; readonly middle: WeaponsSoundId; readonly last: WeaponsSoundId }>
> = {
  vector: { first: 'vectorReloadOut', middle: 'vectorReloadIn', last: 'vectorReloadBolt' },
  breaker: { first: 'breakerReloadOpen', middle: 'breakerReloadShell', last: 'breakerReloadClose' },
  lance: { first: 'lanceReloadOut', middle: 'lanceReloadIn', last: 'lanceReloadSeal' },
  hornet: { first: 'hornetReloadOpen', middle: 'hornetReloadLoad', last: 'hornetReloadClose' },
};

/** The shared impact building blocks, by the surface a player ray struck. */
export const SURFACE_IMPACT: Readonly<
  Record<SurfaceType, { readonly fx: SharedFxId; readonly sound: SharedSoundId; readonly decal: DecalKind }>
> = {
  metal: { fx: 'impactMetal', sound: 'impactMetal', decal: 'bulletHole' },
  plating: { fx: 'impactPlating', sound: 'impactPlating', decal: 'bulletHole' },
  grate: { fx: 'impactGrate', sound: 'impactGrate', decal: 'bulletHole' },
  glass: { fx: 'impactGlass', sound: 'impactGlass', decal: 'crack' },
  energy: { fx: 'impactEnergy', sound: 'impactEnergy', decal: 'energyMark' },
};

export const IMPACT = {
  /** Shots that end closer than this get no tracer (it would start behind its own end). */
  MIN_TRACER: 2.5,
  /** A ray striking at less than this |cos| to the surface is glancing: it may sing. */
  GLANCE_COS: 0.4,
  RICOCHET_CHANCE: 0.35,
  /** Pellets beyond this many get only the light pellet spark, no surface burst. */
  FULL_PELLET_BURSTS: 3,
} as const;
