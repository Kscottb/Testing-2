/**
 * Posing of rigid limb segments. A segment is modelled hanging from its origin: its length runs down
 * local -Y and its front (the knee cap, the shin guard) faces local +Z. aimLimb() hangs it between two
 * points of its parent's space, so legs can be driven by where their feet stand instead of by joint
 * angles — which is what keeps a planted foot planted while the body moves over it.
 *
 * Everything is passed as vectors, never as loose numbers: a fraction that crosses a call the optimiser
 * did not inline is boxed on the heap, and these run for every leg of every machine on every substep.
 */
import * as THREE from 'three';

const basis = new THREE.Matrix4();
const ax = new THREE.Vector3();
const ay = new THREE.Vector3();
const az = new THREE.Vector3();

/**
 * Hang `part` from `from` so that it points at `to`, its front turned as far toward `front` as the
 * direction allows. With `length` (the modelled length of the segment) it is stretched to reach `to`
 * exactly; without, it keeps its size. It returns nothing on purpose: a fraction handed back from a
 * call the optimiser did not inline is boxed on the heap.
 */
export function aimLimb(part: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, front: THREE.Vector3, length = 0): void {
  ay.subVectors(from, to);
  const reach = ay.length();
  part.position.copy(from);
  if (reach < 1e-6) return;
  ay.multiplyScalar(1 / reach);
  az.copy(front).addScaledVector(ay, -front.dot(ay));
  if (az.lengthSq() < 1e-8) {
    // `front` runs along the limb: any direction across it will do.
    if (Math.abs(ay.x) < 0.9) az.set(1, 0, 0);
    else az.set(0, 0, 1);
    az.addScaledVector(ay, -az.dot(ay));
  }
  az.normalize();
  ax.crossVectors(ay, az);
  part.quaternion.setFromRotationMatrix(basis.makeBasis(ax, ay, az));
  if (length > 0) part.scale.y = reach / length;
}

/**
 * The knee of a two-segment leg from `hip` to `foot` with segment lengths `upper` and `lower`, bending
 * toward `bend`, into `out`. A foot out of reach gives a straight leg; one too close a fully folded one.
 */
export function solveKnee(hip: THREE.Vector3, foot: THREE.Vector3, bend: THREE.Vector3, upper: number, lower: number, out: THREE.Vector3): THREE.Vector3 {
  ay.subVectors(foot, hip);
  const span = ay.length();
  if (span < 1e-6) return out.copy(hip).addScaledVector(bend, upper);
  ay.multiplyScalar(1 / span);
  const reach = Math.min(Math.max(span, Math.abs(upper - lower) + 1e-3), upper + lower - 1e-3);
  // Distance from the hip to the foot of the knee's perpendicular on the hip-foot line, and its height.
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const off = Math.sqrt(Math.max(0, upper * upper - along * along));
  az.copy(bend).addScaledVector(ay, -bend.dot(ay));
  if (az.lengthSq() < 1e-8) az.set(0, 0, 1).addScaledVector(ay, -ay.z);
  az.normalize();
  return out.copy(hip).addScaledVector(ay, along).addScaledVector(az, off);
}
