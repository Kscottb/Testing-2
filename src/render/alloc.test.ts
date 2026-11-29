/**
 * Allocation: what render runs per frame — blend, lightning, impulses, governor, cameras, lights, the
 * uniform fills of the sky and of the post chain — costs no heap at all, not even a boxed number.
 * The GPU is replaced by a renderer that does nothing, so what is measured is render's own code (the
 * glue in index.ts follows the same rules: numbers travel in fields, never as arguments of big calls).
 * Kept in a file of its own: the measurement depends on the type feedback of the process.
 */
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { makeScreenPoint } from '../core/make';
import type { CinematicShot, PostFxParams } from '../core/types';
import { ALLOC_LIMIT_BYTES, WARM_UP_CALLS, boxOneNumberPerCall, bytesPerCall } from '../physics/heapmeter';
import { CinematicPath, VictoryCamera, handheldDrift, makeCameraPose } from './cinematic';
import { EnvironmentProbe } from './environment';
import { LightningFlash, POST_DEFAULTS, applyScreenFlash, decayPost } from './flash';
import { ResolutionGovernor } from './governor';
import { ScreenPass } from './gpu';
import { LightRig } from './lights';
import { PostChain } from './post';
import { projectToScreen, viewPointToWorld } from './projection';
import { Sky } from './sky';
import { TimeOfDayBlend } from './timeOfDay';

// A machine shared with other jobs: no test here may fail because it was starved of CPU.
vi.setConfig({ testTimeout: 120_000 });

/** A renderer that accepts every call the per-frame paths make and draws nothing. */
function fakeRenderer(): THREE.WebGLRenderer {
  const nothing = (): void => {};
  return {
    capabilities: { getMaxAnisotropy: () => 4, maxTextureSize: 4096 },
    coordinateSystem: THREE.WebGLCoordinateSystem,
    setRenderTarget: nothing,
    render: nothing,
    compile: nothing,
    clear: nothing,
    clearDepth: nothing,
  } as unknown as THREE.WebGLRenderer;
}

const TIMES = ['twilight', 'stormnight', 'eclipse', 'dusk'] as const;

/** Everything render owns that runs per frame, wired to a renderer that draws nothing. */
function makeRig() {
  const renderer = fakeRenderer();
  const screen = new ScreenPass(renderer);
  const sky = new Sky(renderer, screen);
  const probe = new EnvironmentProbe(renderer, screen, sky.envMesh, THREE.HalfFloatType);
  const lights = new LightRig(new THREE.Group(), new THREE.Group());
  const post = new PostChain(renderer, screen, THREE.HalfFloatType);
  post.setSize(1280, 720, true);
  const camera = new THREE.PerspectiveCamera(78, 16 / 9, 0.1, 3000);
  camera.position.set(-60, 1.65, 4);
  camera.rotation.y = 0.5;
  camera.updateMatrixWorld(true);
  return {
    sky,
    probe,
    lights,
    post,
    camera,
    tod: new TimeOfDayBlend(),
    flash: new LightningFlash(),
    governor: new ResolutionGovernor(),
    params: { ...POST_DEFAULTS } as PostFxParams,
    arena: new THREE.Vector3(70, 3, 0),
  };
}

describe('allocation', () => {
  it('the meter sees a single boxed number per call', () => {
    boxOneNumberPerCall(WARM_UP_CALLS);
    expect(bytesPerCall(boxOneNumberPerCall)).toBeGreaterThan(ALLOC_LIMIT_BYTES);
  });

  it('a quiet frame (no blend, no flash) costs nothing', () => {
    const { sky, lights, post, camera, tod, flash, governor, params, arena } = makeRig();
    let passes = 0;
    const work = (calls: number): number => {
      for (let i = 0; i < calls; i++) {
        tod.update(0.015625);
        flash.update(0.015625);
        decayPost(params, 0.015625);
        governor.update(0.015625, true);
        sky.update(0.015625);
        lights.update(0.015625, true);
        lights.apply(tod, flash, camera);
        lights.aimShadow(tod.current, camera, camera.position, false);
        sky.apply(tod, flash, arena);
        const frame = post.frame;
        frame.time += 0.015625;
        frame.bloom = 1;
        post.beginScene();
        passes += post.render();
      }
      return passes;
    };
    work(WARM_UP_CALLS);
    expect(bytesPerCall(work)).toBeLessThan(ALLOC_LIMIT_BYTES);
    expect(passes).toBeGreaterThan(0);
  });

  it('a frame with a blend, lightning, impulses and environment slices costs nothing either', () => {
    const { sky, probe, lights, post, camera, tod, flash, governor, params, arena } = makeRig();
    let next = 0;
    let passes = 0;
    // Blends and strikes follow each other far faster than in the game: code the engine has not
    // optimised yet boxes every intermediate number, which would measure the engine, not render.
    const work = (calls: number): number => {
      for (let i = 0; i < calls; i++) {
        if (!tod.blending) tod.set(TIMES[next++ & 3] as (typeof TIMES)[number], 0.25);
        if ((i & 7) === 0) {
          flash.trigger(1, (i & 64) !== 0, 0.25, 0.5, 0.5, -0.5);
          lights.flashMuzzle(0xffc890, 1);
          applyScreenFlash(params, 0xc9b8ff, 0.25, 1);
          params.damageFlash = 1;
          params.chromaticBoost = 1;
        }
        tod.update(0.015625);
        flash.update(0.015625);
        decayPost(params, 0.015625);
        governor.update(0.015625, true);
        sky.update(0.015625);
        lights.update(0.015625, (i & 256) === 0);
        lights.apply(tod, flash, camera);
        lights.aimShadow(tod.current, camera, camera.position, false);
        sky.apply(tod, flash, arena);
        probe.step();
        const frame = post.frame;
        frame.time += 0.015625;
        frame.bloom = 1;
        frame.flash = flash.value;
        frame.damage = params.damageFlash;
        post.beginScene();
        passes += post.render();
      }
      return passes;
    };
    work(WARM_UP_CALLS);
    expect(bytesPerCall(work)).toBeLessThan(ALLOC_LIMIT_BYTES);
    expect(passes).toBeGreaterThan(0);
  });

  it('the menu camera, the victory orbit and the projections cost nothing', () => {
    const keys: CinematicShot[] = [
      { position: new THREE.Vector3(0, 10, 0), target: new THREE.Vector3(0, 0, -20), seconds: 0.5 },
      { position: new THREE.Vector3(20, 12, 5), target: new THREE.Vector3(0, 2, -20), seconds: 0.25, fov: 40 },
      { position: new THREE.Vector3(30, 8, 30), target: new THREE.Vector3(5, 0, 0), seconds: 0.5, cut: true },
      { position: new THREE.Vector3(-30, 20, 30), target: new THREE.Vector3(0, 0, 0), seconds: 0.5 },
      { position: new THREE.Vector3(-10, 25, -30), target: new THREE.Vector3(0, 0, 0), seconds: 0.25, cut: true },
    ];
    const path = new CinematicPath(keys);
    const pose = makeCameraPose();
    const orbit = makeCameraPose();
    const victory = new VictoryCamera();
    const center = new THREE.Vector3(60, 3, 0);
    const camera = new THREE.PerspectiveCamera(78, 16 / 9, 0.1, 3000);
    camera.position.set(0, 2, 5);
    camera.updateMatrixWorld(true);
    const screenPoint = makeScreenPoint();
    const world = new THREE.Vector3();
    const view = new THREE.Vector3(0.25, -0.125, -0.5);
    victory.begin(camera.position, center);
    const arena = { center, radius: 30.5, hoverHeight: 14.25 };
    const clock = { menu: 0.5 };
    let visible = 0;
    const work = (calls: number): number => {
      for (let i = 0; i < calls; i++) {
        path.advance(0.015625);
        path.sample(pose);
        clock.menu += 0.015625;
        handheldDrift(clock, pose.position, pose.target);
        victory.update(0.015625, arena, orbit);
        if (projectToScreen(pose.position, camera, 1280, 720, screenPoint)) visible++;
        viewPointToWorld(view, camera, 58, world);
      }
      return visible;
    };
    work(WARM_UP_CALLS);
    expect(bytesPerCall(work)).toBeLessThan(ALLOC_LIMIT_BYTES);
    expect(Number.isFinite(world.x + pose.position.x + orbit.position.x)).toBe(true);
  });
});
