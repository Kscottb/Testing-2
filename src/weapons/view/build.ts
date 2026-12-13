/**
 * Geometry kit of the viewmodels: chunky hard-surface primitives (chamfered slabs, extruded side
 * profiles, tubes) that are painted per vertex and merged into ONE geometry per rigid part, so a whole
 * gun body is a single draw call. Colour lives in the vertex colours; the surface finish (roughness,
 * metalness, glow) is picked per primitive through a constant UV into the finish strips of materials.ts.
 * Axes of everything built here: x right, y up, -z forward (down the barrel).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Columns of the finish strips (see materials.ts). */
export const FINISH = {
  /** Painted armour shell. */
  shell: 0,
  /** Graphite polymer. */
  polymer: 1,
  /** Bare machined metal. */
  metal: 2,
  /** Rubber / glove. */
  rubber: 3,
  /** Self-lit strip (its vertex colour is the light colour). */
  glow: 4,
  /** Polished brass. */
  brass: 5,
  /** Coated glass. */
  lens: 6,
  /** Dim self-lit detail. */
  ember: 7,
} as const;
export type Finish = (typeof FINISH)[keyof typeof FINISH];
export const FINISH_COUNT = 8;

const matrix = new THREE.Matrix4();
const euler = new THREE.Euler();
const quat = new THREE.Quaternion();
const pos = new THREE.Vector3();
const one = new THREE.Vector3(1, 1, 1);
const tint = new THREE.Color();

export class Sculpt {
  private readonly pieces: THREE.BufferGeometry[] = [];
  private color = 0xffffff;
  private finish: Finish = FINISH.polymer;

  /** Colour (0xRRGGBB) and finish of the primitives that follow. */
  paint(color: number, finish: Finish): this {
    this.color = color;
    this.finish = finish;
    return this;
  }

  private add(source: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number): this {
    const g = source.index ? source.toNonIndexed() : source;
    if (g !== source) source.dispose();
    matrix.compose(pos.set(x, y, z), quat.setFromEuler(euler.set(rx, ry, rz, 'YXZ')), one);
    g.applyMatrix4(matrix);
    const count = g.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    tint.setHex(this.color);
    const u = (this.finish + 0.5) / FINISH_COUNT;
    for (let i = 0; i < count; i++) {
      colors[i * 3] = tint.r;
      colors[i * 3 + 1] = tint.g;
      colors[i * 3 + 2] = tint.b;
      uvs[i * 2] = u;
      uvs[i * 2 + 1] = 0.5;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'color' && name !== 'uv') g.deleteAttribute(name);
    }
    g.clearGroups();
    this.pieces.push(g);
    return this;
  }

  /** Plain box, w along x, h along y, d along z. */
  box(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): this {
    return this.add(new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz);
  }

  /** How far the bevelled waist of a slab with chamfer `c` stands proud of its nominal w x h section (metres). */
  static swell(c: number): number {
    return c * 0.7;
  }

  /**
   * Box along z whose four long edges are chamfered by `c` (the workhorse of every receiver and shroud).
   * Its ends are bevelled too, so between them the section is `swell(c)` larger all round than w x h.
   */
  slab(w: number, h: number, d: number, c: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): this {
    const hw = w / 2;
    const hh = h / 2;
    const k = Math.min(c, hw * 0.95, hh * 0.95);
    const shape = new THREE.Shape();
    shape.moveTo(-hw + k, -hh);
    shape.lineTo(hw - k, -hh);
    shape.lineTo(hw, -hh + k);
    shape.lineTo(hw, hh - k);
    shape.lineTo(hw - k, hh);
    shape.lineTo(-hw + k, hh);
    shape.lineTo(-hw, hh - k);
    shape.lineTo(-hw, -hh + k);
    shape.closePath();
    const e = Math.min(Sculpt.swell(k), d * 0.2);
    const g = new THREE.ExtrudeGeometry(shape, { depth: d - 2 * e, bevelEnabled: e > 0, bevelThickness: e, bevelSize: e, bevelSegments: 1, steps: 1 });
    g.translate(0, 0, -(d - 2 * e) / 2);
    return this.add(g, x, y, z, rx, ry, rz);
  }

  /**
   * Side profile extruded across the gun: `profile` is a closed outline of [forward, up] pairs in metres
   * (counter-clockwise seen from the gun's right side), `w` its width, `c` the chamfer of its side edges.
   */
  prism(profile: readonly (readonly [number, number])[], w: number, c: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): this {
    const shape = new THREE.Shape();
    profile.forEach((p, i) => (i === 0 ? shape.moveTo(p[0], p[1]) : shape.lineTo(p[0], p[1])));
    shape.closePath();
    const e = Math.min(c, w * 0.3);
    const depth = w - 2 * e;
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: e > 0, bevelThickness: e, bevelSize: e, bevelSegments: 1, steps: 1 });
    // Shape x (forward) -> -z, shape z (extrusion) -> x.
    g.translate(0, 0, -depth / 2);
    g.rotateY(Math.PI / 2);
    return this.add(g, x, y, z, rx, ry, rz);
  }

  /** Cylinder along z: radius `r` at the front (-z) end, `rBack` at the back (default the same). */
  tube(r: number, len: number, sides: number, x: number, y: number, z: number, rBack = r, rx = 0, ry = 0, rz = 0): this {
    const g = new THREE.CylinderGeometry(rBack, r, len, sides, 1, false);
    // Cylinder axis y -> z, its top (+y, radiusTop) to +z (the back).
    g.rotateX(Math.PI / 2);
    return this.add(g, x, y, z, rx, ry, rz);
  }

  /** Ring (open tube wall) along z. */
  ring(r: number, thickness: number, len: number, sides: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): this {
    const outline = [
      new THREE.Vector2(r - thickness, -len / 2),
      new THREE.Vector2(r, -len / 2),
      new THREE.Vector2(r, len / 2),
      new THREE.Vector2(r - thickness, len / 2),
      new THREE.Vector2(r - thickness, -len / 2),
    ];
    const g = new THREE.LatheGeometry(outline, sides);
    g.rotateX(Math.PI / 2);
    g.computeVertexNormals();
    return this.add(g, x, y, z, rx, ry, rz);
  }

  /** Merge everything added so far into one geometry (the kit can be reused afterwards). */
  build(mirrorX = false): THREE.BufferGeometry {
    const merged = mergeGeometries(this.pieces, false);
    for (const piece of this.pieces) piece.dispose();
    this.pieces.length = 0;
    if (!merged) return new THREE.BufferGeometry();
    if (mirrorX) mirror(merged);
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    return merged;
  }
}

/** Mirror a non-indexed geometry across the YZ plane, keeping its faces outward. */
function mirror(g: THREE.BufferGeometry): void {
  const names = Object.keys(g.attributes);
  for (const name of names) {
    const attr = g.getAttribute(name) as THREE.BufferAttribute;
    const size = attr.itemSize;
    const data = attr.array as Float32Array;
    if (name === 'position' || name === 'normal') {
      for (let i = 0; i < data.length; i += size) data[i] = -(data[i] as number);
    }
    // Swap the 2nd and 3rd vertex of every triangle.
    for (let t = 0; t + 2 < attr.count; t += 3) {
      for (let k = 0; k < size; k++) {
        const a = (t + 1) * size + k;
        const b = (t + 2) * size + k;
        const tmp = data[a] as number;
        data[a] = data[b] as number;
        data[b] = tmp;
      }
    }
    attr.needsUpdate = true;
  }
}
