// SPDX-License-Identifier: MIT OR Apache-2.0
// Ray traversal of bvh.js's hierarchy in WGSL: closest hit and any hit, a stack in workgroup memory. The including
// shader sets `lane` and binds `nodes` and `triangles` as read-only storage arrays of vec4f.
export const traceWGSL = (lanes) => /* wgsl */ `
const NO_HIT = 3.4e38;
// A triangle's material index, in v0.w's low bits.
const MATERIAL = 0xffffffu;
// Each invocation's traversal stack in workgroup memory, entry i at i * LANES + lane (lane: local_invocation_index),
// interleaved so that neighbouring lanes use different banks.
const LANES = ${lanes}u;
var<workgroup> stacks: array<i32, ${lanes * 32}>;
var<private> lane: u32;
struct Hit { t: f32, u: f32, v: f32, triangle: u32 }

fn slab(lo: vec3f, hi: vec3f, origin: vec3f, inverse: vec3f, far: f32) -> f32 {
  let a = (lo - origin) * inverse;
  let b = (hi - origin) * inverse;
  let enter = max(max(min(a.x, b.x), min(a.y, b.y)), max(min(a.z, b.z), 0.0));
  let leave = min(min(max(a.x, b.x), max(a.y, b.y)), min(max(a.z, b.z), far));
  return select(NO_HIT, enter, enter <= leave);
}

// Möller-Trumbore against triangle i (v0, e1, e2); t, or NO_HIT.
fn triangle(i: u32, origin: vec3f, direction: vec3f, far: f32, uv: ptr<function, vec2f>) -> f32 {
  let v0 = triangles[i * 3u].xyz;
  let e1 = triangles[i * 3u + 1u].xyz;
  let e2 = triangles[i * 3u + 2u].xyz;
  let p = cross(direction, e2);
  let det = dot(e1, p);
  if (abs(det) < 1e-12) { return NO_HIT; }
  let inv = 1.0 / det;
  let s = origin - v0;
  let u = dot(s, p) * inv;
  let q = cross(s, e1);
  let v = dot(direction, q) * inv;
  let t = dot(e2, q) * inv;
  if (u < 0.0 || v < 0.0 || u + v > 1.0 || t <= 0.0 || t >= far) { return NO_HIT; }
  *uv = vec2f(u, v);
  return t;
}

// Only triangles visible to rays of the kind (their v0.w's high byte, a mask of kinds) are hit.
fn trace(origin: vec3f, direction: vec3f, far: f32, any: bool, kind: u32) -> Hit {
  var hit = Hit(far, 0.0, 0.0, 0xffffffffu);
  let inverse = 1.0 / select(direction, vec3f(1e-20), abs(direction) < vec3f(1e-20));
  var depth = 0u;
  var current = 0;
  loop {
    if (current >= 0) {
      let n = u32(current) * 4u;
      let a = nodes[n];
      let b = nodes[n + 1u];
      let ta = slab(a.xyz, b.xyz, origin, inverse, hit.t);
      let tb = slab(nodes[n + 2u].xyz, nodes[n + 3u].xyz, origin, inverse, hit.t);
      let childA = bitcast<i32>(a.w);
      let childB = bitcast<i32>(b.w);
      if (ta < NO_HIT && tb < NO_HIT) {
        let nearA = ta <= tb;
        stacks[depth * LANES + lane] = select(childA, childB, nearA);
        depth++;
        current = select(childB, childA, nearA);
        continue;
      }
      if (ta < NO_HIT) { current = childA; continue; }
      if (tb < NO_HIT) { current = childB; continue; }
    } else {
      let code = -1 - current;
      let first = u32(code >> 3u);
      for (var i = first; i < first + u32(code & 7); i++) {
        if (((bitcast<u32>(triangles[i * 3u].w) >> 24u) & kind) == 0u) { continue; }
        var uv: vec2f;
        let t = triangle(i, origin, direction, hit.t, &uv);
        if (t < hit.t) {
          hit = Hit(t, uv.x, uv.y, i);
          if (any) { return hit; }
        }
      }
    }
    if (depth == 0u) { break; }
    depth--;
    current = stacks[depth * LANES + lane];
  }
  return hit;
}
`;
