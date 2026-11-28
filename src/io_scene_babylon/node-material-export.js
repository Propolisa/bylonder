// A node material of Blender's shader nodes (nodes/blender/shader-nodes.js) as a package writes it. A JavaScript
// package's page builds a material drawn by a Material Output from its IR graph with the app's own blocks
// (polyfill/node-materials.js): the export writes the graph's key, the material's settings and the tables and images
// its nodes read. Otherwise (a .babylon file, a world, a volume) it is Babylon's own blocks, so the scene loads in plain
// Babylon.js: the Blender nodes become one CustomBlock whose code is what their build wrote (the
// closure they gather, given as the PBR block's inputs), Bylonder's surface, display and output blocks Babylon's PBR,
// image processing and fragment output blocks, and Babylon's blocks stay as they are. With EEVEE Parity (an export
// option), the view's direction is EEVEE's and a material's reflection lobes light as Babylon's clearcoat; without
// it, the lobes merge into the base, as Bylonder draws with EEVEE Parity off.
import {
  AddBlock, ClampBlock, ClearCoatBlock, ColorMergerBlock, ColorSplitterBlock, CustomBlock, DivideBlock, LerpBlock, MaxBlock, MultiplyBlock, FragmentOutputBlock, ImageProcessingBlock, ImageSourceBlock, InputBlock, NodeMaterial, ReflectionBlock, RefractionBlock, ScaleBlock, SubtractBlock,
  NodeMaterialBlockConnectionPointTypes as T, NodeMaterialSystemValues as System, Vector3, Vector4,
} from '@babylonjs/core';
import {
  BlenderClosureNormalBlock, BlenderDisplayBlock, BlenderReflectionBlock, BlenderRefractionBlock, BlenderDisplacedBlock, BlenderFarPlaneBlock, BlenderWorldProbeClampBlock, BlenderSurfaceBlock, BlenderUnlitSurfaceBlock, BlenderViewEyeBlock, isBlenderShader, meshValue,
  NODE_MATERIAL_SETTINGS, probeClamp as worldClamp, setShaderHost, shaderHost, ShaderNodeOutputMaterial, ShaderNodeOutputVolume, ShaderNodeOutputWorld, STAND_INS,
} from '../nodes/blender/shader-nodes.js';
import { recordingTables } from '../nodes/blender/shader-host-record.js';
import { reachedLibrary } from '../nodes/blender/glsl.js';
import { declarations as nodeDeclarations, functions as nodeFunctions } from '../nodes/blender/gpu-library.js';
import nodeTypes from '../nodes/blender/node-types.json' with { type: 'json' };
import { BlenderVolumeOutputBlock } from '../draw/volume-blocks.js';
import { CurvesGeometryBlock, CurvesNormalBlock } from '../draw/curves.js';
import { glslValue, LUMINANCE } from '../nodes/blender/sockets.js';
import { imageFile } from '../imbuf/image-textures.js';
import { imageTiles } from '../imbuf/tiled-image-textures.js';
import { MAX_TILE, packTiles, TileBlock } from './runtime/tiled-images.js';
import { fileBytes } from '../blenkernel/packed-file.js';
import { files } from '../port/wasm.js';
import { imageDataUrl, pngDataUrl, webImage } from '../imbuf/data-url.js';
import { MESH_VALUE, REVERSED_FACES, REVERSED_GLOBAL } from './runtime/materials.js';
import { AreaLitPBRBlock } from '../overrides/babylon/pbr-block-area-lights.js';

const GLSL = { [T.Float]: 'float', [T.Vector2]: 'vec2', [T.Vector3]: 'vec3', [T.Vector4]: 'vec4', [T.Color3]: 'vec3', [T.Color4]: 'vec4', [T.Matrix]: 'mat4' };
const typeName = (type) => T[type];

const COAT_F0 = 0.9;
const COAT_IOR = (1 + Math.sqrt(COAT_F0)) / (1 - Math.sqrt(COAT_F0));
// What the closure gives Babylon's blocks: [name, type, GLSL from the closure `c` (lobes merged as the export draws
// them) and its lobes merged into one `l`].
const CLOSURE_OUTPUTS = [
  ['baseColor', T.Color3, 'bl_closure_base_color(c)'], ['metallic', T.Float, 'bl_closure_metallic(c)'],
  ['roughness', T.Float, 'bl_closure_parameter(c, c.roughness, 0.5)'], ['ior', T.Float, 'bl_closure_parameter(c, c.ior, 1.5)'],
  ['transmission', T.Float, 'bl_closure_transmission(c)'], ['tint', T.Color3, 'bl_closure_transmission_tint(c)'], ['weight', T.Float, 'bl_closure_weight(c)'],
  ['normal', T.Vector4, 'vec4(bl_closure_normal(c).xzy, 0.0)'], ['emission', T.Color4, 'bl_closure_radiance(c, vec3(0.0))'],
  // Babylon's clearcoat is a dielectric of one IOR (COAT_F0): as much of it as reflects the lobe's color's luminance
  // at normal incidence.
  ['lobeIntensity', T.Float, `l.weight * min(dot(bl_lobe_color(l), vec3(${LUMINANCE.join(', ')})) / ${COAT_F0}, 1.0)`], ['lobeRoughness', T.Float, 'bl_lobe_roughness(l)'],
];
// What a volume's closure gives its output (volume-blocks.js BlenderVolumeOutputBlock), as CLOSURE_OUTPUTS.
const VOLUME_OUTPUTS = [['scattering', T.Vector3, 'c.volume_scattering'], ['absorption', T.Vector3, 'c.volume_absorption'], ['emission', T.Vector3, 'c.emission'],
  ['anisotropy', T.Float, 'c.volume_anisotropy']];
// Bylonder's inputs given from the closure (BlenderSurfaceBlock _values), by the export block's input.
const CLOSURE_INPUTS = { baseColor: 'baseColor', metallic: 'metallic', roughness: 'roughness', indexOfRefraction: 'ior', tintColor: 'tint', intensity: 'transmission',
  volumeIndexOfRefraction: 'ior' };
const PBR_SETTINGS = ['lightFalloff', 'useAlphaTest', 'alphaTestCutoff', 'useAlphaBlending', 'useRadianceOverAlpha', 'useSpecularOverAlpha', 'enableSpecularAntiAliasing',
  'realTimeFiltering', 'realTimeFilteringQuality', 'useEnergyConservation', 'useRadianceOcclusion', 'useHorizonOcclusion', 'unlit', 'forceNormalForward',
  'directIntensity', 'environmentIntensity', 'specularIntensity', 'generateOnlyFragmentCode'];
const MATERIAL_SETTINGS = ['alphaMode', 'backFaceCulling', 'separateCullingPass', 'transparencyMode', 'needDepthPrePass', 'forceDepthWrite', 'alpha'];

// Blender's matrices of the drawn object and view from Babylon's (shader-nodes.js MESH_VALUES): Blender's axes swap y
// and z (S), and its view looks down -z (F). Both are their own inverses, so an inverse inverts Babylon's matrix alone
// (runtime/materials.js says why).
const S = 'mat4(1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0)';
const F = 'mat4(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0)';
// Per-mesh values the page gives each mesh it draws (runtime/materials.js), as InputBlocks of this name prefix.
const PAGE_MESH_VALUES = ['$texspace_location', '$texspace_size'];
const MATRICES = {
  $model: `${S} * bl_world * ${S}`, $model_inverse: `${S} * inverse(bl_world) * ${S}`, $viewmat: `${F} * bl_view * ${S}`,
  $viewinv: `${S} * inverse(bl_view) * ${F}`, $winmat: `bl_projection * ${F}`,
};

// A node's unlinked input as the export's tunable value: a Babylon InputBlock named by the input's RNA path from its
// material (`node_tree.nodes["Noise Texture"].inputs[2].default_value`), which the package's controls set.
const uniformType = (kind) => ({ float: T.Float, vec3: T.Vector3 })[kind] ?? T.Vector4;
// An Image Texture's image as the export's swappable texture: its ImageSourceBlock named by the node's image's RNA path.
const IMAGE_NODES = new Set(['ShaderNodeTexImage', 'ShaderNodeTexEnvironment']);
const nodePath = (node) => `node_tree.nodes["${node.name.replace(/["\\]/g, (c) => '\\' + c)}"]`;
const imagePath = (node) => `${nodePath(node)}.image`;
const socketPath = (node, id) => `${nodePath(node)}.inputs[${node.declaration.inputs.findIndex((s) => s.identifier === id)}].default_value`;
function valueBlock({ kind, value, path }) {
  const type = uniformType(kind), block = new InputBlock(path, undefined, type);
  block.value = type === T.Float ? Number(value) : type === T.Vector3 ? Vector3.FromArray(value) : Vector4.FromArray(value);
  return block;
}

const literal = (value) => (Array.isArray(value) ? `vec${value.length}(${value.map((v) => glslValue(v, 'float')).join(', ')})` : glslValue(value, 'float'));

// The material as Babylon's NodeMaterial serialization of Babylon's blocks, or null for one not of Blender's nodes.
// With `graph`, the IR graph key of its node tree: the nodes' block names what each of its parameters carries
// (runtime/materials.js fillMaterials) and ships no code, which the page makes from the IR, by the kernels' graph
// `kernel` (a volume's, `<graph>/volume`). `mesh`: the mesh whose values (its texture space) the nodes read, by default
// the first the material draws.
export async function exportNodeMaterial(material, { parity = false, graph = null, kernel = graph, mesh = null, page = true } = {}) {
  if (!blenderOutput(material)) return null;
  await built(material);
  if (graph && page && builtOnPage(material)) return builtMaterial(material, graph);
  const scene = material.getScene();
  const out = new NodeMaterial(material.name, scene);
  try {
    const textures = new Map();
    const exported = exportGraph(material, out, { parity, textures, graph, kernel, mesh });
    for (const node of [...material._vertexOutputNodes, ...material._fragmentOutputNodes]) out.addOutputNode(exported.block(node));
    for (const key of MATERIAL_SETTINGS) if (key in material) out[key] = material[key];
    // An opaque surface, whose overlap depth sorts, in one pass.
    out.separateCullingPass &&= material.needAlphaBlending();
    const json = out.serialize();
    for (const entry of json.blocks) {
      const texture = textures.get(entry.id);
      if (texture) entry.texture = await textureJson(texture);
    }
    return Object.assign(json, { name: material.name, id: material.id, uniqueId: material.uniqueId });
  } finally {
    out.dispose();
  }
}

// A surface, world or volume the page builds from its graph with the app's blocks.
const builtOnPage = (material) => [ShaderNodeOutputMaterial, ShaderNodeOutputWorld, ShaderNodeOutputVolume].includes(blenderOutput(material).constructor);

// The material as the page builds it (shader-blocks.js BlenderNodeMaterial.Parse): its graph, its settings, and what
// its nodes read of Blender (recordedHost).
function builtMaterial(material, graph) {
  const settings = Object.fromEntries(NODE_MATERIAL_SETTINGS.filter((key) => material[key] !== undefined).map((key) => [key, material[key]]));
  // Its blend mode also as Babylon's own field, which Material.Parse sets after the class's Parse.
  return { customType: 'BABYLON.BlenderNodeMaterial', name: material.name, id: material.id, uniqueId: material.uniqueId, alphaMode: material.alphaMode, blenderGraph: graph, ...(isVolume(blenderOutput(material)) && { blenderVolumeOutput: true }), settings,
    blenderHost: recordedHost(material), blenderControls: nodeControls(material) };
}

// What the package's controls set on the material (controls-export.js): each unlinked input its nodes read as a uniform,
// and each Image Texture's image, by RNA path from the material.
function nodeControls(material) {
  // A displacement's vertex copies share their nodes' values, which the nodes' controls set.
  const nodes = material.attachedBlocks.filter((block) => isBlenderShader(block) && block.declaration && !block.vertexStage);
  const inputs = nodes.flatMap((node) => (node._uniforms ?? []).map(([, id]) => ({ path: socketPath(node, id), node: node.name, input: id, value: node.values[id] })));
  const images = nodes.filter((node) => IMAGE_NODES.has(node.idname) && node.properties.image).map((node) => ({ path: imagePath(node), node: node.name, image: node.properties.image }));
  return [...new Map([...inputs, ...images].map((control) => [control.path, control])).values()]
    .map((control) => (control.value?.length ? { ...control, value: Array.from(control.value) } : control));
}

// The tables Blender's module made for the material's nodes, and its images as the page loads them: each one's file
// (imageFile, which the package writes beside scene.js) and what the nodes read of it.
function recordedHost(material) {
  const blocks = material.attachedBlocks.filter(isBlenderShader), tables = {}, host = { ...shaderHost };
  setShaderHost(recordingTables(host, tables));
  try { for (const block of blocks) block._steps(); } finally { setShaderHost(host); }
  const names = [...new Set(blocks.map((block) => block.properties.image).filter(Boolean))];
  const images = names.map((name) => [name, host.image(name)]).filter(([, image]) => image).map(([name, image]) => {
    const record = { image: name, alpha_mode: image.alpha_mode, colorspace_settings: { is_data: image.colorspace_settings.is_data }, is_float: image.is_float, source: image.source };
    if (image.source === 'TILED') return { ...record, tiles: udimTiles(image) };
    const texture = host.imageTexture(image, material.getScene());
    return { ...record, srgb: !!texture?.getInternalTexture()?._useSRGBBuffer, base64String: texture && imageFile(texture) };
  });
  return { tables, images };
}

/**
 * What the page's node materials (polyfill/node-materials.js) read of Blender's data, as files beside them: the library
 * symbols the app's shaders reached and the declarations of the node types the IR's `graphs` use. GPL: Blender's GLSL.
 */
export function materialLibrary(graphs) {
  const used = new Set(['ShaderNodeOutputMaterial', 'ShaderNodeEmission', ...graphs.flatMap((graph) => graph.nodes.map((node) => node.type.replace(/^node:/, '')))]);
  const shader = Object.fromEntries(Object.entries(nodeTypes.shader).filter(([idname]) => used.has(idname)));
  const module = (exports) => ['// SPDX-License-Identifier: GPL-3.0-or-later',
    "// Blender's node declarations and shader library, the part this package's materials use (LICENSE.md).",
    ...Object.entries(exports).map(([name, value]) => `export ${name === 'default' ? 'default' : `const ${name} =`} ${JSON.stringify(value)};`), ''].join('\n');
  return {
    'gpu-library.js': module({ glsl: {}, draw: {}, functions: nodeFunctions, declarations: nodeDeclarations, symbols: reachedLibrary() }),
    'node-types.js': module({ default: { ...nodeTypes, shader, compositor: {} } }),
  };
}

// The material built, its Blender nodes' code written (a material no view has drawn yet builds for the export; a build
// waits for its nodes' code).
async function built(material) {
  const current = () => material.attachedBlocks.some((b) => isBlenderShader(b) && b.built?.shared === material._sharedData);
  // A build may queue another as it ends (shader-nodes.js buildMaterial): waited for until one is current.
  for (let builds = 0; builds < 8 && (material._buildIsInProgress || !current()); builds++) {
    if (!material._buildIsInProgress) material.build();
    if (material._buildIsInProgress) await new Promise((resolve) => { material.onBuildObservable.addOnce(resolve); material.onBuildErrorObservable.addOnce(resolve); });
    await new Promise((resolve) => setTimeout(resolve));
  }
}

// The Material Output the material draws from (the one EEVEE uses, shader-nodes.js eeveeOutput).
const blenderOutput = (material) => material._fragmentOutputNodes?.find((block) => block instanceof ShaderNodeOutputMaterial) ?? null;

const isVolume = (output) => output instanceof ShaderNodeOutputVolume;
const drawnMesh = (material) => material.getScene().meshes.find((m) => m.material === material) ?? null;

function exportGraph(material, out, { parity, textures, graph, kernel, mesh }) {
  const blocks = new Map(), scene = material.getScene();
  const system = new Map();
  const systemValue = (value) => system.get(value) ?? system.set(value, Object.assign(new InputBlock(`blender:${System[value]}`, undefined, T.Matrix), { systemValue: value })).get(value);
  const zero = (type) => Object.assign(new InputBlock('blender:zero', undefined, type), { value: type === T.Float ? 0 : type === T.Vector4 ? Vector4.Zero() : Vector3.Zero(), isConstant: true });
  const wire = (from, to) => from.connectTo(to);
  const volume = isVolume(blenderOutput(material));
  const closureOutput = blenderOutput(material).getInputByName(volume ? 'Volume' : 'Surface').connectedPoint ?? null;
  const lobes = parity && material.attachedBlocks.some((b) => b instanceof BlenderSurfaceBlock && b.lobe && b.closure.connectedPoint === closureOutput);
  const nodes = blenderNodes(material, { closure: closureOutput, merge: !parity, scene, textures, systemValue, graph, kernel, mesh: mesh ?? drawnMesh(material),
    values: volume ? VOLUME_OUTPUTS : CLOSURE_OUTPUTS });
  let surface = null;
  const drawsCurves = scene.meshes.some((m) => m.material === material && m.metadata?.curves);

  // The export's output for one of the material's outputs.
  function source(point) {
    const owner = point.ownerBlock;
    if (isBlenderShader(owner) && !(owner instanceof ShaderNodeOutputMaterial)) return nodes.output(point);
    // A material drawing curves keeps its curves blocks, which the package ships (curves-export.js); others draw meshes alone.
    if (owner instanceof CurvesGeometryBlock && !drawsCurves) {
      const mesh = { position: 'meshPosition', normal: 'meshNormal' }[point.name];
      return mesh ? source(owner.getInputByName(mesh).connectedPoint) : zero(point.type).output;
    }
    if (owner instanceof CurvesNormalBlock && !drawsCurves) return source(owner.getInputByName('normal').connectedPoint);
    if (owner instanceof BlenderViewEyeBlock) return parity ? viewEye(owner) : source(owner.eye.connectedPoint);
    if (owner instanceof BlenderWorldProbeClampBlock) return probeClamp(owner);
    if (owner instanceof BlenderFarPlaneBlock) return farPlane(owner);
    // Babylon's own blocks draw the mesh undisplaced: the nodes' code lowers to the fragment stage only.
    if (owner instanceof BlenderDisplacedBlock) return source(owner.world.connectedPoint);
    if (owner instanceof BlenderClosureNormalBlock) return nodes.closure('normal');
    if (owner instanceof BlenderUnlitSurfaceBlock) return nodes.closure('emission');
    if (owner instanceof BlenderSurfaceBlock) return radiance();
    if (owner instanceof BlenderDisplayBlock) return block(owner).getOutputByName(point.name === 'displayRgb' ? 'rgb' : point.name === 'displayRgba' ? 'output' : point.name);
    return block(owner).getOutputByName(point.name);
  }

  // A Babylon block of the export for one of the material's, its inputs linked.
  function block(original) {
    if (blocks.has(original)) return blocks.get(original);
    if (isVolume(original)) return volumeOutput(original);
    const copy = original instanceof ShaderNodeOutputMaterial ? new FragmentOutputBlock(original.name)
      : original instanceof BlenderDisplayBlock ? Object.assign(new ImageProcessingBlock(original.name), { convertInputToLinearSpace: false })
        : original instanceof BlenderSurfaceBlock ? pbr(original)
          // Babylon's own reflection: a Babylon file has no light probes' bake.
          : original instanceof BlenderReflectionBlock ? new ReflectionBlock(original.name)
            : original instanceof BlenderRefractionBlock ? new RefractionBlock(original.name) : original.clone(scene);
    blocks.set(original, copy);
    for (const input of original.inputs) {
      const target = copy.getInputByName(input.name);
      if (!target) continue;
      if (input._blenderValue) wire(nodes.closure(CLOSURE_INPUTS[input.name]), target);
      else if (input.connectedPoint) wire(source(input.connectedPoint), target);
    }
    return copy;
  }

  // A volume's output: the closure's volume written at the froxel's point.
  function volumeOutput(original) {
    const copy = new BlenderVolumeOutputBlock(original.name);
    blocks.set(original, copy);
    wire(source(original.getInputByName('blLocal').connectedPoint), copy.getInputByName('local'));
    for (const [name] of VOLUME_OUTPUTS) wire(nodes.closure(name), copy.getInputByName(name));
    return copy;
  }

  // The base surface as Babylon's PBR block, and its lobes as Babylon's clearcoat.
  function pbr(original) {
    const copy = new AreaLitPBRBlock(original.name);
    for (const key of PBR_SETTINGS) if (key in original) copy[key] = original[key];
    if (lobes) {
      const coat = new ClearCoatBlock('blender:clearcoat');
      coat.remapF0OnInterfaceChange = false;
      wire(nodes.closure('lobeIntensity'), coat.intensity);
      wire(nodes.closure('lobeRoughness'), coat.roughness);
      wire(Object.assign(new InputBlock('blender:coatIor', undefined, T.Float), { value: COAT_IOR, isConstant: true }).output, coat.indexOfRefraction);
      wire(coat.clearcoat, copy.clearcoat);
    }
    return copy;
  }

  // The surface's radiance (shader-nodes.js bl_closure_radiance) in Babylon's math blocks: its lighting as the closure
  // weighs its base, the clearcoat's as it is, and the emission over the coverage.
  function radiance() {
    if (surface) return surface;
    const base = material.attachedBlocks.find((b) => b instanceof BlenderSurfaceBlock && !b.lobe && b.closure.connectedPoint === closureOutput);
    const lit = block(base), emission = math(ColorSplitterBlock, { rgba: nodes.closure('emission') });
    if (!lobes) {
      const rgb = math(AddBlock, { left: math(ScaleBlock, { input: lit.lighting, factor: nodes.closure('weight') }).output, right: emission.getOutputByName('rgb') }).output;
      return (surface = math(ColorMergerBlock, { 'rgb ': rgb, a: emission.getOutputByName('a') }).getOutputByName('rgba'));
    }
    const coat = math(AddBlock, { left: lit.clearcoatDir, right: lit.clearcoatInd }).output;
    const under = math(ScaleBlock, { input: math(SubtractBlock, { left: lit.lighting, right: coat }).output, factor: nodes.closure('weight') }).output;
    const rgb = math(AddBlock, { left: math(AddBlock, { left: under, right: coat }).output, right: emission.getOutputByName('rgb') }).output;
    return (surface = math(ColorMergerBlock, { 'rgb ': rgb, a: emission.getOutputByName('a') }).getOutputByName('rgba'));
  }
  function math(Block, inputs) {
    const made = new Block(`blender:${Block.name}`);
    for (const [name, from] of Object.entries(inputs)) wire(from, made.getInputByName(name));
    return made;
  }

  // blender-port: draw_view_lib.glsl drw_world_incident_vector (draw-view.js viewEye): an orthographic view's point
  // one unit back along its axis, from Babylon's view and projection matrices.
  function viewEye(original) {
    const forward = scene.useRightHandedSystem ? '-' : '';
    const eye = customBlock('blender:viewEye', 'bl_view_eye', [['position', 'Vector4'], ['eye', 'Vector3'], ['view', 'Matrix'], ['projection', 'Matrix']], [['output', 'Vector3']], [
      'void bl_view_eye(vec4 position, vec3 eye, mat4 view, mat4 projection, out vec3 result) {',
      `  vec3 forward = ${forward}vec3(view[0][2], view[1][2], view[2][2]);`,
      '  result = projection[3][3] > 0.5 ? position.xyz - forward : eye;', '}']);
    wire(source(original.position.connectedPoint), eye.position);
    wire(source(original.eye.connectedPoint), eye.eye);
    wire(systemValue(System.View).output, eye.view);
    wire(systemValue(System.Projection).output, eye.projection);
    return eye.output;
  }

  // A world's light as its probe takes it, in Babylon's math blocks: as Blender's manual describes the Sun Threshold and
  // the indirect clamp (the most the world contributes to its light probe), its color scaled down until its brightest
  // component is at most each (shader-blocks.js probeClamp; 0 is none), while `world:probe` is 1 (runtime/world.js
  // sets it as it bakes); the view sees it unclamped.
  function probeClamp(original) {
    const radiance = source(original.radiance.connectedPoint), [sun = 0, indirect = 0] = worldClamp(material);
    const constant = (name, value) => Object.assign(new InputBlock(`blender:${name}`, undefined, T.Float), { value: value > 0 ? value : 1e20, isConstant: true }).output;
    const split = math(ColorSplitterBlock, { rgba: radiance }), floor = constant('epsilon', 1e-8);
    const brightest = math(MaxBlock, { left: math(MaxBlock, { left: split.r, right: split.g }).output, right: split.b }).output;
    const factor = (limit, value) => math(ClampBlock, { value: math(DivideBlock, { left: limit, right: math(MaxBlock, { left: value, right: floor }).output }).output }).output;
    const sunFactor = factor(constant('sunThreshold', sun), brightest);
    const indirectFactor = factor(constant('indirectClamp', indirect), math(MultiplyBlock, { left: brightest, right: sunFactor }).output);
    const scaled = math(ScaleBlock, { input: split.rgbOut, factor: math(MultiplyBlock, { left: sunFactor, right: indirectFactor }).output }).output;
    const clamped = math(ColorMergerBlock, { 'rgb ': scaled, a: split.a }).getOutputByName('rgba');
    const probe = Object.assign(new InputBlock('world:probe', undefined, T.Float), { value: 0 }).output;
    return math(LerpBlock, { left: radiance, right: clamped, gradient: probe }).output;
  }

  // A world's box drawn on the far plane, behind everything else.
  function farPlane(original) {
    const far = customBlock('blender:farPlane', 'bl_far_plane', [['vector', 'Vector4']], [['output', 'Vector4']],
      ['void bl_far_plane(vec4 v, out vec4 result) {', '  result = vec4(v.xy, v.w * 0.99999, v.w);', '}'], 'Vertex');
    wire(source(original.vector.connectedPoint), far.vector);
    return far.output;
  }

  nodes.connect(source);
  return { block };
}

function customBlock(name, functionName, inputs, outputs, code, target = 'Fragment') {
  const block = new CustomBlock(name);
  block.options = { name, target, functionName, code,
    inParameters: inputs.map(([input, type]) => ({ name: input, type })), outParameters: outputs.map(([output, type]) => ({ name: output, type })) };
  return block;
}

// The material's Blender nodes as one CustomBlock: their functions, then one function of the values they read from
// other blocks (the variables their code read) and the images they sample, running their code and giving the closure's
// values and the outputs other blocks read.
function blenderNodes(material, { closure, merge, scene, textures, systemValue, graph, kernel, mesh, values }) {
  const built = builtNodes(material);
  const functions = new Map([['bl_closure', STAND_INS.bl_closure]]);
  const params = new Map(), samplers = [], locals = [], uniforms = [], outputs = new Map(), sources = new Map();
  let matrices = false;
  for (const node of built) {
    for (const [key, code] of node.built.functions) if (!functions.has(key)) functions.set(key, code);
    for (const [input, name] of node.built.inputs) {
      if (isBlenderShader(input.connectedPoint.ownerBlock) || params.has(name)) continue;
      params.set(name, input.connectedPoint);
      sources.set(name, input.name.startsWith('__') ? `geometry:${input.name}` : null);
    }
    for (const [name, id, kind] of node._uniforms ?? []) uniforms.push({ name, kind, value: node.values[id], path: socketPath(node, id), source: `value:${node.name}:${id}` });
    for (const [k, [name, texture]] of (node._textures ?? []).entries()) {
      samplers.push([name, texture, IMAGE_NODES.has(node.idname) && !texture.metadata?.table ? imagePath(node) : null, `texture:${node.name}:${k}`]);
    }
    for (const [name, id] of node._meshUniforms ?? []) {
      if (MATRICES[id]) { matrices = true; locals.push(`mat4 ${name} = ${MATRICES[id]};`); continue; }
      const [type, value] = meshValue(id), given = Array.from(mesh ? value(mesh, scene) : type === T.Vector3 ? [0, 0, 0] : [0, 0, 0, 0]);
      // The texture space, as a uniform the page sets for each mesh it draws (runtime/materials.js meshValues).
      if (PAGE_MESH_VALUES.includes(id)) uniforms.push({ name, kind: 'vec3', value: given, path: `${MESH_VALUE}${id}`, source: `mesh:${id}` });
      else locals.push(`${GLSL[type]} ${name} = ${literal(given)};`);
    }
  }
  // The outputs other blocks read: the closure's values, and data outputs linked to Babylon's blocks.
  for (const node of built) {
    for (const point of node.outputs) {
      if (node.declaration.outputs.find((s) => s.identifier === point.name)?.type === 'SHADER') continue;
      if (point.endpoints.some((e) => !isBlenderShader(e.ownerBlock))) outputs.set(point, `bl_out${outputs.size}`);
    }
  }
  // Whether a face is drawn reversed (shader-nodes.js REVERSED_FACES): a material drawing its back faces in a pass of
  // their own reverses which winding faces front there; the page sets it per pass (runtime/materials.js meshValues).
  const reversed = [...functions.values()].some((f) => f.includes('bl_reversed_faces'));
  if (reversed) {
    uniforms.push({ name: 'bl_reversed', kind: 'float', value: 0, path: `${MESH_VALUE}${REVERSED_FACES}`, source: `mesh:${REVERSED_FACES}` });
    locals.unshift('bl_reversed_faces = bl_reversed;');
  }
  const c = closure ? closure.associatedVariableName : 'bl_closure_empty()';
  const inputs = [...params].map(([name, point], i) => [`in${i}`, typeName(point.type), name])
    .concat(uniforms.map(({ name, kind }, i) => [`value${i}`, typeName(uniformType(kind)), name]));
  if (matrices) inputs.push(['world', 'Matrix', 'bl_world'], ['view', 'Matrix', 'bl_view'], ['projection', 'Matrix', 'bl_projection']);
  // A UDIM image's samplers are globals its TileBlock declares (runtime/tiled-images.js): their parameter only orders it.
  const sampled = samplers.map(([name, texture], i) => (texture.tiled ? [`image${i}`, 'Float', `${name}_ready`] : [`image${i}`, 'sampler2D', name]));
  const outParameters = [...values.map(([name, type]) => [name, typeName(type)]), ...[...outputs].map(([point, name]) => [name, typeName(point.type)])];
  const signature = [...inputs, ...sampled].map(([, type, name]) => `${type === 'sampler2D' ? 'sampler2D' : GLSL[T[type]]} ${name}`)
    .concat(outParameters.map(([name, type]) => `out ${GLSL[T[type]]} ${name}`)).join(', ');
  const surface = values === CLOSURE_OUTPUTS;
  const code = [...(reversed ? [REVERSED_GLOBAL] : []), ...functions.values(), `void bl_nodes(${signature}) {`, ...locals, ...built.map((node) => node.built.code),
    `BlClosure c = ${merge && surface ? `bl_closure_merge_lobes(${c})` : c};`, ...(surface ? [`BlLobe l = bl_lobe_add((${c}).lobe1, (${c}).lobe2);`] : []),
    ...values.map(([name, , value]) => `${name} = ${value};`), ...[...outputs].map(([point, name]) => `${name} = ${point.associatedVariableName};`), '}'];
  const block = customBlock('blender:nodes', 'bl_nodes', [...inputs, ...sampled], outParameters, code.join('\n').split('\n'));
  // In the IR's form, what each parameter carries; none when one is not a graph's (a Babylon block's other than the
  // geometry, a data output read by Babylon's blocks).
  const carried = [...[...params.keys()].map((name) => sources.get(name)), ...uniforms.map((u) => u.source),
    ...(matrices ? ['system:world', 'system:view', 'system:projection'] : []), ...samplers.map(([, , , source]) => source)];
  if (graph && !outputs.size && carried.every(Boolean)) Object.assign(block.options, { code: [], blender: { graph, ...(kernel !== graph && { kernel }), inputs: carried } });
  return {
    closure: (name) => block.getOutputByName(name),
    output: (point) => block.getOutputByName(outputs.get(point)),
    connect(source) {
      [...params.values()].forEach((point, i) => source(point).connectTo(block.getInputByName(`in${i}`)));
      uniforms.forEach((uniform, i) => valueBlock(uniform).output.connectTo(block.getInputByName(`value${i}`)));
      if (matrices) for (const [name, value] of [['world', System.World], ['view', System.View], ['projection', System.Projection]]) systemValue(value).output.connectTo(block.getInputByName(name));
      samplers.forEach(([name, texture, path], i) => {
        if (texture.tiled) {
          const tiles = Object.assign(new TileBlock(`udim:${texture.image.name}:${texture.tiled}`), { samplerName: name, part: texture.tiled, image: texture.image.name,
            tiles: udimTiles(texture.image) });
          tiles.ready.connectTo(block.getInputByName(`image${i}`));
          return;
        }
        const image = new ImageSourceBlock(path ?? `blender:image${i}`);
        textures.set(image.uniqueId, texture);
        image.source.connectTo(block.getInputByName(`image${i}`));
      });
    },
  };
}

// The material's Blender nodes as its build wrote them, in build order.
const builtNodes = (material) => material.attachedBlocks.filter((b) => isBlenderShader(b) && b.built?.shared === material._sharedData).sort((a, b) => a.built.order - b.built.order);

// FNV-1a of a string, as hex: a node function's name from its code.
const hash = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
};
// A GLSL body with whole identifiers renamed.
const renamed = (code, names) => (names.size ? code.replace(/(?<![.\w])[A-Za-z_]\w*/g, (name) => names.get(name) ?? name) : code);
const DECLARED = /\b(?:float|int|bool|vec[234]|mat[34]|BlClosure|BlLobe)\s+([A-Za-z_]\w*)\s*=/g;
const isShaderOutput = (point) => point.ownerBlock.declaration?.outputs.find((s) => s.identifier === point.name)?.type === 'SHADER';
const glslOf = (point) => (isShaderOutput(point) ? 'BlClosure' : GLSL[point.type]);

// A node's code as a function of the IR's kernels, named by its hash with what its parameters take (one code reads a
// mesh attribute in one material and an object's in another); its parameters and locals named alike, so nodes of the
// same code and parameters share it across materials.
function nodeFunction(functions, params, variables, code, outputs, into) {
  const names = new Map(variables.map((v, i) => [v, `bl_p${i}`]));
  for (const [, local] of code.matchAll(DECLARED)) if (!names.has(local)) names.set(local, `bl_l${names.size}`);
  const signature = [...params.map((p, i) => `${p.type} bl_p${i}`), ...outputs.map(([, type], k) => `out ${type} bl_o${k}`)].join(', ');
  const body = `${renamed(code, names)}${outputs.map(([variable], k) => `bl_o${k} = ${names.get(variable) ?? variable};\n`).join('')}`;
  const text = `void NAME(${signature}) {\n${body}}\n`, name = `bl_node_${hash(text + functions.join() + JSON.stringify(params))}`;
  into.pieces[name] = { functions, code: text.replace('NAME', name), params: [...params, ...outputs.map(([, type, output]) => ({ output, type }))] };
  return name;
}

// The output node's piece: the closure as the values Babylon's blocks take, its lobes merged unless EEVEE Parity lights
// them on their own; a volume's as its output takes them (VOLUME_OUTPUTS).
function outputFunction(parity, into, volume = false) {
  const values = (volume ? VOLUME_OUTPUTS : CLOSURE_OUTPUTS).map(([name, type, value]) => [name, GLSL[type], value]);
  const code = [...(volume ? ['BlClosure c = s;'] : [`BlClosure c = ${parity ? 's' : 'bl_closure_merge_lobes(s)'};`, 'BlLobe l = bl_lobe_add(s.lobe1, s.lobe2);']),
    ...values.map(([name, , value]) => `${name} = ${value};`)];
  const text = `void NAME(BlClosure s, ${values.map(([name, type]) => `out ${type} ${name}`).join(', ')}) {\n${code.join('\n')}\n}\n`, name = `bl_output_${hash(text)}`;
  into.pieces[name] = { functions: ['bl_closure'], code: text.replace('NAME', name),
    params: [{ input: volume ? 'Volume' : 'Surface', type: 'BlClosure', fallback: 'bl_closure_empty()' }, ...values.map(([output, type]) => ({ output, type }))] };
  return name;
}

/**
 * The material's Blender nodes as the IR's per-node kernels (runtime/materials.js Kernels) for its graph `key`, added
 * to `into`: each node's code from its build as one function of its inputs by socket, its geometry, per-mesh values and
 * textures, giving its outputs by socket, and the output node's giving the closure's values. Made from Blender's GLSL,
 * so GPL: the package ships them as their own file. Null for a material this form does not carry yet (a node linked to
 * a Babylon block other than its geometry, or sampling the scene's depth or the sky).
 */
export async function exportNodeKernels(material, key, { parity = false, into = { functions: {}, pieces: {}, graphs: {} }, mesh = drawnMesh(material) } = {}) {
  const output = blenderOutput(material);
  if (!output) return null;
  await built(material);
  const scene = material.getScene();
  const nodes = {}, functions = new Map([['bl_closure', STAND_INS.bl_closure]]);
  for (const node of builtNodes(material)) {
    const params = [], variables = [], instance = {};
    const param = (variable, p) => { if (!variables.includes(variable)) { variables.push(variable); params.push(p); } };
    for (const [input, variable] of node.built.inputs) {
      const from = input.connectedPoint;
      if (isBlenderShader(from.ownerBlock)) param(variable, { input: input.name, type: glslOf(from) });
      else if (input.name.startsWith('__')) param(variable, { geometry: input.name, type: GLSL[from.type] });
      else return null;
    }
    for (const [variable, id, kind] of node._uniforms ?? []) param(variable, { input: id, type: GLSL[uniformType(kind)] });
    for (const [variable, id] of node._meshUniforms ?? []) {
      const [type, value] = meshValue(id);
      param(variable, { mesh: id, type: MATRICES[id] ? 'mat4' : GLSL[type] });
      if (!MATRICES[id]) (instance.mesh ??= {})[id] = mesh ? [value(mesh, scene)].flat().map(Number) : [];
    }
    for (const [k, [variable, texture]] of (node._textures ?? []).entries()) {
      if (texture.tiled) {
        param(variable, { texture: k, type: texture.tiled === 'array' ? 'sampler2DArray' : 'sampler2D' });
        (instance.textures ??= [])[k] = { udim: texture.image.name, part: texture.tiled };
        continue;
      }
      const table = texture.metadata?.table;
      if (typeof texture === 'function' || (!table && !IMAGE_NODES.has(node.idname))) return null;
      param(variable, { texture: k, type: 'sampler2D' });
      (instance.textures ??= [])[k] = table ? { table: Array.from(table) } : { image: node.properties.image };
    }
    const outputs = node.outputs.filter((point) => point.hasEndpoints && node.declared(point.name)).map((point) => [point.associatedVariableName, glslOf(point), point.name]);
    for (const [k, code] of node.built.functions) functions.set(k, code);
    const keys = [...new Set(node.built.functions.map(([k]) => k))];
    nodes[node.name] = { piece: nodeFunction(keys, params, variables, node.built.code, outputs, into), ...instance };
  }
  nodes[output.name] = { piece: outputFunction(parity, into, isVolume(output)) };
  for (const [k, f] of functions) into.functions[k] ??= f;
  // Whether a face is drawn reversed, as the page sets it (fuse assigns it from the material's mesh value).
  if (Object.values(into.functions).some((f) => f.includes('bl_reversed_faces'))) {
    into.functions = { bl_reversed_faces: REVERSED_GLOBAL, ...into.functions };
    for (const piece of Object.values(into.pieces)) if (!piece.functions.includes('bl_reversed_faces')) piece.functions.unshift('bl_reversed_faces');
  }
  into.graphs[key] = { output: output.name, nodes };
  return into;
}

// A UDIM image's tiles as the page packs them (runtime/tiled-images.js): each tile's number, whether its bytes are
// sRGB, and its file as the export writes any image's (image-textures.js imageFile): the tile's own file when Blender
// holds it unchanged in a format browsers read and within the tile size, else its pixels (imageDataUrl).
function udimTiles(image) {
  return imageTiles(image).map((tile) => {
    const own = !image.is_dirty && tile.width <= MAX_TILE && tile.height <= MAX_TILE && webImage(tileFile(image, tile.number));
    if (own) return { number: tile.number, srgb: tile.srgb, base64String: own };
    const { layers, width, height } = /** @type {any} */ (packTiles([tile]));
    const pixels = tile.float ? Uint8Array.from(layers, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)) : layers;
    return { number: tile.number, srgb: tile.srgb, base64String: imageDataUrl(pixels, width, height, { srgb: tile.srgb && !tile.float }) };
  });
}

// A tile's file: packed with the image (its ImagePackedFile by tile number), else at the image's path with the tile's
// number for <UDIM>.
function tileFile(image, number) {
  const packed = [...image.packed_files].find((p) => p.tile_number === number);
  if (packed) return fileBytes(packed);
  return files.get(image.filepath_from_user().replace('<UDIM>', String(number))) ?? null;
}

/**
 * A package's per-node kernels as their file (runtime-files.js NODE_KERNELS, GPL beside its notice), for its materials
 * and worlds of Blender's nodes, each `[material, IR graph key]`; null when none has any.
 */
export async function materialKernels(entries, { parity = false } = {}) {
  const into = { functions: {}, pieces: {}, graphs: {} };
  for (const [material, key, { kernel = key, mesh } = {}] of entries) await exportNodeKernels(material, kernel, { parity, into, mesh });
  return Object.keys(into.graphs).length ? kernelsFile(into) : null;
}

/** Shader kernels as their file: GPL while it holds Blender's GLSL, else the graphs' data alone, every node a unit's. */
export const kernelsFile = (kernels) => (Object.keys(kernels.pieces).length ? `// SPDX-License-Identifier: GPL-3.0-or-later
// Blender's shader nodes as one GLSL function per node, made by Bylonder's export from Blender's GLSL (LICENSE.md).
` : `// SPDX-License-Identifier: MIT OR Apache-2.0
// The shader graphs' data, each node drawn by a unit the page registers (units.json).
`) + `export default ${JSON.stringify(kernels)};
`;

// A texture as Babylon's serialization of one: an image's file (imageFile), a color ramp's table as an 8 bit PNG.
async function textureJson(texture) {
  const table = texture.metadata?.table;
  const data = table ? pngDataUrl(Uint8Array.from(table, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)), table.length / 4, 1) : imageFile(texture);
  const forced = texture._forceSerialize;
  texture._forceSerialize = !data;
  let json;
  try { json = texture.serialize() ?? {}; } finally { texture._forceSerialize = forced; }
  const base64String = data ?? (await json.base64String);
  return { ...json, name: texture.name || 'blender', url: '', base64String, wrapU: texture.wrapU, wrapV: texture.wrapV, samplingMode: texture.samplingMode, invertY: !!data,
    noMipmap: !!table, _useSRGBBuffer: !!texture.getInternalTexture()?._useSRGBBuffer };
}

