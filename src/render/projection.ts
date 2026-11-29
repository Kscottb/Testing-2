/**
 * Camera projections other systems ask render for (RenderSystem.worldToScreen / viewToWorld).
 */
import * as THREE from 'three';
import { DEG2RAD } from '../core/math';
import type { ScreenPoint, Vec3Like } from '../core/types';

const point = new THREE.Vector3();

/**
 * Project a world position to canvas CSS pixels. `depth` is the view-space distance in metres (negative
 * behind the camera). A point behind the camera is mirrored through the screen centre, so the direction
 * from the centre toward (x, y) still points at it (edge markers can clamp it). Returns out.visible.
 */
export function projectToScreen(
  world: Vec3Like,
  camera: THREE.Camera,
  width: number,
  height: number,
  out: ScreenPoint,
): boolean {
  point.set(world.x, world.y, world.z).applyMatrix4(camera.matrixWorldInverse);
  const depth = -point.z;
  const e = camera.projectionMatrix.elements;
  // Clip space of a perspective (or orthographic) projection, without the divide applyMatrix4 would do.
  const cx = (e[0] as number) * point.x + (e[4] as number) * point.y + (e[8] as number) * point.z + (e[12] as number);
  const cy = (e[1] as number) * point.x + (e[5] as number) * point.y + (e[9] as number) * point.z + (e[13] as number);
  const cw = (e[3] as number) * point.x + (e[7] as number) * point.y + (e[11] as number) * point.z + (e[15] as number);
  const w = Math.max(Math.abs(cw), 1e-6);
  const nx = cx / w;
  const ny = cy / w;
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(depth)) {
    out.x = width * 0.5;
    out.y = height * 0.5;
    out.depth = 0;
    out.visible = false;
    return false;
  }
  out.x = (nx * 0.5 + 0.5) * width;
  out.y = (-ny * 0.5 + 0.5) * height;
  out.depth = depth;
  out.visible = depth > 0 && cw > 0 && Math.abs(nx) <= 1 && Math.abs(ny) <= 1;
  return out.visible;
}

/**
 * Map a point of the first-person layer (view space of the view camera) to the world point that appears
 * at the same place on screen: camera.matrixWorld * (x * k, y * k, z), k = tan(fov / 2) / tan(viewFov / 2).
 */
export function viewPointToWorld(
  viewPoint: Vec3Like,
  camera: THREE.PerspectiveCamera,
  viewFov: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const k = Math.tan(camera.fov * DEG2RAD * 0.5) / Math.tan(viewFov * DEG2RAD * 0.5);
  return out.set(viewPoint.x * k, viewPoint.y * k, viewPoint.z).applyMatrix4(camera.matrixWorld);
}
