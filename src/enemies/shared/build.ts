/**
 * Procedural mesh building for enemy kinds: many primitives merged into ONE geometry per rigid part
 * (one draw call), tinted per vertex, with the emissive accent painted through a two-texel mask — so a
 * machine made of thirty plates, struts and lights still costs a handful of draw calls and needs no
 * custom shader.
 *
 * Model space of every kind: forward = -Z (yaw 0 looks down -Z), right = +X, up = +Y, metres.
 */
import * as THREE from 'three';

export interface PartOptions {
  /** Painted with the emissive accent (the lights of the machine) instead of being lit metal. */
  glow?: boolean;
  /** Keep the smooth normals of the source primitive (spheres, barrels). Default: flat facets. */
  smooth?: boolean;
}

const color = new THREE.Color();
const a = new THREE.Vector3();
const b = new THREE.Vector3();
const c = new THREE.Vector3();
const ab = new THREE.Vector3();
const ac = new THREE.Vector3();
const n = new THREE.Vector3();
const normalMatrix = new THREE.Matrix3();
const composed = new THREE.Matrix4();
const position = new THREE.Vector3();
const quaternion = new THREE.Quaternion();
const scale = new THREE.Vector3();
const euler = new THREE.Euler();
const IDENTITY = new THREE.Matrix4();

/** Triangle list of a box-like solid from 8 corners (see MeshBuilder.hexa). */
const HEXA_TRIANGLES = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];

/**
 * True when the 8 corners of a hexa() are listed mirrored (a left-handed ring order): the mean edges of
 * the solid along its three directions then form a right-handed triple instead of a left-handed one.
 */
function hexaIsMirrored(c: ArrayLike<number>): boolean {
  const edge = (to: number, from: number, axis: number): number => (c[to * 3 + axis] as number) - (c[from * 3 + axis] as number);
  const mean = (axis: number, pairs: readonly (readonly [number, number])[]): number => {
    let sum = 0;
    for (const [to, from] of pairs) sum += edge(to, from, axis);
    return sum;
  };
  const U = [[1, 0], [2, 3], [5, 4], [6, 7]] as const;
  const W = [[3, 0], [2, 1], [7, 4], [6, 5]] as const;
  const V = [[4, 0], [5, 1], [6, 2], [7, 3]] as const;
  const ux = mean(0, U);
  const uy = mean(1, U);
  const uz = mean(2, U);
  const wx = mean(0, W);
  const wy = mean(1, W);
  const wz = mean(2, W);
  const vx = mean(0, V);
  const vy = mean(1, V);
  const vz = mean(2, V);
  // (u x w) . v: negative for the documented corner order.
  return (uy * wz - uz * wy) * vx + (uz * wx - ux * wz) * vy + (ux * wy - uy * wx) * vz > 1e-12;
}

/** U coordinate into the glow mask: left texel = lit metal, right texel = emissive. */
const U_METAL = 0.25;
const U_GLOW = 0.75;

/**
 * A scratch transform for MeshBuilder.add: translation, XYZ euler rotation, scale. The matrix is reused
 * by the next call — pass it straight on.
 */
export function at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx): THREE.Matrix4 {
  position.set(x, y, z);
  quaternion.setFromEuler(euler.set(rx, ry, rz));
  scale.set(sx, sy, sz);
  return composed.compose(position, quaternion, scale);
}

/** Collects primitives and bakes them into one non-indexed geometry (position, normal, color, uv). */
export class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly uvs: number[] = [];

  /** Number of triangles collected so far. */
  get triangles(): number {
    return this.positions.length / 9;
  }

  /**
   * Append a three.js primitive, transformed by `matrix` (mirroring matrices are fine: the winding is
   * repaired). The source geometry is disposed.
   */
  add(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, hex: number, opts: PartOptions = {}): this {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    const pos = source.getAttribute('position');
    const nor = opts.smooth ? source.getAttribute('normal') : undefined;
    const flip = matrix.determinant() < 0;
    normalMatrix.getNormalMatrix(matrix);
    color.setHex(hex);
    const u = opts.glow ? U_GLOW : U_METAL;
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const i1 = flip ? i + 2 : i + 1;
      const i2 = flip ? i + 1 : i + 2;
      a.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      b.fromBufferAttribute(pos, i1).applyMatrix4(matrix);
      c.fromBufferAttribute(pos, i2).applyMatrix4(matrix);
      n.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
      // Degenerate slivers (the pole of a cone) carry no area and no normal.
      if (n.lengthSq() < 1e-14) continue;
      n.normalize();
      this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      if (nor) {
        for (const index of [i, i1, i2]) {
          ab.fromBufferAttribute(nor, index).applyMatrix3(normalMatrix).normalize();
          this.normals.push(ab.x, ab.y, ab.z);
        }
      } else {
        this.normals.push(n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z);
      }
      for (let k = 0; k < 3; k++) {
        this.colors.push(color.r, color.g, color.b);
        this.uvs.push(u, 0.5);
      }
    }
    if (source !== geometry) source.dispose();
    geometry.dispose();
    return this;
  }

  /** An axis-aligned box of the given size, centred on the transform. */
  box(width: number, height: number, depth: number, matrix: THREE.Matrix4, hex: number, opts?: PartOptions): this {
    return this.add(new THREE.BoxGeometry(width, height, depth), matrix, hex, opts);
  }

  /**
   * A solid with six quad faces from 8 corners (24 numbers): the bottom ring first, then the top ring,
   * each in the order (-x,-z) (+x,-z) (+x,+z) (-x,+z). Wedges, blades and tapered plates are all this.
   */
  hexa(corners: ArrayLike<number>, hex: number, opts?: PartOptions, matrix: THREE.Matrix4 = IDENTITY): this {
    const flat = new Float32Array(HEXA_TRIANGLES.length * 3);
    // The left-hand twin of a part is usually written as the same corners with x negated (`s * x`),
    // which lists them the other way round: such a solid is turned right side out here.
    const mirrored = hexaIsMirrored(corners);
    for (let i = 0; i < HEXA_TRIANGLES.length; i++) {
      const slot = mirrored && i % 3 !== 0 ? i + (i % 3 === 1 ? 1 : -1) : i;
      const corner = (HEXA_TRIANGLES[slot] as number) * 3;
      flat[i * 3] = corners[corner] as number;
      flat[i * 3 + 1] = corners[corner + 1] as number;
      flat[i * 3 + 2] = corners[corner + 2] as number;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(flat, 3));
    return this.add(geometry, matrix, hex, opts);
  }

  /**
   * A straight tapered strut between two points with a rectangular cross-section (`w0 x d0` at the
   * start, `w1 x d1` at the end; "width" lies in the plane given by `side`). Legs, blades, barrels.
   */
  strut(
    from: THREE.Vector3,
    to: THREE.Vector3,
    side: THREE.Vector3,
    w0: number,
    d0: number,
    w1: number,
    d1: number,
    hex: number,
    opts?: PartOptions,
    matrix: THREE.Matrix4 = IDENTITY,
  ): this {
    // (width, along, depth) is right-handed like (x, y, z), which is the orientation hexa() expects.
    const along = new THREE.Vector3().subVectors(to, from).normalize();
    const depth = new THREE.Vector3().crossVectors(side, along).normalize();
    const width = new THREE.Vector3().crossVectors(along, depth).normalize();
    const corners: number[] = [];
    const ring = (centre: THREE.Vector3, w: number, d: number): void => {
      for (const [sw, sd] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        corners.push(
          centre.x + width.x * w * 0.5 * sw + depth.x * d * 0.5 * sd,
          centre.y + width.y * w * 0.5 * sw + depth.y * d * 0.5 * sd,
          centre.z + width.z * w * 0.5 * sw + depth.z * d * 0.5 * sd,
        );
      }
    };
    ring(from, w0, d0);
    ring(to, w1, d1);
    return this.hexa(corners, hex, opts, matrix);
  }

  /** Bake everything into one geometry. The builder can be discarded afterwards. */
  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

let mask: THREE.DataTexture | null = null;

/**
 * The shared 2x1 emissive mask: a nearly black texel for lit metal, a white one for the lights. The
 * metal texel is not quite black on purpose: the chassis keeps a trace of its accent in deep shadow, and
 * a hit flash (emissive intensity up) lights the whole machine, not only its lamps.
 */
export function glowMask(): THREE.DataTexture {
  if (!mask) {
    mask = new THREE.DataTexture(new Uint8Array([30, 30, 30, 255, 255, 255, 255, 255]), 2, 1, THREE.RGBAFormat);
    mask.name = 'enemies:glowMask';
    mask.colorSpace = THREE.SRGBColorSpace;
    mask.magFilter = THREE.NearestFilter;
    mask.minFilter = THREE.NearestFilter;
    mask.generateMipmaps = false;
    mask.needsUpdate = true;
  }
  return mask;
}

/**
 * The lit chassis material of a kind: vertex-tinted gunmetal whose masked faces glow in `accent`.
 * Build ONE template per kind and clone() it per actor — clones share the shader program, and each
 * actor can then pulse its own lights (emissiveIntensity) without touching its neighbours.
 */
export function makeChassisMaterial(accent: number, glow: number): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    metalness: 0.5,
    roughness: 0.5,
    emissive: accent,
    emissiveIntensity: glow,
    emissiveMap: glowMask(),
  });
  material.name = 'enemies:chassis';
  return material;
}

/**
 * An unlit, self-luminous surface (eyes, reactor cores, thruster plumes). Its brightness is driven
 * through setGlow(), which scales the colour above 1 so that bloom picks it up. With `shaded` the
 * geometry's vertex colours (see shadeGlow) modulate it.
 */
export function makeGlowMaterial(accent: number, intensity: number, shaded = false): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ color: accent, vertexColors: shaded });
  material.name = shaded ? 'enemies:glowShaded' : 'enemies:glow';
  material.color.multiplyScalar(intensity);
  return material;
}

/**
 * Give a glow geometry a brightness per vertex (a grey `color` attribute that a glow material made with
 * `shaded` multiplies in): the hot centre of a lens, the fading tip of a flame. Returns the geometry.
 */
export function shadeGlow(geometry: THREE.BufferGeometry, brightness: (x: number, y: number, z: number) => number): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position');
  const shades = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const value = brightness(pos.getX(i), pos.getY(i), pos.getZ(i));
    shades[i * 3] = shades[i * 3 + 1] = shades[i * 3 + 2] = value;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(shades, 3));
  return geometry;
}

/** Set a glow material to `hex` at `intensity` (1 = the plain colour, 2..8 = blooming). */
export function setGlow(material: THREE.MeshBasicMaterial, hex: number, intensity: number): void {
  material.color.setHex(hex).multiplyScalar(intensity);
}

/** As setGlow, blending from `hex` toward `hot` by `t` first (a core heating up before it blows). */
export function setGlowMix(material: THREE.MeshBasicMaterial, hex: number, hot: number, t: number, intensity: number): void {
  material.color.setHex(hex).lerp(color.setHex(hot), t).multiplyScalar(intensity);
}
