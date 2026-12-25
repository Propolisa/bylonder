// Shares a process
// The node materials' debug view (src/nodes/blender/debug-view.js): without views a material builds as before, with no
// view branch, term branch or define; with views each data output of a node has a branch, chosen by a define, and the
// surface's terms are Babylon's debug modes or branches of their own.
import assert from 'node:assert/strict';
import { NullEngine, Scene } from '@babylonjs/core';
import { nodeMaterialFromTree } from '../src/nodes/blender/shader-nodes.js';
import { DEBUG_TERMS } from '../src/nodes/blender/debug-view.js';

const scene = new Scene(new NullEngine());
const tree = {
  nodes: [{ idname: 'ShaderNodeTexChecker', name: 'Checker' }, { idname: 'ShaderNodeBsdfPrincipled', name: 'Principled' }, { idname: 'ShaderNodeOutputMaterial', name: 'Material Output' }],
  links: [['Checker', 'Color', 'Principled', 'Base Color'], ['Principled', 'BSDF', 'Material Output', 'Surface']],
};
const built = async (views) => {
  const { material } = nodeMaterialFromTree(`Views ${views}`, scene, tree);
  material.blenderDebugViews = views;
  material.build();
  if (material._buildIsInProgress) await new Promise((resolve) => material.onBuildObservable.addOnce(resolve));
  return material;
};

const plain = await built(false);
const code = plain._fragmentCompilationState._builtCompilationString;
assert.doesNotMatch(code, /BL_DEBUG_VIEW|BL_DEBUG_TERM/, 'no views: no view or term branch');
assert.equal(plain.blenderDebugOutputs, undefined, 'no views: no outputs walked');

const viewed = await built(true);
const viewedCode = viewed._fragmentCompilationState._builtCompilationString;
assert.deepEqual(viewed.blenderDebugOutputs, [{ node: 'Checker', socket: 'Color' }], 'its linked data output listed, the closure left to relinking');
assert.match(viewedCode, /#if BL_DEBUG_VIEW == 0/, 'a branch per data output');
assert.match(viewedCode, new RegExp(`#if BL_DEBUG_TERM == ${DEBUG_TERMS.findIndex((t) => t.name === 'Reflection')}`), 'its own term branches');
console.log(`debug view: no code without views; ${viewed.blenderDebugOutputs.length} node outputs and ${DEBUG_TERMS.length} terms with them`);
