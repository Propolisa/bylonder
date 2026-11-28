// A node material built with no node library: each node of the tree is the block of the unit registered for its type
// (runtime/node-materials.js BlenderUnitBlock), and an output unit's values are lit by Babylon's PBR block.
import assert from 'node:assert/strict';
import { NullEngine, Scene } from '@babylonjs/core';
import { register } from '../src/io_scene_babylon/runtime/units.js';
import { nodeMaterialFromTree } from '../src/io_scene_babylon/runtime/node-materials.js';

const piece = (call, params, code) => ({ functions: {}, call, params, code: `void ${call}(${params.map((p) => `${p.output !== undefined ? 'out ' : ''}${p.type} ${p.input ?? p.output ?? 'g'}`).join(', ')}) { ${code} }` });
register('node:ShaderNodeRGB', { shader: () => piece('unit_rgb', [{ type: 'vec4', output: 'Color' }], 'Color = vec4(1.0, 0.5, 0.25, 1.0);') });
// The template unit of docs/units/shader-node.js: an input and an output of one name.
register('node:ShaderNodeInvert', (await import('../docs/units/shader-node.js')).default['node:ShaderNodeInvert']);
register('node:ShaderNodeMath', { shader: ({ settings }) => piece(`unit_math_${settings.operation}`, [{ type: 'float', input: 'Value' }, { type: 'float', output: 'Value_out' }], 'Value_out = Value * 2.0;') });
register('node:ShaderNodeOutputMaterial', { shader: () => piece('unit_output', [
  { type: 'vec4', input: 'Surface' }, { type: 'float', input: 'Roughness' }, { type: 'vec3', geometry: '__normal' },
  { type: 'vec3', output: 'baseColor' }, { type: 'float', output: 'roughness' },
], 'baseColor = Surface.rgb; roughness = Roughness;') });

const scene = new Scene(new NullEngine());
const tree = {
  nodes: [
    { name: 'RGB', idname: 'ShaderNodeRGB', properties: {}, values: {} },
    { name: 'Invert', idname: 'ShaderNodeInvert', properties: {}, values: { Fac: 1 } },
    { name: 'Math', idname: 'ShaderNodeMath', properties: { operation: 'MULTIPLY' }, values: { Value: 0.25 } },
    { name: 'Frame', idname: 'NodeFrame' },
    { name: 'Gone', idname: 'ShaderNodeTexNoise', properties: {}, values: {} },
    { name: 'Material Output', idname: 'ShaderNodeOutputMaterial', properties: { target: 'ALL', is_active_output: true }, values: {} },
  ],
  links: [['RGB', 'Color', 'Invert', 'Color'], ['Invert', 'Color', 'Material Output', 'Surface'], ['Math', 'Value_out', 'Material Output', 'Roughness']],
};
const { material, missing } = nodeMaterialFromTree('units', scene, tree);
assert.deepEqual(missing, ['ShaderNodeTexNoise'], 'a node with no unit and no library is left out and named');
await new Promise((resolve, reject) => {
  if (material._buildWasSuccessful) resolve();
  material.onBuildObservable.addOnce(resolve);
  material.onBuildErrorObservable.addOnce((error) => reject(Error(String(error))));
});
const code = material.compiledShaders;
for (const call of ['unit_rgb(', 'my_invert(', 'unit_math_MULTIPLY(', 'unit_output(']) assert.ok(code.includes(call), `the fragment shader calls ${call}`);
assert.equal(material.getBlockByName('Math').values.Value, 0.25, "an unlinked input is a uniform of the node's value");
assert.ok(material.getBlockByPredicate((b) => b.getClassName() === 'PBRMetallicRoughnessBlock' || b.name === 'blender:surface'), "the output's values are lit by Babylon's PBR block");
scene.getEngine().dispose();
console.log('Node material units: a tree built from registered units alone, its output lit by Babylon\'s PBR block');
