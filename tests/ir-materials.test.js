// tags: materials, webgpu
// Materials on the IR: an exported material is its graph's key, which the page builds with the editor's own blocks
// (runtime/page-materials.js); built from the IR alone, it compiles to WGSL as Babylon's WebGPU engine does, and a unit
// registered for node:ShaderNodeTexNoise takes over that node with nothing else changed.
import assert from 'node:assert/strict';
import { FreeCamera, Material, MeshBuilder, NullEngine, Scene, Vector3 } from '@babylonjs/core';
import { BlenderNodeMaterial, nodeMaterialFromTree, treeFromGraph } from '../src/nodes/blender/shader-nodes.js';
import { exportNodeMaterial } from '../src/io_scene_babylon/node-material-export.js';
import { register, unregister } from '../src/io_scene_babylon/runtime/units.js';
import { compilersPresent, createCompilers, WebGPUShaderEngine } from './webgpu-shaders.js';

const RAMP = { color_ramp: { color_mode: 'RGB', interpolation: 'LINEAR', hue_interpolation: 'NEAR',
  elements: [{ position: 0, color: [0, 0, 0, 1] }, { position: 0.5, color: [1, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }] } };
const TREES = {
  Lava: [[['ShaderNodeTexNoise', 'Noise'], ['ShaderNodeValToRGB', 'Ramp', RAMP], ['ShaderNodeBsdfPrincipled', 'Principled']],
    [['Noise', 'Fac', 'Ramp', 'Fac'], ['Ramp', 'Color', 'Principled', 'Base Color'], ['Ramp', 'Color', 'Principled', 'Emission Color'], ['Principled', 'BSDF', 'Material Output', 'Surface']]],
  'Lava 2': [[['ShaderNodeTexNoise', 'Noise'], ['ShaderNodeValToRGB', 'Ramp', RAMP], ['ShaderNodeBsdfPrincipled', 'Principled']],
    [['Noise', 'Fac', 'Ramp', 'Fac'], ['Ramp', 'Color', 'Principled', 'Base Color'], ['Ramp', 'Color', 'Principled', 'Emission Color'], ['Principled', 'BSDF', 'Material Output', 'Surface']]],
  Planet: [[['ShaderNodeTexCoord', 'Coordinates'], ['ShaderNodeTexNoise', 'Noise'], ['ShaderNodeMath', 'Math', { operation: 'MULTIPLY' }], ['ShaderNodeBsdfDiffuse', 'Diffuse'],
    ['ShaderNodeBsdfGlossy', 'Glossy'], ['ShaderNodeMixShader', 'Mix']],
  [['Coordinates', 'Object', 'Noise', 'Vector'], ['Noise', 'Color', 'Diffuse', 'Color'], ['Noise', 'Fac', 'Math', 'Value'], ['Math', 'Value', 'Mix', 'Fac'],
    ['Diffuse', 'BSDF', 'Mix', 'Shader'], ['Glossy', 'BSDF', 'Mix', 'Shader_001'], ['Mix', 'Shader', 'Material Output', 'Surface']]],
  // A tangent space normal map, whose tangent reads the object's inverse matrix.
  Bumpy: [[['ShaderNodeTexNoise', 'Noise'], ['ShaderNodeNormalMap', 'Normal Map'], ['ShaderNodeBsdfPrincipled', 'Principled']],
    [['Noise', 'Color', 'Normal Map', 'Color'], ['Normal Map', 'Normal', 'Principled', 'Normal'], ['Principled', 'BSDF', 'Material Output', 'Surface']]],
  // A value linked into a shader input: an Emission of it, as Blender casts it.
  Glow: [[['ShaderNodeTexNoise', 'Noise']], [['Noise', 'Color', 'Material Output', 'Surface']]],
};

const engine = new NullEngine(), scene = new Scene(engine);
const materials = Object.entries(TREES).map(([name, [nodes, links]], i) => {
  const tree = { nodes: [...nodes.map(([idname, node, properties]) => ({ idname, name: node, properties })), { idname: 'ShaderNodeOutputMaterial', name: 'Material Output' }], links };
  const { material } = nodeMaterialFromTree(name, scene, tree);
  Object.assign(MeshBuilder.CreateSphere(name, {}, scene), { material }).position.x = i;
  return [material, tree];
});
for (let i = 0; i < 50 && materials.some(([m]) => !m._sharedData || m._buildIsInProgress); i++) await new Promise((resolve) => setTimeout(resolve, 50));

// The IR as the export writes it (ir-graphs.js): each tree a graph, its unlinked inputs by socket, the Noise scales as
// properties a page sets.
const ir = { schema: 'bylonder-ir', version: 1, ids: {}, references: [], properties: {}, graphs: {}, entities: {}, order: [] };
const key = (name) => `MA:${name}/node_tree`;
for (const [material, tree] of materials) {
  const linked = new Set(tree.links.map(([, , to, input]) => `${to}\0${input}`));
  ir.graphs[key(material.name)] = { type: 'SHADER', links: tree.links, nodes: tree.nodes.map(({ idname, name, properties }) => {
    const block = material.attachedBlocks.find((b) => b.name === name);
    const inputs = Object.fromEntries(Object.entries(block.values).filter(([id]) => !linked.has(`${name}\0${id}`)).map(([id, value]) => {
      if (idname !== 'ShaderNodeTexNoise' || id !== 'Scale') return [id, value];
      const path = `materials["${material.name}"].node_tree.nodes["${name}"].inputs[2].default_value`;
      ir.properties[path] = { id: `MA:${material.name}`, type: 'FLOAT', default: value };
      return [id, { property: path }];
    }));
    return { name, type: `node:${idname}`, settings: properties ?? {}, inputs };
  }) };
}

const ready = async (material) => {
  for (let i = 0; i < 100 && !material._buildWasSuccessful; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return material._buildWasSuccessful;
};

// No inverse() of a product in a material's shader: the GLSL to WGSL conversion repeats its argument in every term of
// the inverse, which DXC (WebGPU on D3D12) took up to 140 s to compile.
const INVERTED_PRODUCT = /\binverse\((?:[^()]|\([^()]*\))*?\*/;

// An exported material is its graph's key, which the page builds with the app's blocks (BlenderNodeMaterial.Parse),
// the tables its nodes read recorded (a Color Ramp's).
const entries = [];
for (const [material] of materials) {
  const entry = await exportNodeMaterial(material, { graph: key(material.name) });
  assert.equal(entry.blenderGraph, key(material.name), `${material.name}: the export names its graph`);
  assert.equal(!!entry.blenderHost.tables.colorRampTable, material.name.startsWith('Lava'), `${material.name}: the tables its nodes read are recorded`);
  const parsed = Material.Parse({ ...entry, blenderTree: treeFromGraph(ir.graphs[entry.blenderGraph], ir.properties) }, new Scene(engine), '');
  assert.ok(parsed instanceof BlenderNodeMaterial && await ready(parsed), `${material.name}: the page builds it from the IR`);
  entries.push(entry);
}

// From the IR alone, on Babylon's WebGPU path: compiled by glslang and Tint.
const compiler = compilersPresent() ? await createCompilers() : null;
const gpu = compiler ? new WebGPUShaderEngine(compiler) : new NullEngine(), view = new Scene(gpu);
new FreeCamera('camera', new Vector3(0, 0, -5), view);
// A color ramp's table, which a NullEngine never marks as uploaded.
const createRawTexture = gpu.createRawTexture.bind(gpu);
gpu.createRawTexture = (...args) => Object.assign(createRawTexture(...args), { isReady: true });
const parse = (entry, name) => Material.Parse({ ...entry, name, id: name, blenderTree: treeFromGraph(ir.graphs[entry.blenderGraph], ir.properties) }, view, '');
const compiled = async (material) => {
  assert.ok(await ready(material), `${material.name}: builds from the IR`);
  const fragment = material._fragmentCompilationState._builtCompilationString;
  assert.doesNotMatch(fragment, INVERTED_PRODUCT, `${material.name}: inverts no product of matrices`);
  if (!compiler) return fragment;
  const mesh = Object.assign(MeshBuilder.CreateSphere(material.name, {}, view), { material }), from = gpu.results.length;
  let drawn = false;
  for (let i = 0; i < 300 && !drawn; i++) { drawn = material.isReadyForSubMesh(mesh, mesh.subMeshes[0]); await new Promise((resolve) => setTimeout(resolve, 10)); }
  // A material of the same shader as one before reuses its effect.
  assert.ok(drawn, `${material.name}: compiled`);
  for (const { errors } of gpu.results.slice(from)) assert.deepEqual(errors, [], material.name);
  return fragment;
};
for (const entry of entries) await compiled(parse(entry, `${entry.name} (IR)`));

// A stand-in for Noise Texture takes over every Noise node.
register('node:ShaderNodeTexNoise', {
  shader: () => ({ functions: {}, call: 'stand_in_noise', code: 'void stand_in_noise(float scale, out float fac, out vec4 color) { fac = 0.5 * scale; color = vec4(vec3(fac), 1.0); }',
    params: [{ input: 'Scale', type: 'float' }, { output: 'Fac', type: 'float' }, { output: 'Color', type: 'vec4' }] }),
});
try {
  const fragment = await compiled(parse(entries.find((e) => e.name === 'Planet'), 'Planet (stand-in)'));
  assert.match(fragment, /stand_in_noise\(/, 'the stand-in runs');
  assert.doesNotMatch(fragment, /noise_fbm\(/, "Blender's noise does not");
} finally {
  unregister('node:ShaderNodeTexNoise');
}
console.log(`IR materials: ${materials.length} graphs built from the IR${compiler ? ' and compiled to WGSL' : ''}; a stand-in Noise unit takes over`);
