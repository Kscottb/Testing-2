/**
 * RENDER — everything between the scene graph and the pixels: renderer, sky, sun + hemisphere, time of
 * day, image-based lighting, the post chain, quality presets, dynamic resolution, the first-person
 * composite and the cinematic cameras. See RenderSystem in core/types.ts.
 *
 * Frame: update(realDt) advances state (blend, impulses, governor, cinematic camera); render() reads
 * every input at draw time and draws world -> first-person layer -> bloom -> final pass -> FXAA.
 */
import * as THREE from 'three';
import { COL, QUALITY_SETTINGS } from '../core/constants';
import { makeRayHit } from '../core/make';
import { clamp, clamp01 } from '../core/math';
import { PALETTE } from '../core/palette';
import type {
  GameContext,
  GameMode,
  LightingState,
  PostFxParams,
  QualityParams,
  QualityPreset,
  QualitySetting,
  RenderStats,
  RenderSystem,
  ScreenPoint,
  TimeOfDayId,
  Unsubscribe,
  Vec3Like,
} from '../core/types';
import { QUALITY } from '../data/quality';
import { CINEMATIC_FOV, CinematicPath, DeathCamera, VictoryCamera, handheldDrift, makeCameraPose } from './cinematic';
import { EnvironmentProbe } from './environment';
import {
  LIGHTNING_POST_MAX,
  LIGHTNING_POST_MAX_REDUCED,
  LightningFlash,
  POST_DEFAULTS,
  SCREEN_FLASH_MAX_REDUCED,
  applyScreenFlash,
  decayPost,
  resetPost,
} from './flash';
import { ResolutionGovernor } from './governor';
import { ScreenPass, pickHdrType } from './gpu';
import { LightRig } from './lights';
import { L } from './looks';
import { PostChain } from './post';
import { projectToScreen, viewPointToWorld } from './projection';
import { drawingPixelRatio, readDeviceInfo, resolveAutoQuality } from './quality';
import type { DeviceInfo } from './quality';
import { Sky } from './sky';
import { TimeOfDayBlend } from './timeOfDay';
import { carriesSceneLights, uploadTextures } from './warm';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Share of a strike's intensity that reaches the post flash (the contract caps the result). */
const LIGHTNING_POST_SHARE = 0.25;
/** Decorative film effects (only with QualityParams.filmEffects). */
const FILM_CHROMATIC = 0.0032;
const FILM_GRAIN = 0.035;
/** Fog and reflections answer a lightning flash this strongly. */
const FLASH_FOG = 0.22;
const FLASH_ENV = 1.4;
/** Low-health heartbeat in beats per second. */
const HEART_RATE = 1.35;
/** Height of the environment probe above the middle of the rig. */
const PROBE_HEIGHT = 12;
/** The sun can be hidden from the eye by anything closer than this. */
const SUN_RAY_LENGTH = 160;
/** Frames between two "does the sun reach the eye" rays (the answer is smoothed over ~0.25 s anyway). */
const SUN_PROBE_FRAMES = 4;

export function createRenderSystem(ctx: GameContext): RenderSystem {
  let renderer!: THREE.WebGLRenderer;
  let screen: ScreenPass | null = null;
  let sky: Sky | null = null;
  let probe: EnvironmentProbe | null = null;
  let lights: LightRig | null = null;
  let post: PostChain | null = null;
  let fog: THREE.FogExp2 | null = null;
  let device: DeviceInfo = { coarsePointer: false, screenMin: 1080, gpu: '' };
  let maxTargetSize = 4096;

  // One root per scene, named after the system.
  const root = new THREE.Group();
  root.name = 'render';
  const viewRoot = new THREE.Group();
  viewRoot.name = 'render';

  const tod = new TimeOfDayBlend();
  const flash = new LightningFlash();
  const governor = new ResolutionGovernor();
  const postParams: PostFxParams = { ...POST_DEFAULTS };
  const stats: RenderStats = {
    drawCalls: 0,
    shadowCalls: 0,
    postCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    programs: 0,
    pixelRatio: 1,
    renderMs: 0,
  };
  const lighting: Mutable<LightingState> = {
    sunDirection: new THREE.Vector3(0, 1, 0),
    sunColor: new THREE.Color(1, 1, 1),
    sunIntensity: 1,
    ambientColor: new THREE.Color(1, 1, 1),
    ambientIntensity: 1,
    fogColor: new THREE.Color(0, 0, 0),
    fogDensity: 0,
    storm: 0,
    night: 0,
    flash: 0,
  };

  let quality: QualityPreset = 'high';
  let qualityIsAuto = true;
  let params: Readonly<QualityParams> = QUALITY.high;
  let width = 1;
  let height = 1;
  let pixelRatio = 1;
  let bufferWidth = 1;
  let bufferHeight = 1;

  let contextLost = false;
  /** A lost context came back: refill what only we can refill, at the next draw. */
  let restorePending = false;
  /** The look changed since the environment was captured: refresh it in slices. */
  let envDirty = false;
  /** The look jumped: refresh the whole environment before the next draw. */
  let envUrgent = false;
  /** Draw calls of the frame when the main pass of the world began (= the shadow pass). */
  let shadowMark = -1;
  /**
   * Running clocks. They live in an object, not in closure variables: a fractional number assigned to a
   * captured variable is boxed anew on every write, a number field is updated in place.
   */
  const clocks = {
    /** Shader clock in seconds (wrapped). */
    shader: 0.5,
    /** Seconds of menu time (handheld drift). */
    menu: 0.5,
  };
  clocks.shader = 0;
  clocks.menu = 0;
  let sunlit = true;
  /** Frames until the next sun ray. */
  let sunProbeIn = 0;

  let menuPath: CinematicPath | null = null;
  const deathCamera = new DeathCamera();
  const victoryCamera = new VictoryCamera();
  const pose = makeCameraPose();
  const poseQuaternion = new THREE.Quaternion();
  const posePosition = new THREE.Vector3();
  const rayHit = makeRayHit();
  const sunRay = new THREE.Vector3();
  const drawingSize = new THREE.Vector2();
  const rotationOnly = new THREE.Matrix4();
  const fogFlash = new THREE.Color(PALETTE.lightning);
  const unsubscribe: Unsubscribe[] = [];
  const timeOfDayEvent = { id: 'dusk' as TimeOfDayId, prev: 'dusk' as TimeOfDayId, seconds: 0 };
  const qualityEvent = { preset: 'high' as QualityPreset, params: QUALITY.high as Readonly<QualityParams> };

  // --- lighting state ---------------------------------------------------------------------------
  /** Publish the drawn look (LightingState is what fx and world match their own visuals to). */
  const syncLighting = (): void => {
    // Plain field writes throughout (see `clocks`): this runs every frame.
    const look = tod.current;
    const sun = lighting.sunDirection;
    sun.x = look[L.SUN_DIR] as number;
    sun.y = look[L.SUN_DIR + 1] as number;
    sun.z = look[L.SUN_DIR + 2] as number;
    const sunColor = lighting.sunColor;
    sunColor.r = look[L.SUN_COLOR] as number;
    sunColor.g = look[L.SUN_COLOR + 1] as number;
    sunColor.b = look[L.SUN_COLOR + 2] as number;
    lighting.sunIntensity = (look[L.SUN_INTENSITY] as number) * tod.sunDim;
    const ambient = lighting.ambientColor;
    ambient.r = look[L.HEMI_SKY] as number;
    ambient.g = look[L.HEMI_SKY + 1] as number;
    ambient.b = look[L.HEMI_SKY + 2] as number;
    lighting.ambientIntensity = look[L.HEMI_INTENSITY] as number;
    const fogColor = lighting.fogColor;
    fogColor.r = look[L.FOG_COLOR] as number;
    fogColor.g = look[L.FOG_COLOR + 1] as number;
    fogColor.b = look[L.FOG_COLOR + 2] as number;
    lighting.fogDensity = look[L.FOG_DENSITY] as number;
    lighting.storm = look[L.STORM] as number;
    lighting.night = look[L.NIGHT] as number;
    lighting.flash = flash.value;
  };

  // --- quality + size ---------------------------------------------------------------------------
  /** Take a setting into use (no event, no shader work: setQuality adds those). */
  const applyPreset = (setting: QualitySetting): void => {
    qualityIsAuto = setting === 'auto';
    quality = setting === 'auto' ? resolveAutoQuality(device) : setting;
    params = QUALITY[quality];
    renderer.shadowMap.enabled = params.shadows;
    if (lights) {
      lights.setQuality(params);
      if (!params.shadows && lights.sun.shadow.map) {
        // Presets without shadows give the shadow map back.
        lights.sun.shadow.map.dispose();
        lights.sun.shadow.map = null;
      }
    }
  };

  /** Size the drawing buffer, the targets and both camera aspects for a canvas of w x h CSS pixels. */
  const applySize = (w: number, h: number): void => {
    width = Math.max(1, Math.floor(Number.isFinite(w) ? w : 1));
    height = Math.max(1, Math.floor(Number.isFinite(h) ? h : 1));
    const deviceRatio = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    pixelRatio = drawingPixelRatio(width, height, deviceRatio, params, maxTargetSize);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    renderer.getDrawingBufferSize(drawingSize);
    bufferWidth = Math.max(1, Math.floor(drawingSize.x));
    bufferHeight = Math.max(1, Math.floor(drawingSize.y));
    if (post) {
      post.setSize(bufferWidth, bufferHeight, params.bloom);
      post.setScale(governor.scale);
    }
    const aspect = width / height;
    for (const camera of [ctx.camera, ctx.viewCamera]) {
      if (camera.aspect !== aspect) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
    }
    governor.disturb();
  };

  // --- cinematic cameras ------------------------------------------------------------------------
  /**
   * Write ctx.camera from `position`, `pose.fov` and either a look-at target or (null) `poseQuaternion`.
   * Only ever called in menu / gameover / victory without the free camera.
   */
  const writeCamera = (position: THREE.Vector3, target: THREE.Vector3 | null): void => {
    const fov = pose.fov;
    if (!Number.isFinite(position.x + position.y + position.z)) return;
    const camera = ctx.camera;
    camera.position.copy(position);
    if (target) {
      if (!Number.isFinite(target.x + target.y + target.z) || target.distanceToSquared(position) < 1e-8) return;
      camera.up.set(0, 1, 0);
      camera.lookAt(target);
    } else {
      camera.quaternion.copy(poseQuaternion);
    }
    if (Number.isFinite(fov) && fov > 1 && Math.abs(camera.fov - fov) > 1e-4) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  };

  /** How far a camera boom may extend from `from` along `dir` before it meets the rig. */
  const pullIn = (from: THREE.Vector3, dir: THREE.Vector3, distance: number): number =>
    ctx.collision.raycast(from, dir, distance, COL.SIGHT, rayHit) ? rayHit.distance : Infinity;

  const updateCinematic = (dt: number, mode: GameMode): void => {
    const free = ctx.debug.freeCamera;
    if (mode === 'menu') {
      clocks.menu += dt;
      if (menuPath && menuPath.valid) {
        menuPath.advance(dt);
        if (free) return;
        menuPath.sample(pose);
        handheldDrift(clocks, pose.position, pose.target);
        writeCamera(pose.position, pose.target);
      } else if (!free) {
        // A world without a camera path still gets a living menu: orbit the middle of the rig.
        const b = ctx.world.bounds;
        const cx = (b.minX + b.maxX) * 0.5;
        const cz = (b.minZ + b.maxZ) * 0.5;
        const sx = b.maxX - b.minX;
        const sz = b.maxZ - b.minZ;
        const r = Math.max(30, Math.sqrt(sx * sx + sz * sz) * 0.55);
        pose.position.x = cx + Math.sin(clocks.menu * 0.05) * r;
        pose.position.y = 24;
        pose.position.z = cz + Math.cos(clocks.menu * 0.05) * r;
        pose.target.x = cx;
        pose.target.y = 3;
        pose.target.z = cz;
        pose.fov = CINEMATIC_FOV;
        writeCamera(pose.position, pose.target);
      }
    } else if (mode === 'gameover') {
      pose.fov = deathCamera.update(dt, ctx.player.position, pullIn, posePosition, poseQuaternion);
      if (!free) writeCamera(posePosition, null);
    } else if (mode === 'victory') {
      victoryCamera.update(dt, ctx.world.bossArena, pose);
      if (!free) writeCamera(pose.position, pose.target);
    }
  };

  const onMode = (mode: GameMode): void => {
    governor.disturb();
    if (mode === 'menu') {
      clocks.menu = 0;
      if (menuPath) menuPath.restart();
    } else if (mode === 'gameover') {
      deathCamera.begin(ctx.camera.position, ctx.camera.quaternion, ctx.camera.fov, ctx.player.yaw);
    } else if (mode === 'victory') {
      victoryCamera.begin(ctx.camera.position, ctx.world.bossArena.center);
    }
  };

  // --- context loss -----------------------------------------------------------------------------
  const onContextLost = (): void => {
    contextLost = true;
  };
  const onContextRestored = (): void => {
    contextLost = false;
    restorePending = true;
  };

  const flashCap = (): number => (ctx.settings.data.reduceFlashes ? SCREEN_FLASH_MAX_REDUCED : 1);

  /** One frame of real time: blend, impulses, lightning, governor, cinematic camera. `dt` >= 0. */
  const advance = (dt: number): void => {
    const mode = ctx.game.mode;
    clocks.shader = (clocks.shader + dt) % 3600;

    if (tod.update(dt)) envDirty = true;
    flash.update(dt);
    decayPost(postParams, dt);
    if (sky) sky.update(dt);

    // Does the key light reach the player's eye? (The first-person layer has no shadows of its own.)
    if ((mode === 'playing' || mode === 'paused') && ctx.player.alive) {
      if (--sunProbeIn <= 0) {
        sunProbeIn = SUN_PROBE_FRAMES;
        const look = tod.current;
        sunRay.x = look[L.SUN_DIR] as number;
        sunRay.y = look[L.SUN_DIR + 1] as number;
        sunRay.z = look[L.SUN_DIR + 2] as number;
        sunlit = sunRay.y <= 0.02 || !ctx.collision.raycast(ctx.player.eye, sunRay, SUN_RAY_LENGTH, COL.SIGHT, rayHit);
      }
    } else {
      sunlit = true;
      sunProbeIn = 0;
    }
    if (lights) lights.update(dt, sunlit);

    // Dynamic resolution: the governor owns one number; the targets keep their size.
    const governed = !ctx.testMode && ctx.settings.data.dynamicResolution;
    // Frames a browser still hands out to a hidden page are throttled: they are no frame rate.
    if (governed && typeof document !== 'undefined' && document.visibilityState === 'hidden') governor.disturb();
    if (governor.update(dt, governed) && post) post.setScale(governor.scale);

    updateCinematic(dt, mode);
    syncLighting();
  };

  const system: RenderSystem = {
    get renderer() {
      return renderer;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get quality() {
      return quality;
    },
    get qualityIsAuto() {
      return qualityIsAuto;
    },
    get qualityParams() {
      return params;
    },
    get resolutionScale() {
      return governor.scale;
    },
    post: postParams,
    get timeOfDay() {
      return tod.target;
    },
    lighting,
    stats,

    init(): void {
      renderer = new THREE.WebGLRenderer({
        canvas: ctx.canvas,
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
      // Everything is drawn in linear scene-referred colour; the final pass alone tone-maps and encodes.
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.autoClear = false;
      renderer.info.autoReset = false;
      renderer.setClearColor(0x000000, 1);
      renderer.shadowMap.type = THREE.PCFShadowMap;
      maxTargetSize = Math.max(256, Math.min(renderer.capabilities.maxTextureSize, 8192));
      device = readDeviceInfo(renderer.getContext());
      const hdrType = pickHdrType(renderer);

      applyPreset(ctx.settings.data.quality);

      screen = new ScreenPass(renderer);
      sky = new Sky(renderer, screen);
      probe = new EnvironmentProbe(renderer, screen, sky.envMesh, hdrType);
      lights = new LightRig(root, viewRoot);
      lights.setQuality(params);
      if (params.shadows) lights.armPrimer();
      post = new PostChain(renderer, screen, hdrType);

      // The dome is the first object of the main pass: every draw call before it was the shadow pass.
      sky.onWorldDraw = (r): void => {
        if (shadowMark < 0) shadowMark = r.info.render.calls;
      };
      root.add(sky.mesh);
      ctx.scene.add(root);
      ctx.viewScene.add(viewRoot);

      // Fog, background and environment are set once and for good: switching any of them between null
      // and a value would recompile every material of the scene.
      fog = new THREE.FogExp2(0x000000, 0.003);
      ctx.scene.fog = fog;
      ctx.scene.background = null;
      ctx.scene.environment = probe.texture;
      ctx.viewScene.environment = probe.texture;

      const bounds = ctx.world.bounds;
      probe.setPosition((bounds.minX + bounds.maxX) * 0.5, PROBE_HEIGHT, (bounds.minZ + bounds.maxZ) * 0.5);
      menuPath = new CinematicPath(ctx.world.cinematicPath);

      applySize(ctx.canvas.clientWidth, ctx.canvas.clientHeight);
      tod.set('dusk', 0);
      syncLighting();
      sky.apply(tod, flash, ctx.world.bossArena.center);
      probe.renderAll();
      envDirty = false;
      envUrgent = false;
      renderer.setRenderTarget(null);

      unsubscribe.push(
        ctx.events.on('settings:changed', (e) => {
          if (e.key === 'quality') system.setQuality(e.data.quality);
          else if (e.key === 'dynamicResolution') governor.disturb();
          else if (e.key === 'reduceFlashes' && e.data.reduceFlashes) {
            // Bring a flash that is already showing under the new ceiling at once.
            postParams.flash = Math.min(postParams.flash, SCREEN_FLASH_MAX_REDUCED);
            flash.cancel();
          }
        }),
        ctx.events.on('game:mode', (e) => onMode(e.mode)),
      );
      ctx.canvas.addEventListener('webglcontextlost', onContextLost);
      ctx.canvas.addEventListener('webglcontextrestored', onContextRestored);
    },

    reset(): void {
      resetPost(postParams);
      flash.cancel();
      if (lights) lights.reset();
      sunlit = true;
      sunProbeIn = 0;
      system.setTimeOfDay('dusk', 0);
      syncLighting();
    },

    update(realDt: number): void {
      // The delta is handed on exactly as it arrived, or as the constant 0: a sanitised copy would be a
      // new fractional number, boxed again at every call that takes it.
      if (realDt > 0 && Number.isFinite(realDt)) advance(realDt);
      else advance(0);
    },

    render(): void {
      if (!screen || !sky || !probe || !lights || !post || !fog || contextLost) return;
      const t0 = performance.now();
      const info = renderer.info;
      info.reset();

      if (restorePending) {
        // The GPU forgot everything: three re-uploads what it owns, we refill what only we render.
        restorePending = false;
        sky.bakeNoise();
        envUrgent = true;
        if (params.shadows) lights.armPrimer();
        system.warm(ctx.scene, 'world');
        system.warm(ctx.viewScene, 'view');
      }

      const look = tod.current;
      const mode = ctx.game.mode;
      const playing = mode === 'playing' || mode === 'paused';
      const boost = flash.value > 0 ? flash.value : 0;
      const camera = ctx.camera;

      // --- lights, sky, fog, reflections: everything is read at draw time ---
      lights.apply(tod, flash, camera);
      lights.aimShadow(look, camera, playing ? ctx.player.position : null, !playing || ctx.debug.freeCamera);
      sky.apply(tod, flash, ctx.world.bossArena.center);
      const toFlash = clamp01(boost * FLASH_FOG);
      const fogColor = fog.color;
      fogColor.r = (look[L.FOG_COLOR] as number) + (fogFlash.r - (look[L.FOG_COLOR] as number)) * toFlash;
      fogColor.g = (look[L.FOG_COLOR + 1] as number) + (fogFlash.g - (look[L.FOG_COLOR + 1] as number)) * toFlash;
      fogColor.b = (look[L.FOG_COLOR + 2] as number) + (fogFlash.b - (look[L.FOG_COLOR + 2] as number)) * toFlash;
      fog.density = look[L.FOG_DENSITY] as number;
      const environment = (look[L.ENV] as number) * (1 + boost * FLASH_ENV);
      ctx.scene.environmentIntensity = environment;
      ctx.viewScene.environmentIntensity = environment;
      // The first-person layer lives in view space: turn the environment so its reflections match the world.
      rotationOnly.extractRotation(camera.matrixWorldInverse);
      ctx.viewScene.environmentRotation.setFromRotationMatrix(rotationOnly);

      // --- environment probe (never captures a lightning flash: it would stay in the reflections) ---
      if (envUrgent || envDirty || probe.cursor !== 0) {
        const flashUniform = (sky.uniforms.uFlash as THREE.IUniform<THREE.Vector4>).value;
        const strength = flashUniform.w;
        flashUniform.w = 0;
        if (envUrgent) {
          probe.renderAll();
          envUrgent = false;
          envDirty = false;
        } else {
          if (probe.cursor === 0) envDirty = false;
          probe.step();
        }
        flashUniform.w = strength;
      }
      const probeCalls = info.render.calls;

      // --- world, then the first-person layer on a cleared depth buffer ---
      shadowMark = -1;
      post.beginScene();
      renderer.render(ctx.scene, camera);
      stats.shadowCalls = shadowMark >= 0 ? shadowMark - probeCalls : 0;
      if (params.shadows) lights.shadowPassDone();
      if (playing && ctx.player.alive && !ctx.debug.freeCamera) {
        renderer.clearDepth();
        renderer.render(ctx.viewScene, ctx.viewCamera);
      }
      const sceneCalls = info.render.calls;

      // --- post: every reactive input is read here ---
      const frame = post.frame;
      const film = params.filmEffects;
      const overclock = clamp01(postParams.overclock);
      const dash = clamp01(postParams.dashBlur);
      const low = clamp01(postParams.lowHealth);
      const damage = clamp01(postParams.damageFlash);
      frame.time = clocks.shader;
      frame.exposure = (look[L.EXPOSURE] as number) * clamp(Number.isFinite(postParams.exposure) ? postParams.exposure : 1, 0, 16);
      frame.bloom = params.bloom ? (look[L.BLOOM] as number) : 0;
      frame.contrast = (look[L.CONTRAST] as number) * (1 + 0.12 * overclock);
      frame.saturation =
        (look[L.SATURATION] as number) *
        clamp(Number.isFinite(postParams.saturation) ? postParams.saturation : 1, 0, 2) *
        (1 - 0.15 * overclock);
      frame.tint.x = look[L.TINT] as number;
      frame.tint.y = look[L.TINT + 1] as number;
      frame.tint.z = look[L.TINT + 2] as number;
      frame.shadowTint.x = look[L.SHADOW_TINT] as number;
      frame.shadowTint.y = look[L.SHADOW_TINT + 1] as number;
      frame.shadowTint.z = look[L.SHADOW_TINT + 2] as number;
      frame.vignette = film ? (look[L.VIGNETTE] as number) : 0;
      frame.chromatic =
        (film ? FILM_CHROMATIC : 0) + 0.022 * clamp01(postParams.chromaticBoost) + 0.006 * overclock + 0.008 * dash + 0.006 * damage;
      frame.grain = film ? FILM_GRAIN : 0;
      frame.radialBlur = Math.max(dash, overclock * 0.3);
      frame.damage = damage;
      frame.shield = clamp01(postParams.shieldFlash);
      frame.lowHealth = low;
      const beat = (ctx.time.elapsed * HEART_RATE) % 1;
      frame.heartbeat = low > 0 ? Math.min(1, Math.exp(-beat * 7) + 0.55 * Math.exp(-(beat - 0.28) * (beat - 0.28) * 130)) : 0;
      frame.overclock = overclock;
      frame.dash = dash;
      frame.ads = clamp01(postParams.adsVignette);
      frame.flashColor = postParams.flashColor;
      frame.flash = Math.min(clamp01(postParams.flash), flashCap());
      post.render();

      stats.drawCalls = info.render.calls;
      stats.postCalls = info.render.calls - sceneCalls + probeCalls;
      stats.triangles = info.render.triangles;
      stats.geometries = info.memory.geometries;
      stats.textures = info.memory.textures;
      stats.programs = info.programs ? info.programs.length : 0;
      stats.pixelRatio = pixelRatio * governor.scale;
      stats.renderMs = performance.now() - t0;
    },

    resize(w?: number, h?: number): void {
      if (!renderer) return;
      applySize(w ?? ctx.canvas.clientWidth, h ?? ctx.canvas.clientHeight);
    },

    setQuality(setting: QualitySetting): void {
      if (!renderer || !QUALITY_SETTINGS.includes(setting)) return;
      const hadShadows = renderer.shadowMap.enabled;
      applyPreset(setting);
      applySize(width, height);
      if (renderer.shadowMap.enabled !== hadShadows) {
        // The shadow switch is part of every lit program: take the recompile now, in this deliberate
        // hitch, instead of material by material during play.
        if (lights && renderer.shadowMap.enabled) lights.armPrimer();
        system.warm(ctx.scene, 'world');
      }
      qualityEvent.preset = quality;
      qualityEvent.params = params;
      ctx.events.emit('quality:changed', qualityEvent);
    },

    screenFlash(color: number, intensity: number): void {
      applyScreenFlash(postParams, color, intensity, flashCap());
    },

    setTimeOfDay(id: TimeOfDayId, seconds = 0): void {
      const prev = tod.target;
      const settled = !tod.blending && prev === id;
      const changed = tod.set(id, seconds);
      if (!settled) {
        if (tod.blending) envDirty = true;
        else envUrgent = true;
      }
      syncLighting();
      if (changed) {
        timeOfDayEvent.id = id;
        timeOfDayEvent.prev = prev;
        timeOfDayEvent.seconds = seconds > 0 && Number.isFinite(seconds) ? seconds : 0;
        ctx.events.emit('timeOfDay:changed', timeOfDayEvent);
      }
    },

    lightningFlash(intensity: number, direction?: Vec3Like): void {
      const reduce = ctx.settings.data.reduceFlashes;
      const level = clamp01(Number.isFinite(intensity) ? intensity : 0);
      if (level <= 0) return;
      const pick = ctx.cosmeticRng.next();
      if (direction) flash.trigger(level, reduce, pick, direction.x, direction.y, direction.z);
      else flash.trigger(level, reduce, pick);
      // Its own small post flash, never through the gameplay callers' screenFlash budget.
      applyScreenFlash(
        postParams,
        PALETTE.lightning,
        level * LIGHTNING_POST_SHARE,
        reduce ? LIGHTNING_POST_MAX_REDUCED : LIGHTNING_POST_MAX,
      );
      lighting.flash = flash.value;
    },

    muzzleFlash(color: number, intensity: number): void {
      if (lights) lights.flashMuzzle(color, intensity);
    },

    worldToScreen(world: Vec3Like, out: ScreenPoint): boolean {
      return projectToScreen(world, ctx.camera, width, height, out);
    },

    viewToWorld(viewPoint: Vec3Like, out: THREE.Vector3): THREE.Vector3 {
      return viewPointToWorld(viewPoint, ctx.camera, ctx.viewCamera.fov, out);
    },

    warm(object: THREE.Object3D, layer: 'world' | 'view' = 'world'): void {
      try {
        if (!renderer || contextLost || !object) return;
        const view = layer === 'view';
        const scene = view ? ctx.viewScene : ctx.scene;
        // compile() also visits hidden and detached objects and uses the lights, fog and environment
        // of the scene the object will live in. It counts the lights of the scene AND those below the
        // object: a root that is already attached and holds lights (fx and its pool) would be compiled
        // for a light state that never exists, so such an object is warmed as part of its scene.
        const subject = carriesSceneLights(object, scene) ? scene : object;
        renderer.compile(subject, view ? ctx.viewCamera : ctx.camera, scene);
        uploadTextures(renderer, object);
      } catch {
        // Warming is an optimisation: it must never fail a boot.
      }
    },

    dispose(): void {
      for (const off of unsubscribe) off();
      unsubscribe.length = 0;
      ctx.canvas.removeEventListener('webglcontextlost', onContextLost);
      ctx.canvas.removeEventListener('webglcontextrestored', onContextRestored);
      ctx.scene.remove(root);
      ctx.viewScene.remove(viewRoot);
      if (ctx.scene.fog === fog) ctx.scene.fog = null;
      if (probe && ctx.scene.environment === probe.texture) ctx.scene.environment = null;
      if (probe && ctx.viewScene.environment === probe.texture) ctx.viewScene.environment = null;
      if (lights) lights.dispose();
      if (post) post.dispose();
      if (probe) probe.dispose();
      if (sky) {
        sky.mesh.removeFromParent();
        sky.dispose();
      }
      if (screen) screen.dispose();
      lights = null;
      post = null;
      probe = null;
      sky = null;
      screen = null;
      fog = null;
      menuPath = null;
      if (renderer) renderer.dispose();
    },
  };
  return system;
}
