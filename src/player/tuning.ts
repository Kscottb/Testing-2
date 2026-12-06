/**
 * Feel numbers of the player that are not part of the contract (those live in PLAYER, core/constants.ts).
 * Units: metres, seconds, radians unless a name says degrees.
 */
import { DEG2RAD } from '../core/math';

export const MOVE = {
  /** Ground acceleration toward the wish velocity (m/s^2): walk speed is reached in under 0.1 s. */
  GROUND_ACCEL: 75,
  /** Braking without input (m/s^2). */
  GROUND_DECEL: 60,
  /** How fast speed above the current maximum bleeds off on the ground (m/s^2): momentum fades, it is not cut. */
  OVERSPEED_DECEL: 20,
  /** Air acceleration along the wish direction (m/s^2): a full reversal fits inside one jump. */
  AIR_ACCEL: 30,
  /** Input below this length counts as none. */
  INPUT_DEADZONE: 0.05,
  /** Forward stick share needed to sprint (so strafing does not sprint). */
  SPRINT_FORWARD: 0.35,
  /** Step height climbed while airborne (mantling a rim at the end of a jump). */
  AIR_STEP: 0.25,
  /** Velocity clamps: nothing in the game should ever exceed these. */
  MAX_HORIZONTAL: 60,
  MAX_RISE: 60,
  MAX_FALL: 70,
  /** A double jump turns this share of the horizontal velocity toward the stick. */
  DOUBLE_JUMP_REDIRECT: 0.6,
  /** A landing slower than this is not reported (stairs, kerbs). */
  LAND_MIN_SPEED: 2.2,
  /** Landings at or above this speed are hard: heavy sound, rumble, a short stagger. */
  HARD_LANDING_SPEED: 11.5,
  HARD_LANDING_SECONDS: 0.22,
  HARD_LANDING_SPEED_MUL: 0.72,
  /** Camera trauma of a hard landing. */
  HARD_LANDING_TRAUMA: 0.3,
  /** Total change of the launched horizontal velocity that air control may add (the contract allows 3). */
  LAUNCH_STEER_MAX: 3,
  LAUNCH_STEER_ACCEL: 9,
} as const;

export const SLIDE = {
  /** Horizontal speed (as a share of the current sprint speed) needed to start a slide. */
  ENTRY_SPRINT_SHARE: 0.84,
  /** Speed left at the end of the slide, as a share of its start speed. */
  END_SHARE: 0.42,
  /** A slide never starts faster than this (dash into slide). */
  MAX_ENTRY_SPEED: 15,
  /** Steering while sliding (rad/s). */
  STEER: 0.9,
  /** The slide ends early below this speed (wall, uphill step). */
  MIN_SPEED: 3.2,
  /** Seconds after a slide before the next one may start. */
  COOLDOWN: 0.4,
  /** A second crouch / sprint press cancels a slide after this long. */
  CANCEL_AFTER: 0.2,
  /** Crouch pressed this long before touching down still slides out of the landing. */
  LANDING_BUFFER: 0.25,
} as const;

export const DASH = {
  /** Horizontal speed kept when the dash ends (m/s), scaled by the move-speed modifiers. */
  EXIT_SPEED: 9.5,
  /** Vertical speed kept when an airborne dash ends: the fall restarts from rest. */
  EXIT_FALL: 0,
} as const;

export const PUSH = {
  /** External push (knockback, lunge) decay: exponential share per second plus a linear part (m/s^2). */
  GROUND_DRAG: 7,
  GROUND_LINEAR: 5,
  AIR_DRAG: 1.1,
  AIR_LINEAR: 0,
} as const;

export const VITALS = {
  /** Seconds of invulnerability after last stand saved the player. */
  LAST_STAND_GRACE: 2,
  /** Low-health post level at the threshold and when nearly dead. */
  LOW_LEVEL_MIN: 0.4,
  LOW_LEVEL_MAX: 1,
  /** Muffle amount at the threshold / when nearly dead. */
  LOW_MUFFLE_MIN: 0.12,
  LOW_MUFFLE_MAX: 0.5,
  /** Blast damage at which the ears ring, the muffle it causes and how fast it clears (per second). */
  CONCUSSION_DAMAGE: 18,
  CONCUSSION_MUFFLE: 0.75,
  CONCUSSION_DECAY: 0.7,
  /** Minimum real seconds between two hurt sounds of the same kind. */
  HURT_SOUND_INTERVAL: 0.07,
  /** A hit dealing at least this much adds chromatic aberration. */
  HEAVY_HIT: 22,
  /** Camera trauma of a hit: base + damage share, its cap, and the share left for blasts (combat shakes for those). */
  HIT_TRAUMA: 0.12,
  HIT_TRAUMA_PER_DAMAGE: 1 / 90,
  HIT_TRAUMA_MAX: 0.5,
  SPLASH_TRAUMA_SHARE: 0.4,
  /** Muffle while the dead player slumps (until the mode changes). */
  DEATH_MUFFLE: 0.6,
} as const;

export const CAMERA = {
  /** Pitch limit of the view. */
  PITCH_LIMIT: 89 * DEG2RAD,
  /** Clearance kept between the eye and a ceiling above a crouched player (m). */
  HEADROOM: 0.14,
  /** Eye height smoothing through crouch (1/s). */
  CROUCH_RATE: 13,
  /** How far below the crouched eye the camera sits while sliding. */
  SLIDE_EYE_DROP: 0.14,
  /** Spring (critically damped, angular frequency 1/s) of the offset that hides step-ups and snap-downs, and its limit. */
  STEP_FREQ: 18,
  STEP_MAX: 0.75,
  /** Landing dip spring (angular frequency 1/s, damping ratio), dip velocity per m/s of impact and its limit. */
  DIP_FREQ: 15,
  DIP_DAMPING: 0.6,
  DIP_PER_SPEED: 0.26,
  DIP_MAX_VELOCITY: 4,
  /** Push-off kicks of the same spring, m/s: a ground jump and the harder mid-air one. */
  JUMP_KICK: 0.45,
  DOUBLE_JUMP_KICK: 1.1,
  /** Head bob: stride length (m) at crouch / walk / sprint speed. */
  STRIDE_CROUCH: 1.25,
  STRIDE_WALK: 2.1,
  STRIDE_SPRINT: 2.7,
  /** Bob amplitudes at walk speed (m) and the extra at sprint speed. */
  BOB_Y: 0.028,
  BOB_X: 0.016,
  BOB_SPRINT_GAIN: 1.45,
  BOB_ROLL: 0.22 * DEG2RAD,
  BOB_FADE_RATE: 9,
  /** Standing this long restarts the stride, so the first footstep of the next walk comes early. */
  STRIDE_REST_SECONDS: 0.25,
  STRIDE_REST_PHASE: 0.4,
  /** Strafe roll at walk speed and its smoothing. */
  STRAFE_ROLL: 1.5 * DEG2RAD,
  ROLL_RATE: 9,
  /** Camera tilt while sliding and the roll kick of a sideways dash. */
  SLIDE_ROLL: 4.2 * DEG2RAD,
  DASH_ROLL: 2.6 * DEG2RAD,
  /** FOV (degrees): extra at sprint speed, at 2x sprint speed, per dash, during Overclock; smoothing rates. */
  FOV_SPRINT: 4.5,
  FOV_FAST: 9,
  FOV_DASH: 7,
  FOV_OVERCLOCK: 5,
  FOV_RATE_UP: 9,
  FOV_RATE_DOWN: 5,
  FOV_DASH_DECAY: 5.5,
  FOV_MIN: 8,
  FOV_MAX: 125,
  /** Recoil: share of a kick applied at once, delivery rate of the rest (1/s), hold before recovery, recovery time. */
  RECOIL_INSTANT: 0.55,
  RECOIL_DELIVERY: 42,
  RECOIL_HOLD: 0.1,
  RECOIL_RECOVERY: 0.16,
  RECOIL_MAX_PITCH: 14 * DEG2RAD,
  RECOIL_MAX_YAW: 7 * DEG2RAD,
  /** Trauma shake: decay per second, noise frequency (Hz), maximum angles and offset at shake = 1. */
  TRAUMA_DECAY: 1.5,
  SHAKE_FREQ: 19,
  SHAKE_YAW: 1.9 * DEG2RAD,
  SHAKE_PITCH: 1.7 * DEG2RAD,
  SHAKE_ROLL: 2.6 * DEG2RAD,
  SHAKE_OFFSET: 0.035,
  /** Hit punch: spring frequency (1/s) and damping ratio, roll / pitch kick for a 40-damage hit, limits. */
  PUNCH_FREQ: 13,
  PUNCH_DAMPING: 0.45,
  PUNCH_DAMAGE: 40,
  PUNCH_ROLL: 5.5 * DEG2RAD,
  PUNCH_PITCH: 2.6 * DEG2RAD,
  PUNCH_MAX: 7 * DEG2RAD,
  /** Death slump: eye height it sinks to, roll it ends at, how fast (1/s). */
  DEATH_EYE: 0.32,
  DEATH_ROLL: 32 * DEG2RAD,
  DEATH_PITCH: -14 * DEG2RAD,
  DEATH_RATE: 3.2,
} as const;

export const ASSIST = {
  /** Look friction: the view turns this much slower at most while the crosshair rests on a target. */
  FRICTION: 0.42,
  RANGE: 55,
  /** Friction starts this many target radii off the aim line and is full inside INNER radii. */
  OUTER: 2.1,
  INNER: 0.85,
  /** Smoothing of the friction factor (1/s). */
  RATE: 12,
} as const;

/** Where body-centred effects are spawned so they read in first person (metres from the eye along the view). */
export const PLACE = {
  /** Overclock start / end, last stand: a shock wave seen from inside, its core just under the crosshair. */
  BURST_AHEAD: 1.8,
  BURST_DROP: 0.5,
  /** Shield break / recharge: at chest height, below the crosshair, and smaller than authored. */
  SHIELD_AHEAD: 1.5,
  SHIELD_DROP: 0.45,
  SHIELD_SCALE: 0.7,
  /** Heal and life-steal pulses rise from the body into the lower third of the view. */
  PULSE_AHEAD: 1.2,
  PULSE_DROP: 0.6,
  PULSE_SCALE: 0.6,
  /** Dash burst: ahead of the body along the dash. */
  DASH_AHEAD: 1.5,
  DASH_DROP: 0.35,
  /** Slide sparks: ahead of the feet along the slide. */
  SLIDE_AHEAD: 1.3,
  SLIDE_SIDE: 0.22,
  /** Jump and landing dust: on the ground ahead of the feet (metres, plus seconds of travel) so it enters the view. */
  FEET_AHEAD: 1.1,
  FEET_LEAD: 0.1,
} as const;

export const FEEDBACK = {
  /** Post dash blur: decay per second after the dash, the speed at which speed lines start and their top level. */
  DASH_BLUR_DECAY: 5.5,
  SPEED_LINES_FROM: 14,
  SPEED_LINES_RANGE: 14,
  SPEED_LINES_MAX: 0.45,
  /** Overclock post level: ease-in / ease-out rates (per second). */
  OVERCLOCK_IN: 5,
  OVERCLOCK_OUT: 3,
  /** Minimum real seconds between two "denied" sounds. */
  DENIED_INTERVAL: 0.35,
  /** Level changes smaller than this are not written. */
  LEVEL_EPS: 0.004,
  /** Low-health level and muffle smoothing (per second). */
  LOW_RATE: 6,
  MUFFLE_RATE: 8,
  /** Minimum real seconds between two life-steal sounds (multi-kills). */
  LIFESTEAL_INTERVAL: 0.12,
  /** Real seconds before a loop that audio refused is asked for again. */
  LOOP_RETRY: 0.25,
} as const;
