// Shares a process
// EEVEE's Fast GI in the app: its horizon scan is Blender's own (eevee_fast_gi.bsl.hh as Blender's shader tool lowers
// it), linked whole with the library it calls and none of the shader tool's macros left, and its thickness parameters
// are EEVEE's (ScreenThicknessParameters::build) for a projection.
import assert from 'node:assert/strict';
import { Matrix } from '@babylonjs/core';
import { scanShader, thicknessParameters } from '../src/draw/fast-gi.js';

const shader = scanShader(8);
assert.match(shader, /float eevee_fast_gi_evalTfloat\(/, "Blender's scan, its AO instance");
assert.match(shader, /#define STEP_COUNT 8/, 'its step count a compile-time constant, as Blender specializes it');
for (const left of ['srt_access', 'constexpr', '#include', 'eSamplingDimension']) assert.ok(!shader.includes(left), `nothing of the shader tool's left: ${left}`);
for (const call of [...shader.matchAll(/\bbl_(\w+)\(/g)].map((m) => m[1])) assert.match(shader, new RegExp(`\\bbl_${call}\\([^)]*\\)\\s*\\{`), `bl_${call} is defined`);

// A perspective projection of near 0.1 and far 100 in Blender's GL convention, for a 200 x 100 view at 8 steps: its
// pixel's radius at unit distance times 4 * sqrt(64 / 8), and the projection's m[14] halved.
const near = 0.1, far = 100, winmat = Matrix.FromValues(1, 0, 0, 0, 0, 2, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, -2 * far * near / (far - near), 0);
const [ndcScale, ndcBias, vsScale, vsBias] = thicknessParameters(winmat, 200, 100, 8, 0.1);
const pixelRadius = Math.hypot(2 * near / 200, near / 100) / near;
assert.ok(Math.abs(ndcScale - winmat.m[14] / 2) < 1e-9 && ndcBias === 0, 'NDC scale from the projection');
assert.ok(Math.abs(vsScale - pixelRadius * 4 * Math.sqrt(8)) < 1e-9 && vsBias === -0.1, 'view thickness from the pixel size and Thickness Near');
console.log("Fast GI: Blender's horizon scan links whole, with EEVEE's thickness parameters");
