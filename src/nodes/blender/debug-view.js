// A node material's debug view: the material shows one node's output instead of its Surface, as Blender's Connect to
// Output (Shift+Alt+click in the Shader Editor) shows it, a color as emission of that color and a value as grey. While a
// material has views on (`blenderDebugViews`), its display block writes each node output under a define
// (BL_DEBUG_VIEW == n), so choosing an output (`blenderDebugView`, -1 for the Surface) is a define change whose effect
// Babylon caches: after a view's first compile, switching back to it compiles nothing. Without views a build emits and
// defines nothing more than before.
import { NodeMaterialBlockConnectionPointTypes as T } from '@babylonjs/core';

export const DEBUG_VIEW = 'BL_DEBUG_VIEW';
const AS_COLOR = {
  [T.Float]: (v) => `vec4(vec3(${v}), 1.0)`,
  [T.Vector2]: (v) => `vec4(${v}, 0.0, 1.0)`,
  [T.Vector3]: (v) => `vec4(${v}, 1.0)`,
  [T.Color3]: (v) => `vec4(${v}, 1.0)`,
  [T.Vector4]: (v) => `vec4(${v}.rgb, 1.0)`,
  [T.Color4]: (v) => `vec4(${v}.rgb, 1.0)`,
};

// A shader output (a closure), which a view shows by relinking instead.
const isClosure = (output) => output.ownerBlock.declaration?.outputs.find((s) => s.identifier === output.name)?.type === 'SHADER';

// The outputs a view can show: Blender nodes' connected data outputs computed in the fragment shader so far, in tree order.
function viewedOutputs(state, material) {
  return material.attachedBlocks.flatMap((block) => (block.idname ? block.outputs : []))
    .filter((output) => output.hasEndpoints && AS_COLOR[output.type] && !isClosure(output) && output.associatedVariableName
      && state.compilationString.includes(output.associatedVariableName));
}

// The display block's code choosing a view, writing `color`; empty while the material has no views.
export function debugViewCode(state, color) {
  const material = state.sharedData.nodeMaterial;
  if (!material.blenderDebugViews) return '';
  const outputs = viewedOutputs(state, material);
  material.blenderDebugOutputs = outputs.map((output) => ({ node: output.ownerBlock.name, socket: output.name }));
  return outputs.map((output, n) => `#if ${DEBUG_VIEW} == ${n}\n${color} = ${AS_COLOR[output.type](output.associatedVariableName)};\n#endif\n`).join('');
}

// The view's define, set only while the material has views.
export function debugViewDefines(defines, material) {
  if (material.blenderDebugViews) defines.setValue(DEBUG_VIEW, material.blenderDebugView ?? -1, true);
}

// A surface's terms (`blenderDebugTerm`, an index here): Babylon's PBR debug modes (its DEBUGMODE define, as the
// Inspector's Debug panel sets it), and the final refraction and environment reflection the PBR block adds up, which
// it has no mode for.
export const DEBUG_TERMS = [
  { name: 'Environment Reflection', mode: 41 }, { name: 'Environment Refraction', mode: 40 },
  { name: 'Reflectance', mode: 83 }, { name: 'Refraction Transmittance', mode: 70 },
  { name: 'Diffuse Lights', mode: 50 }, { name: 'Specular Lights', mode: 51 }, { name: 'Environment Irradiance', mode: 54 },
  { name: 'Albedo', mode: 60 },
  { name: 'Refraction', code: 'subSurfaceOut.finalRefraction', when: 'SS_REFRACTION' },
  { name: 'Reflection', code: 'finalRadianceScaled', when: 'REFLECTION' },
];
const DEBUG_TERM = 'BL_DEBUG_TERM';

// A surface block's defines for the material's term: Babylon's mode over the whole view, or one of its own.
// Called before the block's own prepareDefines, which turns its debug mode into Babylon's define.
export function debugTermDefines(block, defines, material) {
  const term = material.blenderDebugViews ? DEBUG_TERMS[material.blenderDebugTerm] : null;
  if (term?.mode || block.debugMode) Object.assign(block, { debugMode: term?.mode ?? 0, debugLimit: -1 });
  if (material.blenderDebugViews) defines.setValue(DEBUG_TERM, term?.code ? material.blenderDebugTerm : -1, true);
}

// The surface block's own terms, written and returned with as Babylon's debug modes are; empty without views.
export function debugTermCode(state) {
  if (!state.sharedData.nodeMaterial.blenderDebugViews) return '';
  return DEBUG_TERMS.map((term, n) => (term.code ? `#if ${DEBUG_TERM} == ${n} && defined(${term.when})\ngl_FragColor = vec4(${term.code}, 1.0);\nreturn;\n#endif\n` : '')).join('');
}
