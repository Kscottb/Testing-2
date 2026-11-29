import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { carriesSceneLights } from './warm';

describe('carriesSceneLights', () => {
  const build = (): { scene: THREE.Scene; fx: THREE.Group; enemies: THREE.Group; light: THREE.PointLight } => {
    const scene = new THREE.Scene();
    const fx = new THREE.Group();
    const pool = new THREE.Group();
    const light = new THREE.PointLight(0xffffff, 0);
    pool.add(light);
    fx.add(pool, new THREE.Mesh());
    const enemies = new THREE.Group();
    enemies.add(new THREE.Mesh());
    scene.add(fx, enemies);
    return { scene, fx, enemies, light };
  };

  it('is true for an attached root that holds a light of the scene (its lights would be counted twice)', () => {
    const { scene, fx, light } = build();
    expect(carriesSceneLights(fx, scene)).toBe(true);
    expect(carriesSceneLights(light, scene)).toBe(true);
  });

  it('is false for the scene itself, for attached objects without lights and for detached objects', () => {
    const { scene, fx, enemies } = build();
    expect(carriesSceneLights(scene, scene)).toBe(false);
    expect(carriesSceneLights(enemies, scene)).toBe(false);
    scene.remove(fx);
    expect(carriesSceneLights(fx, scene)).toBe(false);
    // Attached to another scene: its lights are not part of this one.
    const other = new THREE.Scene();
    other.add(fx);
    expect(carriesSceneLights(fx, scene)).toBe(false);
    expect(carriesSceneLights(fx, other)).toBe(true);
  });

  it('ignores lights the renderer would not see (hidden subtrees)', () => {
    const { scene, fx, light } = build();
    (light.parent as THREE.Object3D).visible = false;
    expect(carriesSceneLights(fx, scene)).toBe(false);
    (light.parent as THREE.Object3D).visible = true;
    fx.visible = false;
    expect(carriesSceneLights(fx, scene)).toBe(false);
  });
});
