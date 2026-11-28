// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// Node materials of Blender's node trees: a NodeMaterial whose blocks are the tree's nodes, linked as in the tree. A
// node's block takes its sockets from the node's declaration and its code from steps (node-code.js); unlinked inputs
// are uniforms, so editing a value needs no rebuild. What a node reads of the point it shades (its position, normal,
// attributes, the object's texture space) comes from Babylon's geometry: hidden inputs (named `__...`) linked to Babylon
// blocks named `blender:...`.
//
// What a node is (its declaration, steps and GLSL, the output a tree draws with, the blocks Blender's own nodes need)
// comes from a node library registered with setNodeLibrary: Blender's, nodes/blender/shader-blocks.js.
import {
  BonesBlock, Constants, InputBlock, InstancesBlock, Matrix, MorphTargetsBlock, NodeMaterial, NodeMaterialBlock,
  NodeMaterialBlockConnectionPointTypes as T, NodeMaterialBlockTargets as Targets, NodeMaterialSystemValues as System, Observable,
  RawTexture, RawTexture2DArray, RegisterClass, Texture, TransformBlock,
} from '@babylonjs/core';
import { attributeKind, requestedAttributes, TANGENT_KIND } from './attributes.js';
import { blenderMatrix, swapAxes, toBlenderProjection, toBlenderView } from './axes.js';
import { compileSteps, glslIdentifier, kindOfSocket, menuValue, muteLinks, setUniforms, socketOf } from './node-code.js';
import { setting, shaderHost } from './shader-host.js';
import { BABYLON_TYPES, convert, converts, glslType, glslValue, kindOf, socketType } from './sockets.js';
import { halfFloats } from './texels.js';

/** @typedef {any} Any */
/** @typedef {{ name: string, idname: string, properties?: Record<string, any>, values?: Record<string, any>, mute?: boolean }} TreeNode */
/** @typedef {{ nodes: TreeNode[], links: [string, string, string, string][] }} Tree */
/**
 * What a point value ('$name') a library resolves is given: whether the material is a world's, a geometry input's
 * variable, a declared value, another link, a function emitted once, and the block's name.
 * @typedef {{ world: boolean, geometry(name: string): string, declare(prefix: string, type: string, value: string): string,
 *   link(id: string): string, emit(key: string, code: string): void, name: string }} PointContext
 */
/**
 * A library of nodes (Blender's, nodes/blender/shader-blocks.js).
 * @typedef {object} NodeLibrary
 * @property {(idname: string) => Any} declaration a node type's sockets and properties
 * @property {(decl: Any) => Any} defaults a declaration's default properties and values
 * @property {(decl: Any, properties: Any, values: Any) => Any} availability the sockets its properties make available
 * @property {(idname: string, properties: Any, decl: Any, context: Any) => Any[] | undefined} steps a node's steps
 * @property {Record<string, string>} functions GLSL of the library's own, by name
 * @property {import('./node-code.js').Library} glsl GLSL functions the steps call
 * @property {(engine: Any, code: string) => string} engineGLSL a built fragment shader for the engine
 * @property {(state: Any, key: string) => void} emitted what a function's code needs declared beside it
 * @property {(id: string, context: PointContext) => string} point a value of the shaded point
 * @property {Record<string, [number, (mesh: Any, scene: Any) => Any]>} meshValues per drawn mesh values of its own
 * @property {(scene: Any) => void} readsSceneDepth the scene's depth is drawn for a material
 * @property {(scene: Any) => Any} sceneDepth the scene's depth texture
 * @property {Record<string, Any>} classes the block class of each node type
 * @property {(nodes: TreeNode[]) => TreeNode | null} output the output node a tree draws with
 * @property {(material: Any, name: string, source: Any) => Any} implicitCast the output a value linked to a closure input takes
 * @property {(input: TreeNode, output: TreeNode) => { zone: Any, write: Any }} zone a repeat zone's blocks
 * @property {{ Geometry: Any, Normal: Any }} curves the blocks a curves geometry draws through
 * @property {Any} volumeOutput the output block class a tree's volume is drawn with
 */
let library = /** @type {NodeLibrary} */ ({});
/** @param {NodeLibrary} nodes */
export const setNodeLibrary = (nodes) => { library = nodes; };

// A Dithered node material picks its shadow's program as it builds: built again when its Transparent Shadows changes.
const shadowSeen = new WeakMap();
/** @param {Any} material */
export function transparentShadowChanged(material) {
  const value = setting(material, 'use_transparent_shadow'), seen = shadowSeen.has(material);
  if (seen && shadowSeen.get(material) === value) return;
  shadowSeen.set(material, value);
  if (seen && material.blenderDithered) material.build();
}

// A NodeMaterial of Blender's nodes. Babylon's walks a block's inputs again for each path that reaches the block as it
// prepares a build, which is exponential in a chain of shared values (an unrolled repeat zone's): this one prepares each
// block once per pass.
export class BlenderNodeMaterial extends NodeMaterial {
  /** @type {Tree | undefined} */
  blenderTree;
  /** @type {Any} */
  blenderCopyOf;
  /** @type {boolean | undefined} */
  blenderDithered;
  /** @type {boolean | undefined} */
  blenderWorld;
  /** @type {boolean | undefined} */
  blenderVolume;
  // Material > Settings > Transparent Shadows, as the shadow maps read it (overrides/babylon/transparent-shadow.js).
  get blenderTransparentShadow() { return setting(this, 'use_transparent_shadow'); }
  // On WebGPU, Blender's functions sample the images they are given in copies of their own (overrides/webgpu/samplers.js).
  /** @param {string} name @param {Any} [scene] @param {Any} [options] */
  constructor(name, scene, options) {
    super(name, scene, options);
    this.onBuildObservable.add(() => {
      const fragment = /** @type {Any} */ (this)._fragmentCompilationState;
      fragment._builtCompilationString = library.engineGLSL(this.getScene().getEngine(), fragment._builtCompilationString);
      // Babylon wipes the defines of the render pass current at the build only: another pass's (the shader compile
      // probe's, draw/shader-compile.js) would keep defines of blocks the build no longer has, for code without them.
      for (const mesh of this.getBindedMeshes()) for (const subMesh of mesh.subMeshes ?? []) for (const { defines } of /** @type {Any[]} */ (/** @type {Any} */ (subMesh)._drawWrappers.filter(Boolean))) if (defines?.reset) { defines.markAllAsDirty(); defines.reset(); }
    });
  }
  // EEVEE's Dithered render method (the default): a surface that lets light through is hashed in the opaque pass,
  // depth-tested and depth-writing, not sorted and blended (the output block sets blenderDithered).
  get #hashed() { return !!this.blenderDithered && this.transparencyMode == null; }
  needAlphaBlending() { return !this.#hashed && super.needAlphaBlending(); }
  needAlphaTesting() { return this.#hashed || super.needAlphaTesting(); }
  // A copy (a game run's own) built from the same tree, with the same settings: Babylon's copy of the serialized blocks
  // would lack the helper blocks a build links.
  /** @param {string} name @returns {Any} */
  clone(name) {
    if (!this.blenderTree) return super.clone(name);
    const { material } = nodeMaterialFromTree(name, this.getScene(), this.blenderTree);
    for (const key of NODE_MATERIAL_SETTINGS) if (/** @type {Any} */ (this)[key] !== undefined) /** @type {Any} */ (material)[key] = /** @type {Any} */ (this)[key];
    // Its Blender settings are the original's (shader-host.js setting).
    material.blenderCopyOf = this.blenderCopyOf ?? this;
    return material;
  }
}

// Babylon's own walks, private in its types, as the class's methods.
const walked = /** @type {Any} */ (NodeMaterial.prototype), initialized = new WeakMap(), reset = new WeakMap();
/** Whether `node` is new to a pass (keyed by its compilation state) of a walk. @param {WeakMap<Any, WeakSet<Any>>} walk @param {Any} pass @param {Any} node */
const first = (walk, pass, node) => {
  if (!walk.has(pass)) walk.set(pass, new WeakSet());
  const seen = /** @type {WeakSet<Any>} */ (walk.get(pass));
  return !seen.has(node) && !!seen.add(node);
};
Object.assign(BlenderNodeMaterial.prototype, {
  /** @this {Any} @param {Any} node @param {Any} state @param {...Any} rest */
  _initializeBlock(node, state, ...rest) { if (first(initialized, state, node)) walked._initializeBlock.call(this, node, state, ...rest); },
  /** @this {Any} @param {Any} node @param {Any} id */
  _resetDualBlocks(node, id) { if (first(reset, this._fragmentCompilationState, node)) walked._resetDualBlocks.call(this, node, id); },
});

// Babylon's own settings the app gives a node material beyond its tree (main-view.js drawShading, Blender's Blend Mode
// and Backface Culling); what else the blocks read of Blender they read through shader-host.js setting.
export const NODE_MATERIAL_SETTINGS = ['alphaMode', 'backFaceCulling', 'separateCullingPass', 'transparencyMode', 'needDepthPrePass', 'forceDepthWrite', 'alpha'];

// The outputs whose socket holds the node's value ('=identifier' in its values), drawn on the node (custom_draw).
/** @type {Record<string, string[]>} */
export const OUTPUT_VALUES = { ShaderNodeValue: ['Value'], ShaderNodeRGB: ['Color'], ShaderNodeNormal: ['Normal'] };

// The geometry a node's code reads, as Babylon blocks: an attribute, a system value, or what the mesh's geometry block
// gives (a mesh's position and normal, or a curves vertex's and its curve's values), by the hidden input's name; a
// geometry attribute of Blender's ('__attribute name') is the vertex buffer the mesh gives for it.
/** @type {Record<string, [string, Any, number]>} */
const GEOMETRY = {
  __position: ['geometry', 'position', T.Vector3], __normal: ['geometry', 'normal', T.Vector3], __uv: ['attribute', 'uv', T.Vector2],
  __hair_intercept: ['geometry', 'intercept', T.Float], __hair_length: ['geometry', 'length', T.Float], __hair_radius: ['geometry', 'radius', T.Float],
  __hair_curve_N: ['geometry', 'curveN', T.Vector3], __hair_strand_id: ['geometry', 'strandId', T.Float], __is_strand: ['geometry', 'isStrand', T.Float],
  __world: ['system', System.World, T.Matrix], __view: ['system', System.View, T.Matrix], __viewProjection: ['system', System.ViewProjection, T.Matrix],
  __cameraPosition: ['system', System.CameraPosition, T.Vector3], __tangent: ['attribute', TANGENT_KIND, T.Vector4],
};
export const ATTRIBUTE = '__attribute ';
/** @param {string} name @returns {[string, Any, number]} */
const geometrySpec = (name) => GEOMETRY[name] ?? ['attribute', attributeKind(name.slice(ATTRIBUTE.length)), T.Vector4];
// The values of the shaded point ('$name') in Blender's axes, from the geometry inputs they use.
/** @type {Record<string, string[]>} */
export const POINT = {
  $P: ['__position', '__world'], $N: ['__normal', '__world'], $orco: ['__position'], $object: ['__position'], $object_normal: ['__normal'],
  $uv: ['__uv'], $camera: ['__position', '__world', '__view'], $window: ['__position', '__world', '__viewProjection'],
  $reflection: ['__position', '__normal', '__world', '__cameraPosition'], $camera_position: ['__cameraPosition'],
  $is_strand: ['__is_strand'], $hair_radius: ['__hair_radius'], $hair_curve_N: ['__hair_curve_N'], $hair_strand_id: ['__hair_strand_id'],
  $hair_intercept: ['__hair_intercept'], $hair_length: ['__hair_length'],
};
/** @param {string} id @returns {string[]} */
const pointGeometry = (id) => {
  const [kind, name] = id.split(':');
  if (kind === '$attribute') return [ATTRIBUTE + id.slice(kind.length + 1)];
  if (kind === '$tangent') return [...POINT.$P, ...POINT.$N, ...(name ? [ATTRIBUTE + name] : [...POINT.$uv, '__tangent'])];
  return POINT[id] ?? [];
};
// The geometry inputs a node's steps read.
/** @param {Any[]} steps */
const geometryOf = (steps) => [...new Set(steps.filter(Boolean).flatMap(([, args]) => args.filter((/** @type {Any} */ a) => typeof a === 'string' && a[0] === '$').flatMap(pointGeometry)))];

// A mesh drawn with a material whose nodes read attributes its draw buffers lack asks to be drawn again with them
// (main-view.js), once for what the material reads.
export const attributesWanted = new Observable();
const asked = new WeakMap();
/** @param {Any} material @param {Any} mesh */
export function askForAttributes(material, mesh) {
  const requests = requestedAttributes(material);
  if (!requests.length) return;
  const kinds = requests.map((r) => r.kind), key = kinds.join();
  if (asked.get(mesh) === key || kinds.every((kind) => mesh.isVerticesDataPresent(kind))) return;
  asked.set(mesh, key);
  attributesWanted.notifyObservers(mesh);
}

// The object a mesh draws (ObjectInfos: color, pass index, random; its object and instancer attributes, and the view
// layer's), as Bylonder's Main gives it (setObjectInfo); without one, an object's defaults.
/** @type {(mesh: Any) => { color: number[], index: number, random: number, attribute(type: string, name: string): number[] }} */
let objectInfo = () => ({ color: [1, 1, 1, 1], index: 0, random: 0, attribute: () => [0, 0, 0, 0] });
/** @param {typeof objectInfo} provide */
export const setObjectInfo = (provide) => { objectInfo = provide; };
// What each draw binds, made again only when its source matrix changed (Matrix.updateFlag), not per draw.
const derived = new WeakMap();
/** @param {Matrix} m @param {string} kind @param {(m: Matrix) => Matrix} make @returns {Matrix} */
const derive = (m, kind, make) => {
  const entries = derived.get(m) ?? derived.set(m, {}).get(m), entry = entries[kind];
  return entry?.flag === m.updateFlag ? entry.value : (entries[kind] = { flag: m.updateFlag, value: make(m) }).value;
};
/** @param {Any} mesh */
const model = (mesh) => derive(mesh.getWorldMatrix(), 'model', (m) => Matrix.FromArray(blenderMatrix(m)));
/** @param {Any} mesh */
const modelInverse = (mesh) => derive(mesh.getWorldMatrix(), 'modelInverse', (m) => Matrix.FromArray(blenderMatrix(m)).invert());
/** @param {Any} scene */
const viewmat = (scene) => derive(scene.getViewMatrix(), 'view', (m) => Matrix.FromArray(toBlenderView(m)));
/** @param {Any} scene */
const viewinv = (scene) => derive(scene.getViewMatrix(), 'viewInverse', (m) => Matrix.FromArray(toBlenderView(m)).invert());
/** @param {Any} scene */
const winmat = (scene) => derive(scene.getProjectionMatrix(), 'win', (m) => Matrix.FromArray(toBlenderProjection(m)));
// The rays a scene's world is drawn for (EEVEE's RAY_TYPE_*): its view's, else its probe's while it renders.
export const RAY_TYPE = { CAMERA: 0, DIFFUSE: 2, GLOSSY: 3 };
const rayTypes = new WeakMap();
/** @param {Any} scene @param {number} type */
export const setRayType = (scene, type) => rayTypes.set(scene, type);
// Per drawn mesh values ('$name' read as uniforms): [Babylon type, value from the mesh and scene].
/** @type {Record<string, [number, (mesh: Any, scene: Any) => Any]>} */
const MESH_VALUES = {
  $model: [T.Matrix, (mesh) => model(mesh)],
  $model_inverse: [T.Matrix, (mesh) => modelInverse(mesh)],
  $viewmat: [T.Matrix, (mesh, scene) => viewmat(scene)],
  $viewinv: [T.Matrix, (mesh, scene) => viewinv(scene)],
  $winmat: [T.Matrix, (mesh, scene) => winmat(scene)],
  $object_color: [T.Vector4, (mesh) => objectInfo(mesh).color],
  // Pass index, random and flags (OBJECT_NEGATIVE_SCALE).
  $object_info: [T.Vector3, (mesh) => [objectInfo(mesh).index, objectInfo(mesh).random, mesh.getWorldMatrix().determinant() < 0 ? 16 : 0]],
  $texspace_location: [T.Vector3, (mesh) => texspace(mesh)[0]],
  $texspace_size: [T.Vector3, (mesh) => texspace(mesh)[1]],
  $ray_type: [T.Float, (mesh) => rayTypes.get(mesh.getScene()) ?? RAY_TYPE.CAMERA],
};
/** @param {string} id @returns {[number, (mesh: Any, scene?: Any) => Any] | false | undefined} */
export const meshValue = (id) => MESH_VALUES[id] ?? library.meshValues?.[id] ?? (id.startsWith('$uniform_attribute:') && [T.Vector4, (mesh) => {
  const [, type, ...name] = id.split(':');
  return objectInfo(mesh).attribute(type, name.join(':'));
}]);

// A Bylonder helper block of a material, found by name or made (`blender:` and the name: GLSL takes a block's name
// into its variables' names, where two underscores are reserved).
/** @param {Any} material @param {string} name @param {(name: string) => Any} make @returns {Any} */
export function helper(material, name, make) {
  const full = 'blender:' + name.replace(/^__/, '');
  const found = material.attachedBlocks.find((/** @type {Any} */ b) => b.name === full);
  if (found) return found;
  const block = make(full);
  material.attachedBlocks.push(block);
  return block;
}
// An attribute's block is named as the attribute (Babylon reads it by its name), and shared.
/** @param {Any} material @param {string} value @param {number} type @returns {Any} */
export function attributeBlock(material, value, type) {
  const found = material.attachedBlocks.find((/** @type {Any} */ b) => b.isAttribute && b.name === value);
  if (found) return found;
  const block = new InputBlock(value, undefined, type);
  block.setAsAttribute(value);
  material.attachedBlocks.push(block);
  return block;
}
// Babylon's own vertex chain, as its PBR material has it: the mesh's position and normal through its morph targets, and
// the world matrix through its instances and bones. Babylon's blocks take the attributes they read themselves.
/** @param {Any} material */
function morphTargets(material) {
  const morph = helper(material, '__morphTargets', (name) => new MorphTargetsBlock(name));
  wire(attributeBlock(material, 'position', T.Vector3).output, morph.position);
  wire(attributeBlock(material, 'normal', T.Vector3).output, morph.normal);
  morph.autoConfigure(material);
  return morph;
}
/** @param {Any} material */
function finalWorld(material) {
  const world = helper(material, '__worldMatrix', (name) => Object.assign(new InputBlock(name, undefined, T.Matrix), { systemValue: System.World }));
  const instances = helper(material, '__instances', (name) => new InstancesBlock(name));
  wire(world.output, instances.world);
  instances.autoConfigure(material);
  const bones = helper(material, '__bones', (name) => new BonesBlock(name));
  wire(instances.output, bones.world);
  // Babylon's autoConfigure leaves the extra influences unwired, which a mesh skinned by more than 4 bones needs.
  for (const name of ['matricesIndicesExtra', 'matricesWeightsExtra']) wire(attributeBlock(material, name, T.Vector4).output, bones[name]);
  bones.autoConfigure(material);
  return bones;
}
// The material's geometry block, its mesh's morphed position and normal into it, and the normal it shades with.
/** @param {Any} material */
function curvesGeometry(material) {
  const geometry = helper(material, '__geometry', (name) => new library.curves.Geometry(name)), morph = morphTargets(material);
  wire(morph.positionOutput, geometry.getInputByName('meshPosition'));
  wire(morph.normalOutput, geometry.getInputByName('meshNormal'));
  return geometry;
}
/** @param {Any} material */
function shadingNormal(material) {
  const geometry = curvesGeometry(material), normal = helper(material, '__shadingNormal', (name) => new library.curves.Normal(name));
  for (const name of ['normal', 'curveN', 'binormal', 'timeWidth', 'radius']) wire(geometry.getOutputByName(name), normal.getInputByName(name));
  return normal;
}
/** @param {Any} material @param {string} name @returns {Any} */
export function geometryBlock(material, name) {
  const [kind, value, type] = geometrySpec(name);
  if (kind === 'attribute' && name.startsWith(ATTRIBUTE)) return Object.assign(attributeBlock(material, value, type), { blenderAttribute: { name: name.slice(ATTRIBUTE.length), kind: value } });
  if (name === '__tangent') return Object.assign(attributeBlock(material, value, type), { blenderAttribute: { tangent: true, kind: value } });
  if (kind === 'attribute') return attributeBlock(material, value, type);
  if (name === '__normal') return shadingNormal(material);
  if (kind === 'geometry') return { output: material.blenderGeometry?.(value) ?? curvesGeometry(material).getOutputByName(value) };
  if (name === '__world') return finalWorld(material);
  return helper(material, name, (full) => Object.assign(new InputBlock(full, undefined, type), { systemValue: value }));
}
/** Links `from` into `to` unless it already is. @param {Any} from @param {Any} to */
export const wire = (from, to) => { if (to.connectedPoint !== from) { to.connectedPoint?.disconnectFrom(to); from.connectTo(to, true); } };
/** @param {Any} material @param {string} name @param {number} w @returns {Any} */
export const transformed = (material, name, w) => helper(material, name, (full) => {
  const block = new TransformBlock(full);
  block.complementW = w;
  return block;
});
/** Position times World, the world position Babylon's blocks take. @param {Any} material */
export function worldPosition(material) {
  const block = transformed(material, '__worldPosition', 1);
  wire(geometryBlock(material, '__position').output, block.vector);
  wire(geometryBlock(material, '__world').output, block.transform);
  return block;
}

// Texture space of a mesh as Blender computes it, from its geometry before modifiers: location and size.
const texspaces = new WeakMap();
/** @param {Any} mesh @returns {[number[], number[]]} */
function texspace(mesh) {
  const base = mesh?.metadata?.wbModifierBase ?? mesh;
  if (!base) return [[0, 0, 0], [1, 1, 1]];
  if (!texspaces.has(base)) {
    const positions = base.positions ?? base.getVerticesData?.('position') ?? [];
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]); }
    const location = positions.length ? swapAxes(min.map((v, k) => (v + max[k]) / 2)) : [0, 0, 0];
    const size = positions.length ? swapAxes(min.map((v, k) => (max[k] - v) / 2)).map((s) => (s === 0 ? 1 : s > 0 && s < 1e-5 ? 1e-5 : s)) : [1, 1, 1];
    texspaces.set(base, [location, size]);
  }
  return texspaces.get(base);
}

// Color ramp tables as textures, by table.
const rampTextures = new Map();
/** @param {number[]} table @param {Any} scene @returns {Any} */
export function rampTexture(table, scene) {
  const key = table.join();
  if (!rampTextures.get(key)?.getScene?.()?.isDisposed && rampTextures.get(key)?.getScene() === scene) return rampTextures.get(key);
  const texture = new RawTexture(halfFloats(table), table.length / 4, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Texture.BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
  texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.metadata = { table };
  rampTextures.set(key, texture);
  return texture;
}

// A precomputed sky as a texture of one layer, filtered linearly, repeating around and extending at the poles.
const skyTextures = new Map();
/** @param {Any} sky @param {Any} scene */
function skyArrayTexture(sky, scene) {
  const key = `${scene.uid} ${sky.key}`;
  if (!skyTextures.has(key) || skyTextures.get(key).getScene() !== scene) {
    const texture = new RawTexture2DArray(sky.pixels, sky.width, sky.height, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Texture.BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    Object.assign(texture, { wrapU: Texture.WRAP_ADDRESSMODE, wrapV: Texture.CLAMP_ADDRESSMODE });
    skyTextures.set(key, texture);
  }
  return skyTextures.get(key);
}

// What an Image without pixels yet samples (pink, as Blender draws a missing image).
const empties = new WeakMap();
/** @param {Any} scene */
function emptyTexture(scene) {
  if (!empties.has(scene)) empties.set(scene, new RawTexture(new Uint8Array([255, 0, 255, 255]), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene));
  return empties.get(scene);
}

const BLENDER = Symbol('blender');
/** @param {Any} block */
export const isBlenderShader = (block) => !!block?.[BLENDER];

// A node on a Babylon block class: its sockets the node's declaration (inputs read in the fragment shader), its code its
// steps, its geometry hidden inputs.
/** @param {Any} Base */
export const blenderShader = (Base) => class extends Base {
  /** @param {string} name @param {string} idname @param {...Any} args */
  constructor(name, idname, ...args) {
    super(name, ...args);
    this[BLENDER] = true;
    this.idname = idname;
    this.declaration = library.declaration(idname);
    Object.assign(this, library.defaults(this.declaration), { mute: false });
    for (const s of this.declaration.inputs) {
      const type = socketType(s.type)?.babylon;
      if (type === undefined) continue;
      this.registerInput(s.identifier, type, true, Targets.Fragment);
      Object.assign(this.getInputByName(s.identifier), { displayName: s.name, acceptedConnectionPointTypes: [...BABYLON_TYPES] });
    }
    for (const id of OUTPUT_VALUES[idname] ?? []) this.values['=' + id] = structuredClone(/** @type {Any} */ (socketOf(this.declaration, '=' + id)).default);
    for (const s of this.declaration.outputs) {
      const type = socketType(s.type)?.babylon;
      if (type === undefined) continue;
      this.registerOutput(s.identifier, type, Targets.Fragment);
      adaptOutput(Object.assign(this.getOutputByName(s.identifier), { displayName: s.name }), type, s.type);
    }
  }

  getClassName() { return this.idname; }
  // Babylon names an output's variable after the output, which can be one of its defines (UV1, a second UV output's).
  /** @param {Any} state @param {Any} activeBlocks */
  build(state, activeBlocks) {
    if (this._buildId !== state.sharedData.buildId) for (const output of this._outputs) output.associatedVariableName ||= state._getFreeVariableName(`bl_out_${output.name}`);
    return super.build(state, activeBlocks);
  }
  get availability() { return library.availability(this.declaration, this.properties, this.values); }
  /** Whether a socket is the node's own, not one Bylonder links its geometry or Babylon's code through. @param {string} name */
  declared(name) { return this.declaration.inputs.some((/** @type {Any} */ s) => s.identifier === name) || this.declaration.outputs.some((/** @type {Any} */ s) => s.identifier === name); }

  // The geometry its steps read, as hidden inputs read in the fragment shader (Babylon carries an attribute there as a
  // varying), linked to the material's geometry blocks.
  /** @param {Any} state */
  initialize(state) {
    super.initialize(state);
    const material = state.sharedData.nodeMaterial;
    this._world = !!material.blenderWorld;
    for (const name of geometryOf(this._steps())) wire(geometryBlock(material, name).output, this._geometryInput(name));
  }

  /** @param {string} name */
  _geometryInput(name) {
    if (!this.getInputByName(name)) this.registerInput(name, geometrySpec(name)[2], true, Targets.Fragment);
    return this.getInputByName(name);
  }

  /** @returns {Any[]} */
  _steps() {
    return library.steps(this.idname, this.properties, this.declaration, {
      connected: (/** @type {string} */ id) => !!this.getInputByName(id)?.isConnected,
      linked: (/** @type {string} */ id) => !!this.getOutputByName(id)?.hasEndpoints,
      image: () => (this.properties.image ? shaderHost.image(this.properties.image) : null),
      lobe: () => this.lobe ?? 0,
      world: () => !!this._world,
      value: (/** @type {string} */ id) => this.values[id],
    }) ?? [];
  }

  // The GLSL of each socket's link, made when first used: a linked input converted to the socket's type, a menu as
  // its item, else the input's uniform; an output's once a step writes it; a value of the shaded point ('$name').
  /** @param {Any} state */
  _links(state) {
    if (this._built !== state.sharedData) Object.assign(this, { _built: state.sharedData, _uniforms: [], _textures: [], _meshUniforms: [] });
    const links = new Map();
    const input = (/** @type {string} */ id) => {
      const s = /** @type {Any} */ (socketOf(this.declaration, id)), type = /** @type {Any} */ (socketType(s.type)), point = this.getInputByName(id);
      if (point?.isConnected) return convert(point.associatedVariableName, kindOf(point.connectedPoint.type), type.kind);
      if (s.type === 'MENU') return menuValue(s, this.values[id]);
      // Nothing (Closure(0)), which covers what is behind.
      if (s.type === 'SHADER') return glslValue(0, 'closure');
      const name = state._getFreeVariableName(glslIdentifier(id));
      state._emitUniformFromString(name, type.babylon);
      this._uniforms.push([name, id, type.kind]);
      return name;
    };
    const geometry = (/** @type {string} */ name) => this._geometryInput(name).associatedVariableName;
    const declare = (/** @type {string} */ prefix, /** @type {string} */ type, /** @type {string} */ value) => {
      const name = state._getFreeVariableName(prefix);
      state.compilationString += `${type} ${name} = ${value};\n`;
      return name;
    };
    const meshUniform = (/** @type {string} */ id) => {
      const name = state._getFreeVariableName(glslIdentifier(id.slice(1)));
      state._emitUniformFromString(name, /** @type {Any} */ (meshValue(id))[0]);
      this._meshUniforms.push([name, id]);
      return name;
    };
    const emit = (/** @type {string} */ key, /** @type {string} */ code) => state._emitFunction(key, code, '');
    const point = (/** @type {string} */ id) => (meshValue(id) ? meshUniform(id) : library.point(id, { world: !!this._world, geometry, declare, link, emit, name: this.name }));
    /** @param {string} id @returns {string} */
    const link = (id) => (links.has(id) || id.startsWith('@') ? links.get(id) : links.set(id, id.startsWith('$') ? point(id) : input(id)).get(id));
    return { get: link, set: (/** @type {string} */ id, /** @type {string} */ v) => links.set(id, v) };
  }

  // The node's steps compiled into the fragment shader; its outputs' variables written.
  /** @param {Any} state */
  _compile(state) {
    const links = this._links(state);
    if (this.mute) muteLinks(this.declaration, this.availability.inputs, links);
    else {
      const steps = this._steps();
      // Blender's hashes take 32 bit integers, which a fragment shader's default (mediump) need not be.
      state._emitFunction('bl_precision', 'precision highp int;\n', '');
      if ([...this.declaration.inputs, ...this.declaration.outputs].some((s) => s.type === 'SHADER')) state._emitFunction('bl_closure', library.functions.bl_closure, '');
      // Compiled before it is added: the values of the shaded point are declared as the steps first use them.
      const code = compileSteps(this.declaration, steps, links, {
        emit: (key, code) => {
          library.emitted(state, key);
          state._emitFunction(key, code, '');
        },
        free: (prefix) => state._getFreeVariableName(prefix),
        sampler: ({ texture: table, image, sky, depth, tiled, ...sampling }) => {
          const scene = state.sharedData.scene;
          if (depth) {
            const name = state._getFreeVariableName('bl_depth');
            state._emit2DSampler(name, '', false, undefined, false, 'highp');
            library.readsSceneDepth(scene);
            this._textures.push([name, () => library.sceneDepth(scene)]);
            return name;
          }
          if (sky) {
            const name = state._getFreeVariableName('bl_sky');
            state._emit2DArraySampler(name);
            // Made as it is first bound: a texture array needs WebGL 2.
            this._textures.push([name, () => skyArrayTexture(sky, scene)]);
            return name;
          }
          if (tiled) {
            const name = state._getFreeVariableName(tiled === 'array' ? 'bl_tiles' : 'bl_tile_map');
            if (tiled === 'array') state._emit2DArraySampler(name);
            else state._emit2DSampler(name, '', false, undefined, false, 'highp');
            const mode = this.properties.interpolation === 'Closest' ? Texture.NEAREST_NEAREST_MIPLINEAR : Texture.TRILINEAR_SAMPLINGMODE;
            // Made as it is first bound; an export writes the image's tiles instead (node-material-export.js).
            this._textures.push([name, Object.assign(() => shaderHost.tiledImageTextures(image, scene, { sampling: mode })?.[tiled] ?? emptyTexture(scene), { tiled, image })]);
            return name;
          }
          const name = state._getFreeVariableName(table ? 'bl_table' : 'bl_image');
          state._emit2DSampler(name, '', false, undefined, false, 'highp');
          this._textures.push([name, table ? rampTexture(table, scene) : shaderHost.imageTexture(image, scene, { ...this.properties, ...sampling }, this) ?? emptyTexture(scene)]);
          return name;
        },
        functions: library.functions,
        library: library.glsl,
        pointKind: (id) => (/^\$(attribute|tangent|uniform_attribute):/.test(id) ? 'vec4' : id === '$uv' ? 'vec3' : undefined),
      });
      state.compilationString += code;
    }
    return links;
  }

  /** @param {Any} state @param {Any} links */
  _writeOutputs(state, links) {
    for (const output of this.outputs) {
      if (!output.hasEndpoints || !this.declared(output.name)) continue;
      const kind = /** @type {string} */ (kindOfSocket(this.declaration, '@' + output.name)), value = links.get('@' + output.name) ?? glslValue(0, kind);
      // A closure is a struct of the library's (its bl_closure), which links only to closures.
      if (kind === 'closure') state.compilationString += `${glslType(kind)} ${output.associatedVariableName} = ${value};\n`;
      else state.compilationString += `${state._declareOutput(output)} = ${convert(value, kind, kindOf(output.type))};\n`;
    }
  }

  /** @param {Any} state */
  _buildBlock(state) {
    super._buildBlock(state);
    if (state.shaderLanguage !== 0) throw Error(`${this.name}: Blender nodes build GLSL only`);
    if (state.target !== Targets.Fragment) return this;
    recordBuild(state, this, () => this._writeOutputs(state, this._compile(state)));
    if (!state.sharedData.bindableBlocks.includes(this)) state.sharedData.forcedBindableBlocks.push(this);
    // Babylon's material is ready when its blocks are: this one when its images are loaded (a world's probe bakes them).
    if (this._textures?.length && !state.sharedData.blockingBlocks.includes(this)) state.sharedData.blockingBlocks.push(this);
    return this;
  }

  isReady() {
    return (this._textures ?? []).every((/** @type {Any} */ [, texture]) => typeof texture === 'function' || texture.isReady());
  }

  /** @param {Any} effect @param {Any} nodeMaterial @param {Any} [mesh] */
  bind(effect, nodeMaterial, mesh) {
    super.bind?.(effect, nodeMaterial, mesh);
    setUniforms(effect, this._uniforms ?? [], this.values);
    for (const [name, texture] of this._textures ?? []) effect.setTexture(name, typeof texture === 'function' ? texture() : texture);
    if (!mesh) return;
    for (const [name, id] of this._meshUniforms ?? []) {
      const [type, value] = /** @type {Any} */ (meshValue(id)), v = value(mesh, nodeMaterial.getScene());
      if (type === T.Matrix) effect.setMatrix(name, v);
      else if (type === T.Vector3) effect.setFloat3(name, ...v);
      else if (type === T.Float) effect.setFloat(name, v);
      else effect.setFloat4(name, ...v);
    }
  }

  serialize() {
    return { ...super.serialize(), blender: { properties: this.properties, values: this.values, mute: this.mute } };
  }

  /** @param {Any} serialized @param {Any} scene @param {string} rootUrl */
  _deserialize(serialized, scene, rootUrl) {
    super._deserialize(serialized, scene, rootUrl);
    const { properties, values, mute } = serialized.blender ?? {};
    Object.assign(this.properties, structuredClone(properties ?? {}));
    Object.assign(this.values, values);
    this.mute = !!mute;
  }
};

// What a node's build wrote into the fragment shader, kept for an export that writes the material's nodes as one of
// Babylon's CustomBlocks (io_scene_babylon/node-material-export.js): its code, in build order, the functions it
// emitted, and the variable it read each of its inputs from.
let builds = 0;
/** @param {Any} state @param {Any} block @param {() => void} build */
function recordBuild(state, block, build) {
  const emit = state._emitFunction, functions = /** @type {[string, string][]} */ ([]), start = state.compilationString.length;
  state._emitFunction = (/** @type {string} */ key, /** @type {string} */ code, /** @type {string} */ comments) => { functions.push([key, code]); return emit.call(state, key, code, comments); };
  try { build(); } finally { delete state._emitFunction; }
  block.built = { shared: state.sharedData, order: builds++, code: state.compilationString.slice(start), functions,
    inputs: block.inputs.filter((/** @type {Any} */ input) => input.isConnected).map((/** @type {Any} */ input) => [input, input.associatedVariableName]) };
}

export class BlenderShaderBlock extends blenderShader(NodeMaterialBlock) {
  /** @param {string} name @param {string} idname */
  constructor(name, idname) {
    super(name, idname, Targets.Neutral);
  }
}

// A node's output takes the type of the Babylon inputs it links to, when the node's value converts to it, as Blender's
// code generation converts at the link: one Color output can feed a Color3 albedo and other nodes' Float inputs.
// Between nodes, the sockets' own types decide (a closure links only to a closure).
/** @param {Any} point @param {number} own @param {string} socket */
function adaptOutput(point, own, socket) {
  // An input that takes its type from its link (AutoDetect) takes this output's own.
  const babylonTargets = () => point.endpoints.filter((/** @type {Any} */ e) => !isBlenderShader(e.ownerBlock) && e._type !== own && e._type !== T.AutoDetect);
  Object.defineProperty(point, 'type', { get: () => babylonTargets()[0]?.type ?? own, set: () => {}, configurable: true });
  const check = point.checkCompatibilityState.bind(point);
  point.checkCompatibilityState = (/** @type {Any} */ other) => {
    if (isBlenderShader(other.ownerBlock)) {
      const target = other.ownerBlock.declaration.inputs.find((/** @type {Any} */ s) => s.identifier === other.name);
      return target && !converts(/** @type {Any} */ (socketType(socket)).kind, /** @type {string} */ (socketType(target.type)?.kind)) ? 1 : check(other);
    }
    if (other.type === own) return check(other);
    const target = babylonTargets()[0]?.type;
    if (!converts(/** @type {string} */ (kindOf(own)), /** @type {string} */ (kindOf(other.type))) || (target !== undefined && target !== other.type)) return 1;
    const accepted = other.acceptedConnectionPointTypes;
    other.acceptedConnectionPointTypes = [...accepted, point.type];
    try { return check(other); } finally { other.acceptedConnectionPointTypes = accepted; }
  };
}

/**
 * A node tree (plain: { nodes: [{ idname, name, properties, values }], links: [[from node, output, to node, input]] },
 * as a read .blend's Main holds it) as a node material of the blocks for its nodes, linked as in the tree. Returns the
 * material and the node types it has no block for, which it leaves out. The surface is drawn with the tree's output;
 * given `volumeOutput`, a block class in its place, the tree's Volume is drawn with it instead (draw/volumes.js), from
 * the same tree (`material.blenderTree`).
 * @param {string} name @param {Any} scene @param {Tree} tree @param {Any} [volumeOutput]
 */
export function nodeMaterialFromTree(name, scene, tree, volumeOutput = null) {
  const material = new BlenderNodeMaterial(name, scene);
  return { material, missing: fillNodeMaterial(material, tree, volumeOutput) };
}

/**
 * A graph of the IR (docs/ir.md Graphs) as the tree nodeMaterialFromTree builds: an input (or a vector's component) set
 * by a property takes the property's value.
 * @param {{ nodes: Any[], links: Any[] }} graph @param {Record<string, Any>} [properties] @returns {Tree}
 */
export function treeFromGraph({ nodes, links }, properties = {}) {
  /** @param {Any} value @returns {Any} */
  const valueOf = (value) => (Array.isArray(value) ? value.map(valueOf) : value?.property === undefined ? value : properties[value.property]?.default ?? null);
  return { links, nodes: nodes.map(({ name, type, settings, inputs }) => ({
    name, idname: type.replace(/^node:/, ''), properties: settings, values: Object.fromEntries(Object.entries(inputs).map(([id, value]) => [id, valueOf(value)])),
  })) };
}

// A material as a package writes it (io_scene_babylon/node-material-export.js): its tree, which it is built from as the
// editor builds it, and the settings the editor gives it; else Babylon's serialization of a node material.
/** @param {Any} source @param {Any} scene @param {string} rootUrl */
BlenderNodeMaterial.Parse = function Parse(source, scene, rootUrl) {
  if (!source.blenderTree) return NodeMaterial.Parse(source, scene, rootUrl);
  const { material } = nodeMaterialFromTree(source.name, scene, source.blenderTree, source.blenderVolumeOutput ? library.volumeOutput : null);
  return Object.assign(material, { id: source.id }, source.settings);
};
RegisterClass('BABYLON.BlenderNodeMaterial', BlenderNodeMaterial);

// What of a tree its material's code is made of: its nodes, links and properties, and the values code holds (a menu's
// item, a name, a repeat zone's, the Radius a profile takes, and those that decide a surface's kind). Other values are
// uniforms (BlenderShaderBlock.bind).
/** @type {Record<string, Record<string, (v: Any) => Any>>} */
const KIND_VALUES = {
  ShaderNodeBsdfPrincipled: { Alpha: (v) => v < 1, 'Transmission Weight': (v) => v > 0, 'Subsurface Weight': (v) => v > 0, 'Subsurface Radius': (v) => v },
  ShaderNodeSubsurfaceScattering: { Radius: (v) => v },
};
/** @param {TreeNode} node @param {string} id @param {Any} value */
const codedValue = (node, id, value) => {
  const kind = KIND_VALUES[node.idname]?.[id];
  if (kind) return kind(value);
  const coded = typeof value === 'string' || node.idname.startsWith('GeometryNodeRepeat')
    || library.declaration(node.idname)?.inputs.find((/** @type {Any} */ s) => s.identifier === id)?.type === 'MENU';
  return coded ? value : undefined;
};
/** @param {Tree} tree */
const codeOf = ({ nodes, links }) => JSON.stringify([links, nodes.map((node) => [node.name, node.idname, node.properties ?? null, node.mute ?? false,
  Object.entries(node.values ?? {}).map(([id, value]) => [id, codedValue(node, id, value)])])]);

/**
 * The material Main's tree draws, after the tree changed: a value change sets its uniform (no new shader, so a dragged
 * slider stays smooth), a change of what its code is made of (codeOf) builds it again from the tree.
 * @param {Any} material @param {Tree} tree @param {Any} [volumeOutput]
 */
export function refreshNodeMaterial(material, tree, volumeOutput = null) {
  if (codeOf(tree) !== codeOf(material.blenderTree)) return fillNodeMaterial(material, tree, volumeOutput);
  for (const node of tree.nodes) {
    const block = material.getBlockByName(node.name);
    if (block?.values) for (const [id, value] of Object.entries(node.values ?? {})) if (value !== null && id in block.values) block.values[id] = value;
  }
  material.blenderTree = tree;
  return [];
}

/** @param {Any} material @param {Tree} tree @param {Any} volumeOutput */
function fillNodeMaterial(material, tree, volumeOutput) {
  const blocks = new Map(), missing = new Set(), output = library.output(tree.nodes);
  material.clear();
  material.blenderTree = tree;
  material.blenderWorld = output?.idname === 'ShaderNodeOutputWorld';
  for (const node of tree.nodes) {
    if (node.idname === 'GeometryNodeRepeatInput') {
      const paired = tree.nodes.find((n) => n.name === node.properties?.paired_output);
      if (!paired) { missing.add(node.idname); continue; }
      const { zone, write } = library.zone(node, paired);
      blocks.set(node.name, zone).set(paired.name, write);
      material.attachedBlocks.push(zone, write);
      continue;
    }
    if (node.idname === 'GeometryNodeRepeatOutput') continue;
    const Block = node === output && volumeOutput ? volumeOutput : library.classes[node.idname];
    if (!Block) { if (!['NodeFrame', 'NodeReroute'].includes(node.idname)) missing.add(node.idname); continue; }
    const block = new Block(node.name);
    Object.assign(block.properties, structuredClone(node.properties ?? {}));
    for (const [id, value] of Object.entries(node.values ?? {})) if (value !== null && id in block.values) block.values[id] = value;
    blocks.set(node.name, block);
    if (node === output) block.attach(material);
    else material.attachedBlocks.push(block);
  }
  // The output's Volume is drawn by its own material, its Surface (and displacement) by this one.
  const drawn = (/** @type {string} */ to, /** @type {string} */ input) => to !== output?.name || (input === 'Volume') === !!volumeOutput;
  const links = rerouted(tree);
  material.blenderVolume = links.some(([, , to, input]) => to === output?.name && input === 'Volume');
  if (output && blocks.get(output.name)) blocks.get(output.name).blenderVolume = material.blenderVolume;
  for (const [from, out, to, input] of links.filter(([, , to, input]) => drawn(to, input))) {
    // A repeat zone's results are read after its loop, from the zone.
    const fromBlock = blocks.get(from), source = fromBlock?.zone ? fromBlock.zone.result(out) : fromBlock?.getOutputByName(out);
    const target = blocks.get(to)?.getInputByName(input);
    if (!source || !target) continue;
    const fromShader = isShaderSocket(blocks.get(from), out, 'outputs'), toShader = isShaderSocket(blocks.get(to), input, 'inputs');
    if (fromShader === toShader) source.connectTo(target);
    else if (toShader) library.implicitCast(material, `${from} ${out} Emission`, source).connectTo(target);
  }
  buildMaterial(material);
  return [...missing];
}

/**
 * A tree's links with its reroutes passed through (a reroute links what links into it).
 * @param {{ nodes: { name: string, idname: string }[], links: [string, string, string, string][] }} tree
 * @returns {[string, string, string, string][]}
 */
export function rerouted({ nodes, links }) {
  const reroutes = new Set(nodes.filter((n) => n.idname === 'NodeReroute').map((n) => n.name));
  /** @param {string} node @param {string} output @param {Set<string>} [seen] @returns {[string, string]} */
  const source = (node, output, seen = new Set()) => {
    if (!reroutes.has(node) || seen.has(node)) return [node, output];
    const into = links.find(([, , to]) => to === node);
    return into ? source(into[0], into[1], seen.add(node)) : [node, output];
  };
  return links.filter(([, , to]) => !reroutes.has(to)).map(([from, output, to, input]) => [...source(from, output), to, input]);
}
/** @param {Any} block @param {string} id @param {'inputs' | 'outputs'} side */
const isShaderSocket = (block, id, side) => block.declaration?.[side].find((/** @type {Any} */ s) => s.identifier === id)?.type === 'SHADER';

// Babylon drops a build asked for while one waits for its blocks' code, so the latest asks again once that one ends
// (after its observers: while they run, the build is still in progress).
const QUEUED = Symbol('queued');
/** @param {Any} material */
export function buildMaterial(material) {
  if (!material._buildIsInProgress) return material.build();
  if (material[QUEUED]) return;
  material[QUEUED] = true;
  const again = () => queueMicrotask(() => { if (material[QUEUED]) { material[QUEUED] = false; buildMaterial(material); } });
  material.onBuildObservable.addOnce(again);
  material.onBuildErrorObservable.addOnce(again);
}
