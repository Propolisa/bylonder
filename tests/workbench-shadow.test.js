// Shares a process
import assert from 'node:assert/strict';
import { shadowDirection, shadowShader } from '../src/draw/workbench-shadow.js';

// ShadowPass::init's light: the scene's direction with y and z swapped and x and z negated.
assert.deepEqual(shadowDirection([0.1, 0.2, 0.3]), [-0.1, 0.3, -0.2]);

// Blender's shadow shader (workbench_shadow.bsl.hh as its shader tool lowers it) in each variant the pass draws: GLSL ES
// with the shader tool's macros resolved and Blender's vertex entry as main's.
for (const caps of [false, true]) for (const manifold of [false, true]) {
  const { vertex } = shadowShader(caps, manifold);
  assert.match(vertex, /void bl_main\(/, `caps ${caps}, manifold ${manifold}: Blender's entry`);
  assert.doesNotMatch(vertex, /\b(srt_access|_ref|constexpr|SHADER_LIBRARY_CREATE_INFO|NAN_FLT)\b/, `caps ${caps}, manifold ${manifold}: macros resolved`);
  assert.match(vertex, caps ? /_geometry_main_caps\(gs,/ : /_geometry_main\(gs,/);
}
console.log("Workbench Shadow: Blender's light direction and shadow shader variants");
