/**
 * The kinematic character controller: acceleration / friction, sprint, crouch, slide, jump (coyote time,
 * input buffer, extra jumps), dash, jump-pad launches and external pushes, moved through
 * CollisionWorld.moveAndSlide. It owns no presentation: what happened during an update is reported in
 * `events`, and the feedback and camera modules react to that.
 *
 * Integration notes (this is what makes the motion frame-rate independent):
 *   - gravity is integrated exactly (y += v dt - g dt^2 / 2), so a jump peaks at PLAYER.JUMP_APEX and a
 *     launch flies the analytic arc the world solved, whatever the frame rate;
 *   - horizontal motion uses the mean of the velocity before and after the step (exact for the linear
 *     acceleration ramps);
 *   - a dash that ends inside a step splits that step, so it always covers DASH_SPEED * DASH_SECONDS.
 */
import * as THREE from 'three';
import { COL, KNOCKBACK_MAX, PLAYER } from '../core/constants';
import { makeMoveResult } from '../core/make';
import { clamp, jumpSpeed } from '../core/math';
import type { Aabb, DashState, GameContext, SurfaceType, Vec3Like } from '../core/types';
import { DASH, MOVE, PUSH, SLIDE } from './tuning';

/** What the player asks for during one update (already merged over all devices by core/input). */
export interface MotorInput {
  /** Strafe -1 .. +1 (right positive) and advance -1 .. +1 (forward positive). */
  moveX: number;
  moveY: number;
  jumpPressed: boolean;
  crouchHeld: boolean;
  crouchPressed: boolean;
  sprintHeld: boolean;
  sprintPressed: boolean;
  dashPressed: boolean;
  /** Fire or ADS is held: sprint is suppressed. */
  aiming: boolean;
}

export function makeMotorInput(): MotorInput {
  return {
    moveX: 0,
    moveY: 0,
    jumpPressed: false,
    crouchHeld: false,
    crouchPressed: false,
    sprintHeld: false,
    sprintPressed: false,
    dashPressed: false,
    aiming: false,
  };
}

/** What happened during the last update (cleared at its start). */
export interface MotorEvents {
  jumped: boolean;
  doubleJumped: boolean;
  /** Touched down after being airborne; `landSpeed` is the downward speed in m/s. */
  landed: boolean;
  landSpeed: number;
  /** The landing was hard (heavy feedback, short stagger). Never set for the landing of a launch. */
  landHard: boolean;
  dashed: boolean;
  dashEnded: boolean;
  /** Dash charges that came back. */
  dashRecharged: number;
  slideStarted: boolean;
  slideEnded: boolean;
  /** Metres climbed by step-ups and metres snapped down (camera smoothing). */
  stepped: number;
  snapped: number;
  /** Ground distance covered while walking (footsteps, head bob). */
  walked: number;
}

type MutableDash = { -readonly [K in keyof DashState]: DashState[K] };

export interface Motor {
  /** Feet centre. */
  readonly position: THREE.Vector3;
  /** Velocity actually used for the motion (control + external push). */
  readonly velocity: THREE.Vector3;
  readonly dash: DashState;
  readonly events: Readonly<MotorEvents>;
  readonly grounded: boolean;
  readonly crouching: boolean;
  readonly sliding: boolean;
  readonly sprinting: boolean;
  /** Current collision height. */
  readonly height: number;
  /** Horizontal speed in m/s. */
  readonly speed: number;
  /** Surface under the feet (the last one while airborne). */
  readonly groundSurface: SurfaceType;
  /** 0..1 progress of the running slide. */
  readonly slideProgress: number;
  /** Unit direction of the running dash, or of the last one. */
  readonly dashDir: THREE.Vector3;
  /** In the flight of a jump-pad launch (the arc guarantee holds). */
  readonly launched: boolean;
  /** Seconds since the feet left the ground (0 while grounded). */
  readonly airTime: number;
  /**
   * Advance by `dt` seconds. `yaw` is the view yaw the input is relative to, `speedMul` the product of
   * every speed multiplier except ctx.mods.moveSpeedMul (external sources, ADS), `alive` false ignores
   * the input (the body still falls and comes to rest).
   */
  update(dt: number, input: Readonly<MotorInput>, yaw: number, speedMul: number, alive: boolean): void;
  /** Jump-pad launch (see PlayerSystem.launch). */
  launch(velocity: Vec3Like): void;
  /** Knockback / lunge (see PlayerSystem.addImpulse). */
  addImpulse(velocity: Vec3Like): void;
  /** Put the feet at `position`, at rest, and probe the ground there. */
  teleport(position: Vec3Like): void;
  /** Pristine state at `position`. */
  reset(position: Vec3Like): void;
}

const JUMP_SPEED = jumpSpeed(PLAYER.JUMP_APEX, PLAYER.GRAVITY);
const TIME_EPS = 1e-9;

export function createMotor(ctx: GameContext): Motor {
  const position = new THREE.Vector3();
  const velocity = new THREE.Vector3();
  const dashDir = new THREE.Vector3(0, 0, -1);
  const lastGood = new THREE.Vector3();
  const delta = new THREE.Vector3();
  const move = makeMoveResult();
  const headroom: Aabb = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  const dash: MutableDash = {
    charges: 1,
    maxCharges: 1,
    cooldownLeft: 0,
    cooldown: PLAYER.DASH_COOLDOWN,
    active: false,
  };
  const events: MotorEvents = {
    jumped: false,
    doubleJumped: false,
    landed: false,
    landSpeed: 0,
    landHard: false,
    dashed: false,
    dashEnded: false,
    dashRecharged: 0,
    slideStarted: false,
    slideEnded: false,
    stepped: 0,
    snapped: 0,
    walked: 0,
  };

  // Control velocity (what the player steers), vertical speed and the external push, kept apart so a
  // shove never fights the snappy ground acceleration.
  let cx = 0;
  let cz = 0;
  let vy = 0;
  let px = 0;
  let pz = 0;

  let grounded = false;
  let crouching = false;
  let sliding = false;
  let sprinting = false;
  let height: number = PLAYER.HEIGHT;
  let groundSurface: SurfaceType = 'metal';

  let coyote = 0;
  let jumpBuffer = 0;
  let airJumps = 0;
  let airTime = 0;
  /** The jump of this airborne phase was taken at sprint speed (air speed class). */
  let airSprint = false;
  let landStagger = 0;

  let dashLeft = 0;
  let dashX = 0;
  let dashZ = -1;

  let slideTime = 0;
  let slideStart = 0;
  let slideX = 0;
  let slideZ = -1;
  let slideCooldown = 0;
  let crouchBuffer = 0;

  let launched = false;
  let launchX = 0;
  let launchZ = 0;
  let steerX = 0;
  let steerZ = 0;

  // Per-update inputs resolved once and shared by the integration segments.
  let wishX = 0;
  let wishZ = 0;
  let wishLen = 0;
  let wishDirX = 0;
  let wishDirZ = 0;
  let hasInput = false;
  let groundTarget = 0;
  let airTarget = 0;

  /** Is there room to stand up at the current position? */
  const canStand = (): boolean => {
    const shrink = 0.005;
    headroom.minX = position.x - PLAYER.HALF_WIDTH + shrink;
    headroom.maxX = position.x + PLAYER.HALF_WIDTH - shrink;
    headroom.minZ = position.z - PLAYER.HALF_WIDTH + shrink;
    headroom.maxZ = position.z + PLAYER.HALF_WIDTH - shrink;
    headroom.minY = position.y + PLAYER.CROUCH_HEIGHT - 0.01;
    headroom.maxY = position.y + PLAYER.HEIGHT;
    return ctx.collision.overlapBox(headroom, COL.PLAYER) < 0;
  };

  const setCrouch = (on: boolean): void => {
    crouching = on;
    height = on ? PLAYER.CROUCH_HEIGHT : PLAYER.HEIGHT;
  };

  const endSlide = (): void => {
    if (!sliding) return;
    sliding = false;
    slideCooldown = SLIDE.COOLDOWN;
    events.slideEnded = true;
  };

  const endDash = (): void => {
    if (dashLeft <= 0 && !dash.active) return;
    dashLeft = 0;
    dash.active = false;
    events.dashEnded = true;
    // Keep a run's worth of momentum; an airborne dash starts falling from rest.
    const exit = Math.min(PLAYER.DASH_SPEED, DASH.EXIT_SPEED * Math.max(0, ctx.mods.moveSpeedMul));
    cx = dashX * exit;
    cz = dashZ * exit;
    if (!grounded) vy = DASH.EXIT_FALL;
  };

  const leaveLaunch = (): void => {
    launched = false;
    steerX = 0;
    steerZ = 0;
  };

  /** Move (cx, cz) toward (tx, tz) by at most `maxDelta`. */
  const approachControl = (tx: number, tz: number, maxDelta: number): void => {
    const dx = tx - cx;
    const dz = tz - cz;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d <= maxDelta || d < 1e-9) {
      cx = tx;
      cz = tz;
    } else {
      const k = maxDelta / d;
      cx += dx * k;
      cz += dz * k;
    }
  };

  const groundControl = (dt: number): void => {
    const speed = Math.sqrt(cx * cx + cz * cz);
    if (hasInput) {
      const desired = groundTarget * wishLen;
      if (speed > desired + 0.05) {
        // Faster than the legs can carry (slide exit, dash exit, fast landing): bleed it off, keep steering.
        const next = Math.max(desired, speed - MOVE.OVERSPEED_DECEL * dt);
        const k = next / speed;
        cx *= k;
        cz *= k;
        approachControl(wishDirX * next, wishDirZ * next, MOVE.GROUND_ACCEL * dt);
      } else {
        approachControl(wishX * groundTarget, wishZ * groundTarget, MOVE.GROUND_ACCEL * dt);
      }
    } else if (speed > 0) {
      // Hands off the stick always brakes hard, whatever the speed (a pad landing must not skid off its platform).
      const next = Math.max(0, speed - MOVE.GROUND_DECEL * dt);
      const k = next / speed;
      cx *= k;
      cz *= k;
    }
  };

  const airControl = (dt: number): void => {
    if (!hasInput) return;
    const wishSpeed = airTarget * wishLen;
    const along = cx * wishDirX + cz * wishDirZ;
    const add = wishSpeed - along;
    if (add <= 0) return;
    const before = Math.sqrt(cx * cx + cz * cz);
    const a = Math.min(MOVE.AIR_ACCEL * dt, add);
    cx += wishDirX * a;
    cz += wishDirZ * a;
    // Steering may bend the path but never adds speed beyond what the jump carried.
    const cap = Math.max(before, airTarget);
    const now = Math.sqrt(cx * cx + cz * cz);
    if (now > cap && now > 0) {
      const k = cap / now;
      cx *= k;
      cz *= k;
    }
  };

  const launchControl = (dt: number): void => {
    if (hasInput) {
      steerX += wishX * MOVE.LAUNCH_STEER_ACCEL * dt;
      steerZ += wishZ * MOVE.LAUNCH_STEER_ACCEL * dt;
      const s = Math.sqrt(steerX * steerX + steerZ * steerZ);
      if (s > MOVE.LAUNCH_STEER_MAX) {
        const k = MOVE.LAUNCH_STEER_MAX / s;
        steerX *= k;
        steerZ *= k;
      }
    }
    cx = launchX + steerX;
    cz = launchZ + steerZ;
  };

  const slideControl = (dt: number): void => {
    slideTime += dt;
    const t = clamp(slideTime / PLAYER.SLIDE_SECONDS, 0, 1);
    const speed = slideStart * (1 - (1 - SLIDE.END_SHARE) * t * t);
    if (hasInput) {
      // Limited steering: turn the slide toward the stick at a fixed rate.
      const cross = slideX * wishDirZ - slideZ * wishDirX;
      const dot = slideX * wishDirX + slideZ * wishDirZ;
      const angle = Math.atan2(cross, dot);
      const turn = clamp(angle, -SLIDE.STEER * dt, SLIDE.STEER * dt);
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const nx = slideX * cos - slideZ * sin;
      const nz = slideX * sin + slideZ * cos;
      slideX = nx;
      slideZ = nz;
    }
    cx = slideX * speed;
    cz = slideZ * speed;
  };

  /** One integration segment in the current movement mode. */
  const integrate = (dt: number): void => {
    const wasGrounded = grounded;
    const dashing = dashLeft > 0;
    const ox = cx;
    const oz = cz;

    if (dashing) {
      cx = dashX * PLAYER.DASH_SPEED;
      cz = dashZ * PLAYER.DASH_SPEED;
    } else if (sliding) slideControl(dt);
    else if (launched) launchControl(dt);
    else if (grounded) groundControl(dt);
    else airControl(dt);

    const limit = MOVE.MAX_HORIZONTAL;
    const cs = cx * cx + cz * cz;
    if (cs > limit * limit) {
      const k = limit / Math.sqrt(cs);
      cx *= k;
      cz *= k;
    }

    // External push: exponential + linear decay, integrated with the mean of before and after.
    const opx = px;
    const opz = pz;
    const pushSpeed = Math.sqrt(px * px + pz * pz);
    if (pushSpeed > 0) {
      const drag = grounded ? PUSH.GROUND_DRAG : PUSH.AIR_DRAG;
      const linear = grounded ? PUSH.GROUND_LINEAR : PUSH.AIR_LINEAR;
      const next = Math.max(0, pushSpeed * Math.exp(-drag * dt) - linear * dt);
      const k = next / pushSpeed;
      px *= k;
      pz *= k;
    }

    // A dash is flat: gravity waits. Otherwise constant acceleration, integrated exactly.
    let dy: number;
    if (dashing) {
      vy = 0;
      dy = grounded ? -0.5 * PLAYER.GRAVITY * dt * dt : 0;
    } else {
      dy = vy * dt - 0.5 * PLAYER.GRAVITY * dt * dt;
      vy = Math.max(-MOVE.MAX_FALL, vy - PLAYER.GRAVITY * dt);
    }
    const rising = dy > 0;

    // A dash holds its speed for the whole segment; everything else moves with the mean velocity.
    const mx = dashing ? cx : (ox + cx) * 0.5;
    const mz = dashing ? cz : (oz + cz) * 0.5;
    delta.set((mx + (opx + px) * 0.5) * dt, dy, (mz + (opz + pz) * 0.5) * dt);

    lastGood.copy(position);
    ctx.collision.moveAndSlide(
      position,
      PLAYER.HALF_WIDTH,
      height,
      delta,
      COL.PLAYER,
      wasGrounded ? PLAYER.STEP_UP : MOVE.AIR_STEP,
      wasGrounded && !rising ? PLAYER.STEP_UP : 0,
      move,
    );
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      position.copy(lastGood);
      cx = cz = vy = px = pz = 0;
    }

    if (move.hitX) {
      cx = 0;
      px = 0;
      dashX = 0;
      launchX = 0;
      steerX = 0;
      slideX = 0;
    }
    if (move.hitZ) {
      cz = 0;
      pz = 0;
      dashZ = 0;
      launchZ = 0;
      steerZ = 0;
      slideZ = 0;
    }
    if (move.hitCeiling && vy > 0) vy = 0;
    events.stepped += move.stepped;
    events.snapped += move.snapped;

    grounded = move.grounded && !rising;
    if (grounded) {
      groundSurface = move.groundSurface;
      if (!wasGrounded) {
        const impact = Math.max(0, -vy);
        if (impact >= MOVE.LAND_MIN_SPEED || airTime > 0.25) {
          events.landed = true;
          events.landSpeed = Math.max(events.landSpeed, impact);
          if (impact >= MOVE.HARD_LANDING_SPEED && !launched) {
            events.landHard = true;
            landStagger = MOVE.HARD_LANDING_SECONDS;
          }
        }
        if (launched) {
          // A pad throws faster than legs can run: the touchdown keeps a sprint's worth, so the landing
          // zone the world aimed at is also where the player ends up.
          const keep = PLAYER.SPRINT * Math.max(1, ctx.mods.moveSpeedMul);
          const speed = Math.sqrt(cx * cx + cz * cz);
          if (speed > keep) {
            cx *= keep / speed;
            cz *= keep / speed;
          }
        }
        leaveLaunch();
        airJumps = 0;
        airSprint = false;
      }
      vy = 0;
      airTime = 0;
      if (!dashing && !sliding) {
        const dx = position.x - lastGood.x;
        const dz = position.z - lastGood.z;
        events.walked += Math.sqrt(dx * dx + dz * dz);
      }
    } else {
      airTime += dt;
    }
  };

  const publish = (): void => {
    velocity.set(cx + px, vy, cz + pz);
    const dl = Math.sqrt(dashX * dashX + dashZ * dashZ);
    if (dl > 1e-6) dashDir.set(dashX / dl, 0, dashZ / dl);
  };

  const clearEvents = (): void => {
    events.jumped = false;
    events.doubleJumped = false;
    events.landed = false;
    events.landSpeed = 0;
    events.landHard = false;
    events.dashed = false;
    events.dashEnded = false;
    events.dashRecharged = 0;
    events.slideStarted = false;
    events.slideEnded = false;
    events.stepped = 0;
    events.snapped = 0;
    events.walked = 0;
  };

  const refreshDash = (dt: number): void => {
    const mods = ctx.mods;
    const max = Math.max(1, 1 + Math.floor(Number.isFinite(mods.extraDashCharges) ? mods.extraDashCharges : 0));
    // A newly granted charge arrives full.
    if (max > dash.maxCharges) dash.charges += max - dash.maxCharges;
    dash.maxCharges = max;
    if (dash.charges > max) dash.charges = max;
    dash.cooldown = PLAYER.DASH_COOLDOWN * clamp(Number.isFinite(mods.dashCooldownMul) ? mods.dashCooldownMul : 1, 0.05, 10);
    if (dash.charges >= max) {
      dash.cooldownLeft = 0;
      return;
    }
    if (dash.cooldownLeft <= 0 || dash.cooldownLeft > dash.cooldown) dash.cooldownLeft = dash.cooldown;
    dash.cooldownLeft -= dt;
    if (dash.cooldownLeft <= 0) {
      dash.charges++;
      events.dashRecharged++;
      dash.cooldownLeft = dash.charges < max ? Math.max(TIME_EPS, dash.cooldown + dash.cooldownLeft) : 0;
    }
  };

  const update = (dtIn: number, input: Readonly<MotorInput>, yawIn: number, speedMulIn: number, alive: boolean): void => {
    clearEvents();
    const dt = Number.isFinite(dtIn) ? clamp(dtIn, 0, 0.1) : 0;
    if (dt <= 0) return;
    const yaw = Number.isFinite(yawIn) ? yawIn : 0;
    const mods = ctx.mods;
    const moveMul = clamp(Number.isFinite(mods.moveSpeedMul) ? mods.moveSpeedMul : 1, 0, 4);
    const extMul = clamp(Number.isFinite(speedMulIn) ? speedMulIn : 1, 0, 4);

    refreshDash(dt);
    if (slideCooldown > 0) slideCooldown -= dt;
    if (landStagger > 0) landStagger -= dt;

    // --- input -> wish vector in the world (yaw 0 looks down -Z, +yaw turns left) ---
    let ix = alive && Number.isFinite(input.moveX) ? clamp(input.moveX, -1, 1) : 0;
    let iy = alive && Number.isFinite(input.moveY) ? clamp(input.moveY, -1, 1) : 0;
    let len = Math.sqrt(ix * ix + iy * iy);
    if (len > 1) {
      ix /= len;
      iy /= len;
      len = 1;
    }
    hasInput = len > MOVE.INPUT_DEADZONE;
    if (!hasInput) {
      ix = 0;
      iy = 0;
      len = 0;
    }
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    wishX = ix * cos - iy * sin;
    wishZ = -ix * sin - iy * cos;
    wishLen = len;
    wishDirX = hasInput ? wishX / len : 0;
    wishDirZ = hasInput ? wishZ / len : 0;

    const crouchHeld = alive && input.crouchHeld;
    const crouchPressed = alive && input.crouchPressed;
    if (crouchPressed) crouchBuffer = SLIDE.LANDING_BUFFER;
    else if (crouchBuffer > 0) crouchBuffer -= dt;
    if (alive && input.jumpPressed) jumpBuffer = PLAYER.JUMP_BUFFER;

    // --- dash ---
    if (alive && input.dashPressed && dash.charges > 0 && dashLeft <= 0) {
      dash.charges--;
      if (dash.cooldownLeft <= 0) dash.cooldownLeft = dash.cooldown;
      dashLeft = PLAYER.DASH_SECONDS;
      dash.active = true;
      dashX = hasInput ? wishDirX : -sin;
      dashZ = hasInput ? wishDirZ : -cos;
      vy = 0;
      endSlide();
      leaveLaunch();
      events.dashed = true;
    }
    const dashing = dashLeft > 0;

    // --- slide: start out of a sprint (or any fast ground motion), cancel on a second press ---
    const sprintSpeed = PLAYER.SPRINT * moveMul * extMul;
    if (sliding) {
      if (slideTime > SLIDE.CANCEL_AFTER && (crouchPressed || (alive && input.sprintPressed))) {
        endSlide();
        crouchBuffer = 0;
      }
    } else if (grounded && !dashing && slideCooldown <= 0 && crouchBuffer > 0 && alive) {
      const speed = Math.sqrt(cx * cx + cz * cz);
      if (speed >= sprintSpeed * SLIDE.ENTRY_SPRINT_SHARE && speed > SLIDE.MIN_SPEED) {
        sliding = true;
        slideTime = 0;
        slideX = cx / speed;
        slideZ = cz / speed;
        slideStart = Math.min(Math.max(speed, PLAYER.SLIDE_SPEED * moveMul * extMul), SLIDE.MAX_ENTRY_SPEED * Math.max(1, moveMul));
        crouchBuffer = 0;
        leaveLaunch();
        events.slideStarted = true;
      }
    }

    // --- crouch: shrink at once, stand only with headroom ---
    const wantCrouch = crouchHeld || sliding;
    if (wantCrouch && !crouching) setCrouch(true);
    else if (!wantCrouch && crouching && canStand()) setCrouch(false);

    // --- sprint: forward input on the ground, never while firing or aiming ---
    sprinting =
      alive &&
      grounded &&
      !crouching &&
      !dashing &&
      input.sprintHeld &&
      !input.aiming &&
      iy >= MOVE.SPRINT_FORWARD &&
      iy >= Math.abs(ix) * 0.6;

    const stagger = landStagger > 0 ? MOVE.HARD_LANDING_SPEED_MUL : 1;
    const base = crouching && !sliding ? PLAYER.CROUCH : sprinting ? PLAYER.SPRINT : PLAYER.WALK;
    groundTarget = base * moveMul * extMul * stagger;
    airTarget = (airSprint ? PLAYER.SPRINT : PLAYER.WALK) * moveMul * extMul;

    // --- jump: buffered on the ground (with coyote time), immediate extra jumps in the air ---
    if (jumpBuffer > 0 && !dashing && alive) {
      if (grounded || coyote > 0) {
        vy = JUMP_SPEED;
        airSprint = sprinting || Math.sqrt(cx * cx + cz * cz) > PLAYER.WALK * moveMul * extMul + 0.5;
        grounded = false;
        coyote = 0;
        jumpBuffer = 0;
        sprinting = false;
        // A slide-jump keeps the slide's momentum: the control velocity is left untouched.
        endSlide();
        events.jumped = true;
      } else if (airJumps < Math.floor(Number.isFinite(mods.extraJumps) ? mods.extraJumps : 0)) {
        airJumps++;
        vy = JUMP_SPEED;
        jumpBuffer = 0;
        leaveLaunch();
        if (hasInput) {
          // Turn part of the momentum toward the stick, never below the normal air speed.
          const speed = Math.max(Math.sqrt(cx * cx + cz * cz), airTarget * wishLen);
          const k = MOVE.DOUBLE_JUMP_REDIRECT;
          cx += (wishDirX * speed - cx) * k;
          cz += (wishDirZ * speed - cz) * k;
        }
        events.jumped = true;
        events.doubleJumped = true;
      }
    }
    if (jumpBuffer > 0) jumpBuffer -= dt;

    // --- integrate; a dash that ends inside this step splits it ---
    let remaining = dt;
    if (dashLeft > 0) {
      const segment = Math.min(remaining, dashLeft);
      integrate(segment);
      dashLeft -= segment;
      remaining -= segment;
      if (dashLeft <= TIME_EPS) endDash();
    }
    if (remaining > TIME_EPS) integrate(remaining);

    // --- after the move ---
    // Crouch held through a fast landing slides out of it.
    if (events.landed && crouchHeld) crouchBuffer = SLIDE.LANDING_BUFFER;
    if (grounded) coyote = PLAYER.COYOTE;
    else if (coyote > 0) coyote -= dt;
    if (sliding) {
      const speed = Math.sqrt(cx * cx + cz * cz);
      if (!grounded || slideTime >= PLAYER.SLIDE_SECONDS || speed < SLIDE.MIN_SPEED) endSlide();
    }
    if (!grounded) sprinting = false;
    publish();
  };

  const launch = (v: Vec3Like): void => {
    const x = Number.isFinite(v.x) ? clamp(v.x, -MOVE.MAX_HORIZONTAL, MOVE.MAX_HORIZONTAL) : 0;
    const y = Number.isFinite(v.y) ? clamp(v.y, -MOVE.MAX_FALL, MOVE.MAX_RISE) : 0;
    const z = Number.isFinite(v.z) ? clamp(v.z, -MOVE.MAX_HORIZONTAL, MOVE.MAX_HORIZONTAL) : 0;
    endSlide();
    dashLeft = 0;
    dash.active = false;
    cx = launchX = x;
    cz = launchZ = z;
    vy = y;
    px = 0;
    pz = 0;
    steerX = 0;
    steerZ = 0;
    launched = true;
    grounded = false;
    sprinting = false;
    coyote = 0;
    jumpBuffer = 0;
    airJumps = 0;
    airSprint = false;
    publish();
  };

  const addImpulse = (v: Vec3Like): void => {
    if (Number.isFinite(v.x) && Number.isFinite(v.z)) {
      px += v.x;
      pz += v.z;
      const s = Math.sqrt(px * px + pz * pz);
      if (s > KNOCKBACK_MAX) {
        const k = KNOCKBACK_MAX / s;
        px *= k;
        pz *= k;
      }
    }
    if (Number.isFinite(v.y) && v.y !== 0) {
      const up = clamp(vy + v.y, -MOVE.MAX_FALL, KNOCKBACK_MAX);
      if (!grounded) vy = up;
      else if (up > 0.5) {
        // Thrown off the feet.
        vy = up;
        grounded = false;
        sprinting = false;
        coyote = 0;
        endSlide();
      }
    }
    publish();
  };

  const probeGround = (): void => {
    delta.set(0, 0, 0);
    ctx.collision.moveAndSlide(position, PLAYER.HALF_WIDTH, height, delta, COL.PLAYER, 0, 0, move);
    grounded = move.grounded;
    if (grounded) groundSurface = move.groundSurface;
  };

  const settle = (p: Vec3Like): void => {
    position.set(Number.isFinite(p.x) ? p.x : 0, Number.isFinite(p.y) ? p.y : 0, Number.isFinite(p.z) ? p.z : 0);
    cx = cz = vy = px = pz = 0;
    sliding = false;
    sprinting = false;
    dashLeft = 0;
    dash.active = false;
    leaveLaunch();
    launchX = launchZ = 0;
    coyote = 0;
    jumpBuffer = 0;
    crouchBuffer = 0;
    airJumps = 0;
    airTime = 0;
    airSprint = false;
    landStagger = 0;
    // Stand if the place allows it.
    setCrouch(!canStand());
    probeGround();
    lastGood.copy(position);
    publish();
  };

  const teleport = (p: Vec3Like): void => {
    const wasSliding = sliding;
    settle(p);
    if (wasSliding) slideCooldown = SLIDE.COOLDOWN;
  };

  const reset = (p: Vec3Like): void => {
    clearEvents();
    dash.charges = 1;
    dash.maxCharges = 1;
    dash.cooldownLeft = 0;
    dash.cooldown = PLAYER.DASH_COOLDOWN;
    dash.active = false;
    dashX = 0;
    dashZ = -1;
    dashDir.set(0, 0, -1);
    slideCooldown = 0;
    slideTime = 0;
    slideStart = 0;
    groundSurface = 'metal';
    setCrouch(false);
    settle(p);
  };

  return {
    position,
    velocity,
    dash,
    events,
    dashDir,
    get grounded(): boolean {
      return grounded;
    },
    get crouching(): boolean {
      return crouching;
    },
    get sliding(): boolean {
      return sliding;
    },
    get sprinting(): boolean {
      return sprinting;
    },
    get height(): number {
      return height;
    },
    get speed(): number {
      return Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z);
    },
    get groundSurface(): SurfaceType {
      return groundSurface;
    },
    get slideProgress(): number {
      return sliding ? clamp(slideTime / PLAYER.SLIDE_SECONDS, 0, 1) : 0;
    },
    get launched(): boolean {
      return launched;
    },
    get airTime(): number {
      return airTime;
    },
    update,
    launch,
    addImpulse,
    teleport,
    reset,
  };
}
