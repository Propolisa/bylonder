// SPDX-License-Identifier: MIT OR Apache-2.0
// Ray traversal of bvh.js's hierarchies in WGSL: the instances' (TLAS) in world space, then each instance's object's
// (BLAS) in its own space; closest hit and any hit, one stack in workgroup memory for both. The including shader sets
// `lane` and binds `nodes` (every object's nodes), `top` (the instances, then the TLAS's nodes from world.tlas) and
// `triangles` as read-only storage arrays of vec4f. An instance is four vec4s: world to object as three rows, then its
// object's root node.
export const traceWGSL = (lanes) => /* wgsl */ `
const NO_HIT = 3.4e38;
const NONE = 0xffffffffu;
// A triangle's material index, in v0.w's low bits; the ray kinds that see it in its high byte.
const MATERIAL = 0xffffffu;
const STACK = 48u;
// Each invocation's traversal stack in workgroup memory, entry i at i * LANES + lane (lane: local_invocation_index),
// interleaved so that neighbouring lanes use different banks.
const LANES = ${lanes}u;
var<workgroup> stacks: array<i32, ${lanes * 48}>;
var<private> lane: u32;
struct Hit { t: f32, u: f32, v: f32, triangle: u32, instance: u32 }

fn slab(lo: vec3f, hi: vec3f, origin: vec3f, inverse: vec3f, far: f32) -> f32 {
  let a = (lo - origin) * inverse;
  let b = (hi - origin) * inverse;
  let enter = max(max(min(a.x, b.x), min(a.y, b.y)), max(min(a.z, b.z), 0.0));
  let leave = min(min(max(a.x, b.x), max(a.y, b.y)), min(max(a.z, b.z), far));
  return select(NO_HIT, enter, enter <= leave);
}
fn inverted(direction: vec3f) -> vec3f { return 1.0 / select(direction, vec3f(1e-20), abs(direction) < vec3f(1e-20)); }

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

// The instance's object's triangles visible to rays of the kind, the ray taken into its space (not normalized, so t
// stays the world's); its stack from \`base\` on. Whether it hit.
fn instance_hit(instance: u32, origin: vec3f, direction: vec3f, any: bool, kind: u32, base: u32, hit: ptr<function, Hit>) -> bool {
  let m = instance * 4u;
  let r0 = top[m];
  let r1 = top[m + 1u];
  let r2 = top[m + 2u];
  let o = vec3f(dot(r0.xyz, origin) + r0.w, dot(r1.xyz, origin) + r1.w, dot(r2.xyz, origin) + r2.w);
  let d = vec3f(dot(r0.xyz, direction), dot(r1.xyz, direction), dot(r2.xyz, direction));
  let inverse = inverted(d);
  var found = false;
  var depth = base;
  var current = bitcast<i32>(top[m + 3u].x);
  loop {
    if (current >= 0) {
      let n = u32(current) * 4u;
      let a = nodes[n];
      let b = nodes[n + 1u];
      let ta = slab(a.xyz, b.xyz, o, inverse, (*hit).t);
      let tb = slab(nodes[n + 2u].xyz, nodes[n + 3u].xyz, o, inverse, (*hit).t);
      let childA = bitcast<i32>(a.w);
      let childB = bitcast<i32>(b.w);
      if (ta < NO_HIT && tb < NO_HIT && depth < STACK) {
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
        let t = triangle(i, o, d, (*hit).t, &uv);
        if (t < (*hit).t) {
          *hit = Hit(t, uv.x, uv.y, i, instance);
          found = true;
          if (any) { return true; }
        }
      }
    }
    if (depth == base) { break; }
    depth--;
    current = stacks[depth * LANES + lane];
  }
  return found;
}

// The nearest triangle (or with \`any\`, the first found) visible to rays of the kind along the ray before far.
fn trace(origin: vec3f, direction: vec3f, far: f32, any: bool, kind: u32) -> Hit {
  var hit = Hit(far, 0.0, 0.0, NONE, NONE);
  if (world.instances == 0u) { return hit; }
  let inverse = inverted(direction);
  var depth = 0u;
  var current = 0;
  loop {
    if (current >= 0) {
      let n = world.tlas + u32(current) * 4u;
      let a = top[n];
      let b = top[n + 1u];
      let ta = slab(a.xyz, b.xyz, origin, inverse, hit.t);
      let tb = slab(top[n + 2u].xyz, top[n + 3u].xyz, origin, inverse, hit.t);
      let childA = bitcast<i32>(a.w);
      let childB = bitcast<i32>(b.w);
      if (ta < NO_HIT && tb < NO_HIT && depth < STACK) {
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
        if (instance_hit(i, origin, direction, any, kind, depth, &hit) && any) { return hit; }
      }
    }
    if (depth == 0u) { break; }
    depth--;
    current = stacks[depth * LANES + lane];
  }
  return hit;
}
`;
