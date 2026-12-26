// Bylonder's scene and Blender's Main (docs/model.md). Main owns what Blender has a type for, its undo and its file;
// Babylon draws it (main-view.js, the view). Until Bylonder's editors write Main through its RNA, what they write on
// Babylon's objects crosses into Main here.
// - One mapping: the RNA bindings marked `sync` (makesrna/rna-bylonder.js), at the DNA field Blender's RNA names
//   (makesrna/dna-struct.js). What is not a value (names, parents, object data, materials, collections, modifiers,
//   bases) is written here under the same RNA names (an object's in RELATIONS).
// - Babylon to Main: hooks on Babylon's setters and observables mark an object changed (main-sync-hooks.js), the
//   selection and the slices mark the bases and the scene; flush() writes what was marked, where it differs from what
//   was last written, at the end of the task and before any of Blender's code runs. Nothing marked, nothing written.
// - Main to Babylon: after Blender's code ran (run(), view()) or an undo step loaded (undoLoad), the view writes what
//   Main holds. Writing it does not echo into Main.
// - Geometry: Main's Meshes own it. A mesh object's Mesh data goes into Main once, and again only when Bylonder's code
//   sets new Mesh data (its recipe, metadata.wbCreation); the view draws what Blender's code changed. A mesh Babylon
//   built itself (a MeshBuilder's) keeps its geometry: Main holds a stand-in, filled from it when Blender's code needs
//   it, until Blender's code changes it.
// - Undo is Blender's (undo-api.cc): undoPush pushes a step of Main, undoLoad loads one and draws it.
// - check() compares the overlap of both models; with `debug` on it runs after every flush and run.
import { createBlenderIDs } from './blender-ids.js';
import { keptImages } from './bpath.js';
import { layerKey } from './scene/collections.js';
import { dnaGet, dnaSet, dnaProperty, dnaIsText } from '../makesrna/dna-struct.js';
import { syncBindings } from '../makesrna/rna-bylonder.js';
import { blendData, contextStruct, idStruct, pointerOf, pointerStruct, structFind } from '../python/bpy_rna.js';
import { INFO } from '../makesrna/rna.js';
import { mainDefinition, writeModifier, createMainModifiers } from '../modifiers/main-modifiers.js';
import { objectMesh } from '../editors/object/object-mesh.js';
import { mesh_serialize } from './mesh/mesh.js';
import { nodeId, deleted } from '../editors/object/identity.js';
import { watchObject } from './main-sync-hooks.js';
import { CurveObject, CURVE_TARGETS } from './curve/curve.js';
import { viewTransforms, viewTransformOf, looks } from './scene/render-babylon.js';
import { createDisplayLut } from '../render/display-lut.js';
import { BlenderAnimation } from './animation/anim-blender.js';
import { Camera, MultiMaterial, VertexData } from '@babylonjs/core';
import { fitsOrthoScale, setOrthoView } from '../io_scene_babylon/runtime/ortho-scale.js';
import { setOutputFrame } from '../runtime/object-transform.js';
import { armatureData, setArmatureData } from './armature/armature.js';
import { armatureChanged } from '../draw/overlay-armature.js';
import { createMainView, babylonMatrix, blenderMatrix, mainPBR, ID_GR, ID_MA, ID_WO, CURVE_TYPES, PROPERTIES, plain, same } from './main-view.js';
import { ID_RECALC_TRANSFORM, ID_RECALC_SHADING, ID_RECALC_SYNC_TO_EVAL, PROJECT_BLEND } from '../bmesh/bmesh-wasm.js';
import { differencesPBR } from './material/principled-gltf.js';
import { drawnSlots } from './material/library.js';

const TRANSFORM = new Set(['location', 'rotation_mode', 'rotation_euler', 'rotation_quaternion', 'scale']);

const V3D_AROUND = { BOUNDING_BOX_CENTER: 0, CURSOR: 1, INDIVIDUAL_ORIGINS: 2, MEDIAN_POINT: 3, ACTIVE_ELEMENT: 4 };
const FLAGS = { hideSelect: 'hide_select', hideViewport: 'hide_viewport', hideRender: 'hide_render' };
const LAYER_FLAGS = { exclude: 'exclude', hideViewport: 'hide_viewport' };
// Whether `main` holds every value `babylon` has (nested records, Main's floats being 32-bit).
const holdsAll = (main, babylon) => (babylon && typeof babylon === 'object' && !Array.isArray(babylon)
  ? !!main && typeof main === 'object' && Object.keys(babylon).every((key) => holdsAll(main[key], babylon[key]))
  : Array.isArray(babylon) ? Array.isArray(main) && main.length === babylon.length && babylon.every((v, i) => holdsAll(main[i], v)) : same(plain(babylon), plain(main)));
// A name as Blender keeps it, unique among its IDs: "Cube" may be "Cube.001".
const sameName = (babylon, main) => main === babylon || main.replace(/\.\d{3}$/, '') === babylon.slice(0, 63);
// A value DNA can hold: an enum's identifier must be one of its items.
const holds = (field, value) => field.type !== 'ENUM' || typeof value !== 'string' || dnaIsText(field) || field.items?.some(([, id]) => id === value);
// Mesh data Bylonder's code made (a recipe of Mesh data or a Blender primitive), which Main owns once it holds it.
const meshData = (node) => !!(node.metadata?.wbCreation?.mesh || node.metadata?.wbCreation?.operator);

// The output each shader node RNA's node trees link from (rna-bylonder.js nodeTree), with its socket.
const SHADER_OUTPUTS = { ShaderNodeBsdfPrincipled: 'BSDF', ShaderNodeBackground: 'Background', ShaderNodeVolumeScatter: 'Volume', ShaderNodeEmission: 'Emission' };
const WIDTHS = { ShaderNodeBsdfPrincipled: 240 };

// Where ED_node_shader_default puts the output of a new material or world, and how far left of it what it draws.
const OUTPUT_AT = [200, 100], NODE_STEP = 400;
// A shader node tree as Blender builds it (BlenderMain.setNodeTree), from the RNA of one (its output node and the nodes
// linked into it), laid out right to left.
export function shaderTree(tree) {
  const nodes = [], links = [], byName = new Map();
  // A node once, however many links leave it; the outputs it links from (a closure's, or the link's socket).
  const add = (node, depth) => {
    if (byName.has(node.name)) return byName.get(node.name);
    const idname = node[INFO].struct, output = SHADER_OUTPUTS[idname];
    const entry = { idname, name: node.name, location: [OUTPUT_AT[0] - NODE_STEP * depth, OUTPUT_AT[1]], width: WIDTHS[idname] ?? 140, inputs: [],
      outputs: output ? [{ identifier: output, socket: 'NodeSocketShader' }] : [] };
    nodes.push(entry);
    byName.set(node.name, entry);
    for (const input of node.inputs) {
      const link = input.is_linked ? input.links[0] : null;
      // An input Bylonder does not bind has no value: Blender's default is the node type's.
      const bound = !link && input[INFO].bound.has('default_value');
      entry.inputs.push({ identifier: input.identifier, name: input.name, socket: input[INFO].struct, value: bound ? plain(input.default_value) ?? null : null });
      if (!link) continue;
      const from = add(link.from_node, depth + 1), socket = link.from_socket?.identifier ?? SHADER_OUTPUTS[from.idname];
      if (!from.outputs.some((o) => o.identifier === socket)) from.outputs.push({ identifier: socket, socket: link.from_socket[INFO].struct });
      links.push([from.name, socket, node.name, input.identifier]);
    }
    return entry;
  };
  add(tree.get_output_node(), 0);
  return { nodes, links };
}

// A camera's Shift moves its view plane off center: clip x and y less the plane's center times w. It shifts the matrix
// Babylon has just computed, the one its projection observer is told of, never asking for it again from there.
const shifted = new WeakSet();
function shiftLens(camera) {
  const [x, y] = camera.metadata?.wbLensShift ?? [0, 0];
  if (!x && !y) return;
  const projection = camera._projectionMatrix, m = projection.m;
  for (let row = 0; row < 4; row++) {
    m[row * 4] -= x * m[row * 4 + 3];
    m[row * 4 + 1] -= y * m[row * 4 + 3];
  }
  projection.markAsUpdated();
}
// A Blender camera's Type and Orthographic Scale on its Babylon camera (a panoramic one draws as a perspective one).
function setProjection(camera, data) {
  const ortho = dnaGet('Camera', data, 'type') === 'ORTHO';
  camera.mode = ortho ? Camera.ORTHOGRAPHIC_CAMERA : Camera.PERSPECTIVE_CAMERA;
  if (ortho) fitsOrthoScale(camera).metadata = { ...camera.metadata, orthoScale: dnaGet('Camera', data, 'ortho_scale') };
}
// A camera's field of view along the side it fits and its Shift (clip space).
function setLens(camera, { fov, vertical }, shift) {
  Object.assign(camera, { fov, fovMode: vertical ? Camera.FOVMODE_VERTICAL_FIXED : Camera.FOVMODE_HORIZONTAL_FIXED });
  camera.metadata = { ...camera.metadata, wbLensShift: shift };
  if (!shifted.has(camera)) {
    shifted.add(camera);
    camera.onProjectionMatrixChangedObservable.add(shiftLens);
  }
  camera.getProjectionMatrix(true);
}

//   rna: createRNA(host), whose host has the world and selection; ids: the world's IDs in the module (blender-ids.js),
//   shared with its animation.
export function createMainSync({ rna, ids = createBlenderIDs() }) {
  const { world, selection } = rna.host;
  const blender = ids.blender;
  const key = (node) => 'object:' + nodeId(node);
  // Each synced owner's record: its RNA struct, its Main address and what was last synced, by RNA name.
  const objects = new Map(), materials = new Map(), worlds = new Map(), collections = new Map();
  const blenderCameraOf = (camera) => camera.metadata?.wbHome === 'BLENDER' && objects.get(camera)?.ob;
  // The scene's records follow Main's scene, which a read file or an undo step replaces.
  const scene = { struct: 'Scene', get ptr() { return blender.scene; }, shadow: new Map() };
  const SCENE_STRUCTS = { RenderSettings: 'render', SceneEEVEE: 'eevee', UnitSettings: 'unit_settings', ColorManagedViewSettings: 'view_settings', ColorManagedDisplaySettings: 'display_settings', View3DCursor: 'cursor' };
  // A struct of the scene's (not an ID): its holder, the scene, is tagged when it is written.
  const sceneStruct = (name) => { const { offset } = dnaProperty('Scene', SCENE_STRUCTS[name]); return { struct: name, get ptr() { return blender.scene + offset; }, get holder() { return blender.scene; }, shadow: new Map() }; };
  const render = sceneStruct('RenderSettings'), units = sceneStruct('UnitSettings'), cursor = sceneStruct('View3DCursor');
  const view = sceneStruct('ColorManagedViewSettings'), display = sceneStruct('ColorManagedDisplaySettings'), eevee = sceneStruct('SceneEEVEE');
  const raytrace = { struct: 'RaytraceEEVEE', get ptr() { return eevee.ptr + dnaProperty('SceneEEVEE', 'ray_tracing_options').offset; }, get holder() { return blender.scene; }, shadow: new Map() };
  const tools = { struct: 'ToolSettings', get ptr() { return dnaGet('Scene', blender.scene, 'tool_settings'); }, get holder() { return blender.scene; }, shadow: new Map() };
  // The scene's records, over the world: the scene, its render, EEVEE, unit and tool settings and 3D cursor, those whose
  // slices it has.
  const sceneRecords = () => [...(world.animation ? [scene, tools] : []), ...(world.renderSettings ? [render, eevee, raytrace, view] : []), ...(world.sceneSettings ? [units, cursor] : []), display];
  // The scene's view transform and look as Blender names them (Bylonder's are Babylon's tone maps).
  const viewNames = () => {
    const settings = rna.pointer('Scene', world).view_settings;
    return { view_transform: viewTransforms[settings.view_transform]?.ocioView ?? settings.view_transform ?? 'Standard', look: looks[settings.look]?.[0] ?? settings.look ?? 'None' };
  };
  // Main's view transform and look are the scene's (AgX, Filmic...); Bylonder's slice holds the Babylon tone map nearest to
  // them. The slice takes them when a file is read, and Main takes the slice's only when it changes (the user chose one).
  let viewShown = null;
  const viewChanged = () => {
    const names = viewNames(), same = viewShown.view_transform === names.view_transform && viewShown.look === names.look;
    viewShown = names;
    return !same;
  };
  function pullViewNames() {
    const main = idStruct(blender.scene).view_settings, settings = rna.pointer('Scene', world).view_settings;
    settings.view_transform = Object.keys(viewTransforms).find((key) => viewTransforms[key] === viewTransformOf(main.view_transform));
    settings.look = Object.keys(looks).find((key) => main.look === looks[key][0] || main.look.endsWith(` - ${looks[key][0]}`)) ?? 'NONE';
    viewShown = viewNames();
  }
  let scheduled = false, sceneChanged = true, basesChanged = true, listed = -1;
  // The objects hooks saw change since the last flush.
  const dirty = new Set();
  const animationData = new BlenderAnimation(blender);

  const objectType = (node) => rna.pointer('Object', node).type;
  const dataStruct = (node) => rna.pointer('Object', node).data?.[INFO].struct ?? null;
  const live = () => rna.objects();
  const entryOf = (node) => objects.get(node);
  const nodeOf = (ob) => [...objects.values()].find((entry) => entry.ob === ob)?.node ?? null;

  // An object's relations: its RNA pointer and collection properties, as IDs in Main. Each is written, read back and
  // checked by the same routines (pushRelations, pullRelations, check): `babylon` is the value Main should hold,
  // `main` what it holds, `set` writes it with Blender's function for that RNA setter, `apply` (when Blender's code
  // may change it) gives Main's to Babylon, unless `ahead`: Babylon's changed since they last agreed (`agreed`), where no
  // hook marks it (project code giving a mesh another material), and goes to Main. A new kind is one more entry.
  const RELATIONS = {
    parent: {
      babylon: (node) => objects.get(node.parent)?.ob ?? 0,
      main: (ob) => blender.parent(ob),
      set: (ob, parent) => blender.setParent(ob, parent),
      // Its transform stays the one relative to its parent, as Main's (its parent inverse folded in).
      apply: (node, parent) => { node.parent = nodeOf(parent); },
    },
    material_slots: {
      applies: (entry) => drawsSlots(entry),
      babylon: (node) => slotsOf(node).map((material) => (material ? materials.get(material)?.ma ?? 0 : 0)),
      main: (ob) => blender.materials(ob),
      set: (ob, slots) => blender.setMaterials(ob, slots),
      apply: (node, slots) => setSlots(node, slots.map(materialFor)),
      agreed: (entry) => { entry.slots = slotsOf(entry.node); },
      ahead: (entry) => {
        const ahead = !!entry.slots && slotsOf(entry.node).some((material, i) => material && material !== entry.slots[i]);
        // Its new material goes into Main first.
        if (ahead) pushMaterials();
        return ahead;
      },
    },
  };
  // A mesh, curve or text object draws its slots on its Babylon mesh.
  const drawsSlots = (entry) => entry.type === 'MESH' || CURVE_TYPES.includes(entry.type);
  // blender-port: DNA_object_types.h OB_TYPE_SUPPORT_MATERIAL
  const MATERIAL_TYPES = ['MESH', 'CURVE', 'SURFACE', 'FONT', 'META', 'GREASEPENCIL', 'CURVES', 'POINTCLOUD', 'VOLUME'];
  const hasMaterials = (entry) => MATERIAL_TYPES.includes(entry?.type);
  const slotsOf = (node) => world.materials?.slots(node) ?? (node.material instanceof MultiMaterial ? node.material.subMaterials.map((m) => (m === node.getScene()._defaultMaterial ? null : m)) : node.material ? [node.material] : []);
  const materialFor = (ma) => [...materials].find(([, record]) => record.ma === ma)?.[0] ?? null;
  function setSlots(node, list) {
    if (world.materials) world.materials.drawSlots(node, list);
    else if (list.length > 1) {
      const multi = new MultiMaterial('__slots ' + nodeId(node), node.getScene());
      multi.subMaterials = drawnSlots(node.getScene(), list);
      node.material = multi;
    } else node.material = list[0] ?? null;
  }
  const exact = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
  const relations = (entry) => Object.entries(RELATIONS).filter(([, relation]) => relation.applies?.(entry) ?? true);
  function pushRelations(entry) {
    for (const [, relation] of relations(entry)) {
      relation.ahead?.(entry);
      const value = relation.babylon(entry.node);
      if (!exact(value, relation.main(entry.ob))) relation.set(entry.ob, value);
      relation.agreed?.(entry);
    }
  }

  // A record's values from Babylon into Main, where they differ from what was last synced; what Main holds is kept. The
  // ID written into is tagged for the depsgraph (an object's transform and flags, any other ID whole).
  function push(record, owner) {
    const written = new Set();
    for (const [name, binding] of syncBindings(rna, record.struct, owner)) {
      const field = dnaProperty(record.struct, name);
      if (!field || field.kind === 'pointer' || field.kind === 'struct') continue;
      const value = plain(binding.get());
      // A value the Babylon object does not have (a sun's cascade settings on a point light): Main keeps its own.
      if (value == null) continue;
      if (record.shadow.has(name) && same(record.shadow.get(name), value)) continue;
      if (!holds(field, value)) {
        // An enum whose items Blender makes per call (a unit's): Main keeps its own.
        (record.unheld ??= new Set()).add(name);
        continue;
      }
      dnaSet(record.struct, record.ptr, name, value);
      record.shadow.set(name, dnaGet(record.struct, record.ptr, name));
      written.add(name);
      api.writes++;
    }
    if (written.size) blender.tag(record.holder ?? record.ptr, recalcOf(record.struct, written));
  }
  // The record Main holds a page struct's RNA value in (an object's, its data's, the scene's), which the struct reads and
  // writes instead of Babylon's: Main's value is drawn back (pull). Null for a value only Babylon holds.
  function held(struct, owner, name) {
    const field = dnaProperty(struct, name);
    if (!field || field.kind === 'pointer' || field.kind === 'struct') return null;
    const record = owner === world ? sceneRecords().find((r) => r.struct === struct)
      : struct === 'Object' ? objects.get(owner) : COLLECTION_RECORDS[struct]?.(owner) ?? objects.get(owner)?.data;
    return record?.struct === struct && record.ptr && !record.unheld?.has(name) ? record : null;
  }
  // A collection's records by the slice's entry (collections.js): its Collection and its LayerCollection in the view layer.
  const COLLECTION_RECORDS = {
    Collection: (entry) => collections.get(entry?.id),
    LayerCollection(entry) {
      const record = collections.get(entry?.id);
      if (record) record.layer.ptr = blender.layerCollection(record.ptr);
      return record?.layer;
    },
  };
  // RNA writes into a record of Main's by Blender's RNA (its setters and updates, which tag the depsgraph), then
  // evaluated and drawn; false (nothing written) when Main cannot hold one of them.
  function write(record, values) {
    const entries = Object.entries(values).map(([name, value]) => [name, plain(value)]);
    if (!entries.every(([name, value]) => holds(dnaProperty(record.struct, name), value))) return false;
    flush();
    const struct = pointerStruct(structFind(record.struct), record.holder ?? record.ptr, record.ptr);
    for (const [name, value] of entries) struct[name] = value;
    evaluate();
    if (COLLECTION_RECORDS[record.struct]) readCollections();
    return true;
  }
  // What the depsgraph evaluates again after values were written, as Blender's RNA updates tag them: an object's
  // transform alone (rna_Object_internal_update), else the whole of its struct's ID.
  const recalcOf = (struct, names) => (struct !== 'Object' ? 0 : [...names].every((name) => TRANSFORM.has(name)) ? ID_RECALC_TRANSFORM
    : ID_RECALC_TRANSFORM | ID_RECALC_SYNC_TO_EVAL);
  // Objects: one per Bylonder object, with data of its type; one made again when its type changed. A deleted one is
  // deleted in Main, which undo brings back; one that left the scene keeps its keys (blender-ids.js).
  // Returns whether objects came or went.
  function syncObjects() {
    const nodes = live(), alive = new Set(nodes);
    let came = false;
    for (const [node, entry] of objects) {
      if (alive.has(node) && objectType(node) === entry.type) continue;
      came = true;
      objects.delete(node);
      dirty.delete(entry);
      entry.unwatch();
      if (deleted(node)) {
        blender.remove(entry.ob);
        ids.forget(entry.key);
      } else if (!alive.has(node)) ids.remove(entry.key);
    }
    for (const node of nodes) {
      if (objects.has(node)) continue;
      came = true;
      const type = objectType(node), ob = ids.object(key(node), type, node.name);
      const entry = { struct: 'Object', ptr: ob, node, key: key(node), type, ob, shadow: new Map() };
      entry.data = { struct: dataStruct(node), ptr: blender.data(entry.ob), shadow: new Map() };
      entry.name = blender.name(entry.ob);
      entry.unwatch = watch(entry);
      if (type === 'MESH' && !meshData(node)) blender.setProperty(ob, PROPERTIES.standin, '1');
      dirty.add(entry);
      objects.set(node, entry);
    }
    return came;
  }
  // An object Main no longer holds (Blender's code deleted it, or an undo step does not have it): deleted, its children
  // without it, as Main's are.
  // Main's change, drawn: nothing to write back.
  function forget(node, entry) {
    const was = state.applying;
    state.applying = true;
    entry.unwatch();
    node.metadata = { ...node.metadata, wbDeleted: true };
    node.setEnabled(false);
    for (const child of objects.keys()) if (child.parent === node) child.parent = null;
    state.applying = was;
    objects.delete(node);
    dirty.delete(entry);
    ids.forget(entry.key);
  }
  // A hook saw an object change (or, without one, something no hook sees): it goes to Main at the end of the task.
  // Until Main evaluates it, the object and its children draw at the transform Babylon computes from the page's values.
  function changed(entry) {
    if (state.applying) return;
    if (entry) {
      dirty.add(entry);
      for (const node of [entry.node, ...entry.node.getDescendants(false)]) node.unfreezeWorldMatrix?.();
    }
    else {
      for (const e of objects.values()) dirty.add(e);
      sceneChanged = true;
    }
    schedule();
  }
  // The bases follow the selection and the active object; the scene's records the slices they read (its frame and
  // range, its settings, its render settings).
  const marking = (mark) => () => {
    if (state.applying) return;
    mark();
    schedule();
  };
  selection?.subscribe?.(marking(() => { basesChanged = true; }));
  for (const slice of [world.animation?.time, world.sceneSettings, world.renderSettings]) slice?.subscribe(marking(() => { sceneChanged = true; }));
  // The slices whose edits reach objects too (a material assigned, a modifier added): every object is looked at.
  for (const slice of [world.collections, world.materials, world.worlds, world.textures, world.modifiers]) slice?.subscribe(() => changed(null));
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; flush(); });
  }

  // A name is Blender's, unique among its IDs ("Cube.001" for a second "Cube"); a linked ID keeps its library's.
  function rename(entry, name) {
    if (!idStruct(entry.ob).library) blender.rename(entry.ob, name);
    entry.node.name = entry.babylonName = entry.name = blender.name(entry.ob);
  }
  // Relations, by RNA name: what both models hold that is not a DNA value.
  function pushObject(entry) {
    const { node, ob } = entry, data = rna.pointer('Object', node);
    if (node.name !== entry.babylonName) rename(entry, node.name);
    pushRelations(entry);
    // An armature's mode is Blender's: its Edit and Pose Modes are entered by Blender's operators in Main.
    if (entry.type !== 'ARMATURE') blender.setMode(ob, data.mode);
    if (entry.id !== nodeId(node)) blender.setProperty(ob, PROPERTIES.id, (entry.id = nodeId(node)));
    push(entry, node);
    if (entry.data.ptr && entry.data.struct) push(entry.data, node);
    pushGeometry(entry);
    enterModifiers(entry);
    pushCurve(entry);
    pushArmature(entry);
  }
  // Mesh data Bylonder's code set on a mesh object (its recipe): Main's Mesh becomes it, and owns it from then on.
  function pushGeometry(entry) {
    const creation = entry.node.metadata?.wbCreation;
    if (entry.type !== 'MESH' || creation === entry.creation || !meshData(entry.node)) return;
    blender.setMesh(entry.ob, objectMesh(entry.node));
    [entry.creation, entry.owned] = [creation, true];
    blender.setProperty(entry.ob, PROPERTIES.standin, '');
  }
  // An armature object's bones and pose (its edit bones in Edit Mode), live in Main as in Babylon, drawn as Blender
  // evaluates them.
  // Its recipe is replaced, never changed in place (pullArmature's from Main, the code's): a new one is written.
  function pushArmature(entry) {
    const data = entry.type === 'ARMATURE' && entry.node.metadata?.wbCreation?.armature;
    if (!data || data === entry.armatureRecipe) return;
    entry.armatureRecipe = data;
    setArmatureData(blender.bmain, entry.ob, data);
    blender.evaluate();
    armatureChanged(entry.node);
  }
  const curveData = (node) => node.metadata?.wbCreation?.curve;
  const objectNamed = (name) => (name ? [...objects.values()].find((e) => e.node.name === name) ?? null : null);
  // A curve or text object's Curve data the code set (its recipe) goes into Main (its edit data in Edit Mode), with the
  // objects its data and modifiers follow, which Main's depsgraph evaluates it with; again only until Main has all of
  // them. The recipe Main's view made of what Main holds (main-view.js drawData) does not go back.
  function pushCurve(entry) {
    const data = CURVE_TYPES.includes(entry.type) && curveData(entry.node);
    if (!data || data === entry.curveRecipe) return;
    const names = [...CURVE_TARGETS.map((name) => data.targets?.[name]), ...(data.modifiers ?? []).flatMap((m) => Object.values(m.targets ?? {}))].filter(Boolean);
    const followed = names.map((name) => objectNamed(name)?.ob), signature = JSON.stringify([data, followed]);
    if (signature === entry.curve) return;
    entry.curve = signature;
    const object = curveObject(entry);
    object.data = data;
    for (const name of CURVE_TARGETS) object.target(name, objectNamed(data.targets?.[name]));
    // A recipe without modifiers (a read file's curve) leaves Main's own stack as it is.
    if (data.modifiers) object.modifiers = data.modifiers.map((m) => ({ ...m, targets: Object.fromEntries(Object.entries(m.targets ?? {}).map(([k, name]) => [k, objectNamed(name)])) }));
    if (followed.every(Boolean)) entry.curveRecipe = data;
  }
  // A mesh object's Blender modifiers are Main's (main-modifiers.js), which its depsgraph evaluates on Mesh data of
  // Main's: a mesh Babylon built gets its geometry as its Mesh data then. A textured modifier points at Main's Tex of
  // its texture's entry (textures.js: the Tex's address), a modifier deforming by another object (an Armature's) at its
  // Object in Main.
  const modifierLinks = {
    textureId: (tex) => (tex ? String(tex) : null),
    texture: (id) => Number(id ?? 0),
    nodeId: (ob) => { const node = nodeOf(ob); return node ? nodeId(node) : null; },
    object: (id) => [...objects.values()].find(({ node }) => nodeId(node) === id)?.ob ?? 0,
  };
  function ownMesh(entry) {
    if (entry.owned) return;
    const { node } = entry;
    node.metadata.wbCreation = { mesh: mesh_serialize(objectMesh(node, node.metadata.wbModifierBase && VertexData.Parse(node.metadata.wbModifierBase))) };
    pushGeometry(entry);
  }
  // The Blender modifiers project code gave an object before it was in Main (addModifier) go into Main once.
  function enterModifiers(entry) {
    const { node } = entry, given = node.metadata?.wbModifiers?.filter((m) => mainDefinition(m.type));
    if (entry.type !== 'MESH' || !given?.length) return;
    node.metadata.wbModifiers = node.metadata.wbModifiers.filter((m) => !mainDefinition(m.type));
    ownMesh(entry);
    for (const { type, values, showViewport, showRender } of given) writeModifier(blender, entry.ob, blender.addModifier(entry.ob, mainDefinition(type).mesh.type), { values, showViewport, showRender }, modifierLinks);
  }
  // Blender's code changing an object (its modifiers, its Mesh data, which becomes Main's), then evaluated and drawn: fn(ob).
  // Blender's code tags what it changes in its Main, and the relations only where they change (a pointer set, a modifier
  // added).
  function edit(node, fn) {
    flush();
    const entry = objects.get(node);
    if (!entry) return undefined;
    ownMesh(entry);
    const result = blender.current(() => fn(entry.ob));
    evaluate();
    return result;
  }
  // An object's base in the view layer; its collections' visibility and selectability are Blender's view layer sync's.
  function pushBase({ node, ob }, active = selection?.active ?? null) {
    const data = rna.pointer('Object', node), status = world.collections?.status(node) ?? { visible: true };
    blender.setBase(ob, { visible: status.visible, hidden: data.hide_get(), hide_select: data.hide_select, select: data.select_get(), active: node === active });
  }

  // The scene: its values, its camera and world, and what operators read of its tool settings.
  function pushScene() {
    for (const record of sceneRecords()) push(record, world);
    // Before its first push the slice takes Main's (a Main made without a read file: startup's, a test's).
    if (world.renderSettings && !viewShown) pullViewNames();
    else if (world.renderSettings && viewChanged()) for (const [name, value] of Object.entries(viewNames())) {
      if (dnaGet('ColorManagedViewSettings', view.ptr, name) === value) continue;
      dnaSet('ColorManagedViewSettings', view.ptr, name, value);
      blender.tag(blender.scene, ID_RECALC_SHADING);
    }
    const settings = rna.pointer('Scene', world);
    blender.pivotPoint = V3D_AROUND[settings.tool_settings.transform_pivot_point];
    blender.camera = objects.get(world.sceneSettings?.camera())?.ob;
    blender.world = worlds.get(world.worlds?.active()?.id)?.wo;
  }

  // Main's ID of a name that no record holds yet (a project's .blend, an undo step's): the one a record of that name takes.
  const unclaimed = (code, name, records, field) => blender.ids(code).find((id) => blender.name(id) === name && ![...records.values()].some((record) => record[field] === id));
  // Materials and worlds are Main's: one Babylon has that Main does not hold yet (the project's code made it, or
  // Bylonder's material library) goes in once, its values and node tree as Blender's; from then on the view derives
  // the Babylon one from Main. A node material's graph is Babylon's, held in Main as a stand-in.
  function pushMaterials() {
    const all = new Set(world.materials?.all() ?? []);
    // A material Babylon dropped leaves Main, unless Main freed it already (a file read).
    const alive = new Set(blender.ids(ID_MA));
    for (const [material, record] of materials) if (!all.has(material)) { if (alive.has(record.ma)) blender.removeID(record.ma); materials.delete(material); }
    for (const material of all) {
      if (!materials.has(material)) {
        const adopted = ids.adopted.get(material);
        const held = alive.has(adopted) ? adopted : unclaimed(ID_MA, material.name, materials, 'ma');
        const record = { struct: 'Material', ma: held ?? blender.addMaterial(material.name), shadow: new Map() };
        record.ptr = record.ma;
        materials.set(material, record);
        if (!held) enter(record, material, 'Material');
        blender.setFakeUser(record.ma, !!material.metadata?.wbFakeUser);
      }
      const record = materials.get(material);
      if (blender.name(record.ma) !== material.name && record.babylonName !== material.name) { blender.rename(record.ma, material.name); record.babylonName = material.name; }
    }
  }
  // A material's or world's first state in Main, from Babylon's: its values, its node tree and (a material) its kind;
  // then Babylon's is drawn from it, as from then on.
  function enter(record, owner, struct) {
    push(record, owner);
    blender.setNodeTree(record.ptr, shaderTree(rna.pointer(struct, owner).node_tree));
    if (struct === 'Material') keepMaterial(record, owner);
    mainView.drawShading(record, owner, struct);
  }
  // What only Babylon has of a material, for a round trip: its kind, and a node material's graph as Babylon saves it.
  function keepMaterial(record, material) {
    const type = world.materials.type(material);
    blender.setProperty(record.ma, PROPERTIES.material, type);
    if (type === 'node') blender.setProperty(record.ma, PROPERTIES.graph, JSON.stringify(material.serialize()));
  }
  function pushWorlds() {
    const all = world.worlds?.all() ?? [], kept = new Set(all.map((entry) => entry.id)), alive = new Set(blender.ids(ID_WO));
    for (const [id, record] of worlds) if (!kept.has(id)) { if (alive.has(record.wo)) blender.removeID(record.wo); worlds.delete(id); }
    for (const entry of all) {
      if (!worlds.has(entry.id)) {
        const adopted = ids.adopted.get(entry.id);
        const held = alive.has(adopted) ? adopted : unclaimed(ID_WO, entry.name, worlds, 'wo');
        const record = { struct: 'World', wo: held ?? blender.addWorld(entry.name), shadow: new Map() };
        record.ptr = record.wo;
        worlds.set(entry.id, record);
        if (!held) enter(record, entry, 'World');
        blender.setFakeUser(record.wo, !!entry.fakeUser);
      }
      const record = worlds.get(entry.id);
      if (record.babylonName !== entry.name) { blender.rename(record.wo, entry.name); record.babylonName = entry.name; }
    }
  }

  // Collections: a Collection for each of the slice's, its children and objects in order, and in the view layer each
  // one's LayerCollection and the active collection.
  let collectionsSynced = '';
  const slice = () => world.collections;
  const collectionPointer = (id) => (id === slice().MASTER ? blender.masterCollection : collections.get(id)?.ptr);
  function pushCollections() {
    const cols = slice();
    if (!cols) return;
    const ids = [cols.MASTER, ...cols.state.collections.map((c) => c.id)], byId = new Map([...objects.values()].map((e) => [nodeId(e.node), e.ob]));
    const members = ids.map((id) => cols.objects(id).map((objectId) => byId.get(objectId)).filter(Boolean));
    // Only a state the slice holds that Main does not (a project's, another view layer's) is written.
    const signature = JSON.stringify(cols.state);
    if (signature === collectionsSynced) return;
    collectionsSynced = signature;
    const kept = new Set(cols.state.collections.map((c) => c.id)), alive = new Set(blender.ids(ID_GR));
    for (const [id, record] of collections) {
      if (kept.has(id) && alive.has(record.ptr)) continue;
      if (alive.has(record.ptr)) blender.removeCollection(record.ptr);
      collections.delete(id);
    }
    for (const c of cols.state.collections) {
      if (!collections.has(c.id)) collections.set(c.id, { struct: 'Collection', ptr: blender.addCollection(null, c.name), shadow: new Map(), layer: { struct: 'LayerCollection', holder: blender.scene, shadow: new Map() } });
      const record = collections.get(c.id);
      if (blender.name(record.ptr) !== c.name) blender.rename(record.ptr, c.name);
      push(record, c);
    }
    ids.forEach((id, i) => {
      blender.setCollectionChildren(collectionPointer(id), cols.byId(id).children.map(collectionPointer).filter(Boolean));
      blender.setCollectionObjects(collectionPointer(id), members[i]);
    });
    for (const c of cols.state.collections) {
      const record = collections.get(c.id);
      record.layer.ptr = blender.layerCollection(record.ptr);
      if (record.layer.ptr) push(record.layer, c);
    }
    blender.syncCollections();
    blender.activeCollection = collectionPointer(cols.active);
  }
  // The collections slice's edits (collections.js) by Blender's functions on Main's collections, after which the slice
  // holds Main's state again.
  const objectsOf = (ids) => ids.map(modifierLinks.object).filter(Boolean);
  const pointers = () => [blender.masterCollection, ...blender.ids(ID_GR)];
  function collectionsEdit(fn) {
    flush();
    const result = fn();
    blender.syncCollections();
    blender.relationsChanged();
    evaluate();
    readCollections();
    return result;
  }
  const setObjects = (pointer, fn) => blender.setCollectionObjects(pointer, fn(blender.collectionObjects(pointer)));
  const unlinkEverywhere = (obs) => pointers().forEach((pointer) => setObjects(pointer, (list) => list.filter((ob) => !obs.includes(ob))));
  const flagsOf = (patch, names) => Object.fromEntries(Object.entries(patch).map(([key, value]) => [names[key], value]));
  const collectionEdits = {
    create({ parent, name, objects: ids, move }) {
      const made = collectionsEdit(() => {
        const obs = objectsOf(ids), pointer = blender.addCollection(collectionPointer(parent), name);
        if (move) unlinkEverywhere(obs);
        blender.setCollectionObjects(pointer, obs);
        return pointer;
      });
      return [...collections].find(([, record]) => record.ptr === made)?.[0];
    },
    remove: (id) => collectionsEdit(() => blender.removeCollection(collectionPointer(id))),
    rename: (id, name) => collectionsEdit(() => blender.rename(collectionPointer(id), name)),
    link: (ids, id) => collectionsEdit(() => setObjects(collectionPointer(id), (list) => [...list, ...objectsOf(ids)])),
    unlink: (ids, id) => collectionsEdit(() => setObjects(collectionPointer(id), (list) => list.filter((ob) => !objectsOf(ids).includes(ob)))),
    move: (ids, id) => collectionsEdit(() => {
      unlinkEverywhere(objectsOf(ids));
      setObjects(collectionPointer(id), (list) => [...list, ...objectsOf(ids)]);
    }),
    moveCollection: (id, parent) => collectionsEdit(() => {
      const child = collectionPointer(id);
      for (const pointer of pointers()) blender.setCollectionChildren(pointer, blender.collectionChildren(pointer).filter((c) => c !== child));
      blender.setCollectionChildren(collectionPointer(parent), [...blender.collectionChildren(collectionPointer(parent)), child]);
    }),
    setActive: (id) => collectionsEdit(() => { blender.activeCollection = collectionPointer(id); }),
    set: (id, patch) => write(collections.get(id), flagsOf(patch, FLAGS)),
    setLayer: (id, patch) => write(COLLECTION_RECORDS.LayerCollection({ id }), flagsOf(patch, LAYER_FLAGS)),
  };
  // A collection linked under several parents has a LayerCollection on each path, with flags of its own: those that
  // differ from its first one's, by path (collections.js layerKey).
  function pathLayers(idOf, layers) {
    const found = {};
    const walk = (layer, path) => {
      for (const child of layer.children) {
        const id = idOf(pointerOf(child.collection)[2]);
        if (!id) continue;
        const key = layerKey(path, id), own = { exclude: child.exclude, hideViewport: child.hide_viewport };
        if (own.exclude !== !!layers[id].exclude || own.hideViewport !== !!layers[id].hideViewport) found[key] = own;
        walk(child, key);
      }
    };
    walk(pointerStruct(structFind('LayerCollection'), blender.scene, blender.layerCollection(blender.masterCollection)), slice().MASTER);
    return found;
  }
  // The slice's state as Main holds it: collections Blender's code made get new ids, removed ones go.
  function readCollections(newId = () => crypto.randomUUID()) {
    const cols = slice(), pointers = blender.ids(ID_GR);
    const byPointer = new Map([...collections].map(([id, record]) => [record.ptr, id]));
    for (const pointer of pointers) if (!byPointer.has(pointer)) {
      const id = newId(pointer);
      byPointer.set(pointer, id);
      collections.set(id, { struct: 'Collection', ptr: pointer, shadow: new Map(), layer: { struct: 'LayerCollection', holder: blender.scene, shadow: new Map() } });
    }
    for (const [id, record] of collections) if (!pointers.includes(record.ptr)) collections.delete(id);
    const idOf = (pointer) => (pointer === blender.masterCollection ? cols.MASTER : byPointer.get(pointer));
    const contents = (pointer) => ({
      objects: blender.collectionObjects(pointer).map(nodeOf).filter(Boolean).map(nodeId),
      children: blender.collectionChildren(pointer).map(idOf).filter(Boolean),
    });
    const flags = (struct, pointer, names) => Object.fromEntries(Object.entries(names).map(([key, name]) => [key, pointer ? dnaGet(struct, pointer, name) : false]));
    const { state } = cols, layer = cols.layer();
    const layers = Object.fromEntries(pointers.map((pointer) => [byPointer.get(pointer), flags('LayerCollection', blender.layerCollection(pointer), LAYER_FLAGS)]));
    Object.assign(layers, pathLayers(idOf, layers));
    const next = {
      ...state,
      collections: pointers.map((pointer) => ({ id: byPointer.get(pointer), name: blender.name(pointer), ...contents(pointer), ...flags('Collection', pointer, FLAGS) })),
      scene: contents(blender.masterCollection),
      viewLayers: state.viewLayers.map((l) => (l === layer ? { ...l, layers, active: idOf(blender.activeCollection) ?? cols.MASTER } : l)),
    };
    const placed = new Set([next.scene, ...next.collections].flatMap((c) => c.objects)), unlinked = [...objects.keys()].map(nodeId).filter((id) => !placed.has(id));
    next.unlinked = unlinked.length ? unlinked : undefined;
    cols.assign(next);
    for (const c of next.collections) {
      const record = collections.get(c.id);
      for (const [key, name] of Object.entries(FLAGS)) record.shadow.set(name, c[key]);
      record.layer.ptr = blender.layerCollection(record.ptr);
      for (const [key, name] of Object.entries(LAYER_FLAGS)) record.layer.shadow.set(name, layers[c.id][key]);
    }
    collectionsSynced = JSON.stringify(cols.state);
  }

  // Whether a job on another thread works on Main (a bake, a track, a solve), which locks the interface: as Blender's
  // window (wm_event_do_depsgraph, wm_draw_update), the page then neither evaluates Main nor reads what it evaluated. The
  // operator that started it ends with the job, which draws what it left.
  const jobHoldsMain = () => !!contextStruct(blender.C).window_manager?.is_interface_locked;

  // Babylon into Main: what was marked changed (or `all` of it), each value compared with what was last synced; then
  // Main evaluated by its depsgraph, as Blender's window evaluates after each event (nothing tagged, nothing evaluated).
  function flush(all = false, draw = true) {
    if (state.applying || jobHoldsMain()) return;
    // Objects come and go by the world's list and by deleting (metadata, which hooks see).
    let came = false;
    if (all || world.objects.length !== listed || [...dirty].some(({ node, type }) => deleted(node) || objectType(node) !== type)) {
      came = syncObjects();
      listed = world.objects.length;
    }
    if (all || sceneChanged) {
      pushMaterials();
      pushWorlds();
    }
    const active = selection?.active ?? null;
    for (const entry of all ? objects.values() : dirty) pushObject(entry);
    for (const entry of all || basesChanged ? objects.values() : dirty) pushBase(entry, active);
    dirty.clear();
    basesChanged = false;
    if (all || sceneChanged) {
      pushCollections();
      pushScene();
      sceneChanged = false;
    }
    evaluate(draw);
    // Main put new objects in the active collection, as Blender adds them, and deleted ones left theirs. Read once they
    // are evaluated: whether one is hidden is its evaluated copy's, which the depsgraph finds by address.
    if (came && world.collections) readCollections();
    if (api.debug) assertEqual('flush');
  }
  // Main evaluated by its depsgraph and what it updated drawn (main-view.js).
  // Gives what it updated (drawEvaluated's), by ID.
  function evaluate(draw = true) {
    if (jobHoldsMain()) return new Map();
    blender.evaluate();
    return draw ? mainView.drawEvaluated() : new Map();
  }

  const curveObject = (entry) => new CurveObject(entry.type, entry.node.name, entry.ob, blender);
  // The stand-ins of meshes Babylon built itself, filled with their geometry as it is now, for Blender's code.
  function fill(nodes) {
    for (const node of nodes) {
      const entry = objects.get(node);
      if (entry?.type !== 'MESH' || entry.owned) continue;
      blender.setMesh(entry.ob, objectMesh(node));
      entry.filled = node.geometry;
    }
  }
  // The stand-ins of all meshes the views draw, filled; `changed`, those only whose mesh has another geometry since they
  // last were: whether there are any.
  function fillStandins(changed = false) {
    const nodes = [...objects].filter(([node, { type, owned, filled }]) => type === 'MESH' && !owned && node.isEnabled() && node.isVisible && node.getTotalVertices() && !(changed && filled === node.geometry));
    fill(nodes.map(([node]) => node));
    return nodes.length > 0;
  }

  // Runs Blender's code on Main made current, with the stand-ins of `meshes` filled for it, and draws what it changed;
  // returns what fn returns. Run inside the undo step the change makes.
  function run(fn, { meshes = [] } = {}) {
    flush();
    fill(meshes);
    const result = fn();
    api.view();
    return result;
  }

  // Blender's undo (undo-api.cc): a step of Main pushed, with what Babylon wrote flushed into it first, and one loaded,
  // whose Main the view then draws. Returns the step, or whether it loaded.
  function undoPush(name) {
    flush();
    return blender.undoPush(name);
  }
  function undoLoad(step) {
    if (!blender.undoLoad(step)) return false;
    relink();
    api.view({ loaded: true });
    return true;
  }
  // The records of what an undo step's Main read again at another address (an ID it brought back), found again by
  // name; one that is gone is made again when Babylon still has it, but a material, which the view drops (main-view.js).
  function relink() {
    for (const entry of objects.values()) entry.filled = null;
    const byName = (code) => new Map(blender.ids(code).map((id) => [blender.name(id), id]));
    const again = (records, code, field, nameOf) => {
      const held = byName(code), alive = new Set(held.values());
      for (const [owner, record] of records) {
        if (alive.has(record[field])) continue;
        const id = held.get(nameOf(owner, record));
        if (id) {
          record[field] = record.ptr = id;
          if (ids.adopted.has(owner)) ids.adopted.set(owner, id);
        } else if (records !== materials) records.delete(owner);
      }
    };
    again(materials, ID_MA, 'ma', (material) => material.name);
    again(worlds, ID_WO, 'wo', (id) => world.worlds.byId(id)?.name);
    again(collections, ID_GR, 'ptr', (id) => world.collections.byId(id)?.name);
    collectionsSynced = '';
  }

  // The differences between both models where they overlap, as messages; none when they are equal.
  function check() {
    const diffs = [];
    const compare = (label, record, owner) => {
      for (const [name, binding] of syncBindings(rna, record.struct, owner)) {
        const field = dnaProperty(record.struct, name);
        if (!field || field.kind === 'pointer' || field.kind === 'struct') continue;
        const babylon = plain(binding.get()), main = dnaGet(record.struct, record.ptr, name);
        if (holds(field, babylon) && !same(babylon, main)) diffs.push(`${label}.${name}: Babylon ${JSON.stringify(babylon)}, Main ${JSON.stringify(main)}`);
      }
    };
    const nodes = live();
    if (nodes.length !== objects.size || nodes.some((node) => !objects.has(node))) diffs.push('objects: Babylon and Main hold different objects');
    const active = selection?.active ?? null;
    for (const [node, entry] of objects) {
      const label = `Object "${node.name}"`;
      if (!sameName(node.name, blender.name(entry.ob))) diffs.push(`${label}.name: Main "${blender.name(entry.ob)}"`);
      compare(label, entry, node);
      if (entry.data.ptr && entry.data.struct) compare(`${label}.data`, entry.data, node);
      for (const [name, relation] of relations(entry)) if (!exact(relation.babylon(node), relation.main(entry.ob))) diffs.push(`${label}.${name} differs`);
      const base = blender.base(entry.ob);
      if (base && base.selected !== selection.has(node)) diffs.push(`${label}: selected ${selection.has(node)}, Main ${base.selected}`);
      if (base && base.active !== (node === active) && base.selected) diffs.push(`${label}: active differs`);
      // In Edit Mode the edit data is ahead of the recipe until the mode is left.
      const edited = blender.mode(entry.ob) === 'EDIT';
      if (CURVE_TYPES.includes(entry.type) && !edited && !holdsAll(curveObject(entry).data, curveData(node))) diffs.push(`${label}: curve data differs`);
      if (entry.type === 'ARMATURE' && !holdsAll(armatureData(entry.ob), node.metadata?.wbCreation?.armature)) diffs.push(`${label}: armature data differs`);
      if (entry.owned && !edited) {
        const mesh = blender.mesh(entry.ob), own = objectMesh(node);
        if (!same(Array.from(mesh.vert_positions), Array.from(own.vert_positions)) || !same(Array.from(mesh.corner_verts), Array.from(own.corner_verts)))
          diffs.push(`${label}: geometry differs`);
      }
    }
    // A node tree's input values, as Main holds them, its groups inlined as they are drawn.
    const compareTree = (label, id, data) => {
      const main = mainView.nodeTreeOf(id) ?? blender.nodeTree(id), byName = new Map(main.nodes.map((node) => [node.name, node]));
      for (const node of shaderTree(data.node_tree).nodes) {
        const held = byName.get(node.name);
        if (!held || held.idname !== node.idname) { diffs.push(`${label}.node_tree: no ${node.idname} "${node.name}" in Main`); continue; }
        for (const { identifier, value } of node.inputs) if (value !== null && !same(value, held.inputs[identifier]))
          diffs.push(`${label}.node_tree["${node.name}"].inputs["${identifier}"]: Babylon ${JSON.stringify(value)}, Main ${JSON.stringify(held.inputs[identifier])}`);
      }
    };
    for (const [material, record] of materials) {
      const label = `Material "${material.name}"`;
      if (!sameName(material.name, blender.name(record.ma))) diffs.push(`${label}.name: Main "${blender.name(record.ma)}"`);
      compare(label, record, material);
      const pbr = world.materials.type(material) === 'pbr' && mainPBR(blender, record.ma);
      if (pbr) diffs.push(...differencesPBR(material, pbr).map((diff) => `${label}.${diff}`));
      else compareTree(label, record.ma, rna.pointer('Material', material));
    }
    for (const [id, record] of worlds) {
      const entry = world.worlds.byId(id);
      if (!entry) continue;
      compare(`World "${entry.name}"`, record, entry);
      compareTree(`World "${entry.name}"`, record.wo, rna.pointer('World', entry));
    }
    for (const record of sceneRecords()) compare(record.struct, record, world);
    // The slice's tone map is the one nearest Main's view transform (AgX's is Filmic's).
    if (world.renderSettings) {
      const main = { view_transform: dnaGet('ColorManagedViewSettings', view.ptr, 'view_transform'), look: dnaGet('ColorManagedViewSettings', view.ptr, 'look') }, names = viewNames();
      if (viewTransformOf(main.view_transform) !== viewTransformOf(names.view_transform)) diffs.push(`Scene.view_settings.view_transform: Babylon "${names.view_transform}", Main "${main.view_transform}"`);
      if (main.look !== names.look && !main.look.endsWith(` - ${names.look}`)) diffs.push(`Scene.view_settings.look: Babylon "${names.look}", Main "${main.look}"`);
    }
    if (blender.world !== (worlds.get(world.worlds?.active()?.id)?.wo ?? 0)) diffs.push('Scene.world differs');
    const cols = slice();
    for (const c of cols?.state.collections ?? []) {
      const record = collections.get(c.id);
      if (!record) { diffs.push(`Collection "${c.name}" is not in Main`); continue; }
      if (blender.name(record.ptr) !== c.name) diffs.push(`Collection "${c.name}".name: Main "${blender.name(record.ptr)}"`);
      compare(`Collection "${c.name}"`, record, c);
      const objectsOf = blender.collectionObjects(record.ptr).map(nodeOf).filter(Boolean).map(nodeId);
      if (!same(objectsOf, cols.objects(c.id))) diffs.push(`Collection "${c.name}".objects: Babylon ${cols.objects(c.id)}, Main ${objectsOf}`);
    }
    return diffs;
  }
  function assertEqual(when) {
    const diffs = check();
    if (diffs.length) throw new Error(`Babylon and Main differ after ${when}:\n  ${diffs.join('\n  ')}`);
  }

  // The data-blocks only an editor shows: a .blend of Blender's holds its editors, but not one written here, so they are
  // users of it while it is written.
  let shownIds = () => [];
  const writeFile = (...file) => blender.withUsers(shownIds(), () => blender.writeBlend(...file));

  const api = {
    blender,
    ids,
    // The scene's display transform as a color grading lattice (render/display-lut.js).
    displayLut: createDisplayLut(world.scene, blender, (made) => world.views?.expect(made)),
    flush,
    jobHoldsMain,
    run,
    // Babylon drawn from Main after Blender's code ran (main-view.js), for editors that run it over several events (the
    // Outliner's modal operators and drags).
    view: (options) => { if (jobHoldsMain()) return; mainView.view(options); flush(); if (api.debug) assertEqual('view'); },
    // What Blender's code changed of an object's data, evaluated and drawn (an edit of Edit Mode's data).
    redraw: () => evaluate(),
    redrawAll: () => mainView.redrawAll(),
    // The instances of cameras an evaluation drew (main-view.js keepCameraInstances).
    cameraInstances: () => mainView.cameraInstances,
    // What a modal operator changed of the scene as it runs (anim.change_frame's frame), drawn.
    drawScene: () => { if (!jobHoldsMain()) mainView.drawEvaluated({ scene: true }); },
    // A run over several events (a modal operator's): Main made current with the meshes' stand-ins filled, until end
    // draws what it changed.
    begin({ meshes = [] } = {}) { flush(); fill(meshes); },
    fillStandins,
    end: (options) => api.view(options),
    // The scene at a frame: Main evaluated for it as the depsgraph evaluates a new frame (animation and drivers, then
    // matrices), and what it updated drawn (main-view.js drawEvaluated).
    // The page's edits go to Main, then the frame changes as Blender changes it (view_frame_set: simulations step through
    // the frames between), not as a value the flush writes and evaluates at once. Without `draw` (an export sampling
    // Main at every frame), only what hooks marked changed is flushed and nothing is drawn: the next drawn frame draws
    // all that the frames between updated.
    frameChanged(frame, { draw = true } = {}) {
      if (jobHoldsMain()) return;
      scene.shadow.set('frame_current', Math.floor(frame)).set('frame_subframe', frame - Math.floor(frame));
      // Drawn at the new frame only: Main may be at another than the page was (a render stepped its simulations).
      flush(draw, false);
      blender.frame = frame;
      if (draw) mainView.drawEvaluated({ scene: true });
    },
    // Blender's undo stack, started from Main as it is (the scene's first state), its steps pushed and loaded.
    // From the scene with its stand-ins filled: a mesh Blender's code changes since is Main's in every step.
    undoInit: () => { flush(); fillStandins(); blender.undoInit(); },
    undoPush,
    undoLoad,
    check,
    // A change of the scene's data no hook sees (a texture's settings): Main takes it, evaluates and draws it.
    sceneChanged() {
      sceneChanged = true;
      flush();
    },
    edit,
    collectionEdits,
    // An object's world matrix as Main evaluated it, in Babylon's axes; null for one Main does not hold.
    worldMatrix: (node) => (objects.has(node) ? babylonMatrix(blender.transform(objects.get(node).ob).matrix_world) : null),
    // An object placed at a world matrix (Babylon's axes) as Blender's transform applies one, then evaluated and drawn.
    place(node, matrix) {
      flush();
      blender.applyWorldMatrix(objects.get(node).ob, blenderMatrix(matrix));
      evaluate();
    },
    held,
    read: (record, name) => dnaGet(record.struct, record.ptr, name),
    write: (record, name, value) => write(record, { [name]: value }),
    // An object Main holds renamed there, drawn with the name Blender gives it (unique among its IDs); false for one it
    // does not hold.
    rename(node, name) {
      if (!objects.has(node)) return false;
      flush();
      rename(objects.get(node), name);
      return true;
    },
    // A material's or world's name and fake user, Main's for one it holds (Blender names it, unique among its IDs):
    // the name it gets, or null for one Main does not hold.
    renameID(owner, name) {
      const record = materials.get(owner) ?? worlds.get(owner?.id);
      if (!record) return null;
      blender.rename(record.ptr, name);
      return (record.babylonName = blender.name(record.ptr));
    },
    setFakeUser(owner, value) {
      const record = materials.get(owner) ?? worlds.get(owner?.id);
      if (record) blender.setFakeUser(record.ptr, value);
    },
    // An object's material slots as Main holds them (Blender's, each a Material or empty), then drawn; false for an
    // object Main does not hold or whose type has no materials.
    setSlots(node, list) {
      const entry = objects.get(node);
      if (!hasMaterials(entry)) return false;
      // One made for the slot (New Material) goes into Main first.
      sceneChanged ||= list.some((material) => material && !materials.has(material));
      flush();
      if (list.some((material) => material && !materials.has(material))) pushMaterials();
      blender.setMaterials(entry.ob, list.map((material) => (material ? materials.get(material)?.ma ?? 0 : 0)));
      evaluate();
      if (drawsSlots(entry)) RELATIONS.material_slots.apply(node, blender.materials(entry.ob));
      return true;
    },
    // material.new: a material of Blender's in the active slot of an object Main holds (else false).
    newMaterial(node) {
      const entry = objects.get(node);
      if (!hasMaterials(entry)) return false;
      run(() => { idStruct(entry.ob).active_material = blendData().materials.new('Material'); });
      return true;
    },
    // An object's material slots in Main, as Babylon's materials; null for an object Main does not hold or whose type
    // has no materials.
    slots: (node) => {
      const entry = objects.get(node);
      return hasMaterials(entry) ? blender.materials(entry.ob).map(materialFor) : null;
    },
    // Values of an object Main holds (RNA names), written there; false for one it does not hold.
    setObject: (node, values) => objects.has(node) && write(objects.get(node), values),
    // What Main's modifiers point at, by the page's ids (main-modifiers.js).
    links: modifierLinks,
    // A mesh object's Mesh as Main holds it is its recipe again (after Blender's code changed it).
    keepMesh: (node) => mainView.keepMesh(objects.get(node)),
    // A mesh object's Mesh with its modifiers as the depsgraph evaluated it, valid until the next evaluation.
    evaluatedMesh(node) {
      flush();
      return blender.evaluatedMesh(objects.get(node).ob);
    },
    // A change of an object no hook sees (its modifier stack): Main takes it, evaluates and draws it.
    objectChanged(node) {
      const entry = objects.get(node);
      if (entry) dirty.add(entry);
      flush();
    },
    // For code that reads Main's geometry: fn runs with the stand-ins filled.
    withMeshes(fn, nodes) {
      flush();
      fill(nodes ?? [...objects.keys()]);
      return fn();
    },
    // The scene as a .blend file (its bytes), written by Blender's writer from Main.
    writeBlend: (filepath, kept) => api.withMeshes(() => writeFile(filepath, kept)),
    // read(): the data-blocks the editors show.
    showsIds(read) { shownIds = read; },
    // Main as a project saves it: meshes Babylon built keep their stand-ins as they are (the project's code builds them);
    // compressed for Auto Save.
    projectBlend: (compress = false) => { flush(); return writeFile(PROJECT_BLEND, keptImages(), compress); },
    // A .blend's data read into Main and made Babylon's in `scene` (the view's adopt); returns the Babylon objects it
    // made and Blender's and Bylonder's warnings. Its scene settings and collections follow when the scene sync of the
    // world starts (ids.read).
    readBlend(bytes, scene = world.scene) {
      const read = blender.readBlend(bytes);
      // The read freed every ID Main held: no record may keep its address (a rename of a freed one writes out of bounds).
      for (const [node, entry] of objects) forget(node, entry);
      materials.clear();
      worlds.clear();
      collections.clear();
      collectionsSynced = null;
      ids.clear();
      const { nodes, warnings } = mainView.adopt(scene);
      if (world.collections) mainView.adoptScene();
      else ids.read = true;
      if (world.renderSettings) pullViewNames();
      return { nodes, warnings: [...read, ...warnings] };
    },
    adopt: (scene) => mainView.adopt(scene),
    // Runs `fn` (async) with Babylon's changes kept from Main, as an exporter reads the scene without editing it: what it
    // changes for a while and restores never reaches Main.
    async apart(fn) {
      flush();
      const was = state.applying;
      state.applying = true;
      try { return await fn(); } finally { state.applying = was; }
    },
    // The scene's compositing node group as plain data (compositor-tree.js reads it), null without one.
    compositingTree: () => mainView.compositingTree(),
    // The selected objects, whose geometry operators on the selection are given.
    selected: () => selection.nodes.filter((node) => objects.has(node)),
    objectOf: (node) => objects.get(node)?.ob ?? null,
    hasKeyframe: (node, frame) => objects.has(node) && blender.hasKeyframe(objects.get(node).ob, frame),
    // The name of an object's data (its Mesh's, Curve's...), or null.
    dataName: (node) => { const data = objects.has(node) && blender.data(objects.get(node).ob); return data ? blender.name(data) : null; },
    // A Blender camera's field of view as Blender frames an image of the size with it (its sensor fit, lens and sensor in
    // Main); a Babylon camera's is its own.
    // A Blender camera's depth of field (bmesh-wasm.js cameraDof), or null.
    cameraDof: (camera) => { const ob = blenderCameraOf(camera); return ob ? blender.cameraDof(ob) : null; },
    // A Blender camera's frame of an image of that size (its field of view along the side it fits, and its Shift), or null.
    cameraFrame(camera, { width, height }) {
      const ob = blenderCameraOf(camera);
      return ob ? blender.cameraViewFov(ob, width, height) : null;
    },
    fitCamera(camera, size) {
      const frame = api.cameraFrame(camera, size);
      if (!frame) return;
      setProjection(camera, blender.data(blenderCameraOf(camera)));
      setOutputFrame(camera, frame);
      setLens(camera, frame, frame.shift);
      setOrthoView(camera, null);
    },
    // Camera view as Blender draws it in a 3D View's window region (`view`: its Area.camera(), at the view's camera zoom
    // and offset; `region`: its size in pixels): the region's view plane, the camera's frame in it as parts of the
    // region from its top left (ED_view3d_calc_camera_border), and the camera's passepartout; null for a Babylon camera.
    viewCamera(camera, output, view, region) {
      const ob = blenderCameraOf(camera);
      if (!ob) return null;
      const data = blender.data(ob);
      setProjection(camera, data);
      setOutputFrame(camera, blender.cameraViewFov(ob, output.width, output.height));
      setLens(camera, view, view.shift);
      setOrthoView(camera, camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? view.half : null);
      const [xmin, ymin, xmax, ymax] = view.border;
      return { x: xmin / region.width, y: 1 - ymax / region.height, width: (xmax - xmin) / region.width, height: (ymax - ymin) / region.height,
        passepartout: dnaGet('Camera', data, 'show_passepartout') ? dnaGet('Camera', data, 'passepartout_alpha') : 0 };
    },
    nodeOf,
    materialOf: (material) => materials.get(material)?.ma ?? null,
    // The Babylon material drawing a Main Material, and a Material's or World's node tree as plain data (main-view.js).
    materialFor: (ma) => [...materials].find(([, record]) => record.ma === ma)?.[0] ?? null,
    shadingTree: (id) => mainView.nodeTreeOf(id),
    // Whether a material is drawn from its nodes in Main, for the Shader Editor to edit them there, and its node material
    // where it is a PBR one so far (main-view.js).
    drawsNodes: (material) => mainView.drawsNodes(material),
    useNodes: (material) => { flush(); return mainView.useNodes(material); },
    remakeMaterial: (material) => mainView.remakeMaterial(material),
    shadeCopy: (copy, ma) => mainView.shadeCopy(copy, ma),
    entryOf,
    // A change Babylon makes that no hook sees (a slice's state): the next flush writes everything.
    changed: () => changed(null),
    debug: false,
    // Values written into Main so far, to tell that writing back does not echo.
    writes: 0,
    // fn(updates) after each evaluation that updated IDs, once they are drawn (editors showing evaluated data: the
    // Spreadsheet), `updates` the recalc flags by ID; returns the unsubscriber.
    onEvaluated(fn) {
      evaluatedListeners.add(fn);
      return () => evaluatedListeners.delete(fn);
    },
    // Stops drawing into the scene (a sync that only read a file into it).
    // Done with (a file read for another sync): its hooks stop and nothing it saw reaches Main again.
    dispose() {
      mainView.dispose();
      for (const entry of objects.values()) entry.unwatch();
      dirty.clear();
      state.applying = true;
    },
  };
  const evaluatedListeners = new Set();
  // Its hooks: what Bylonder's editors write on it reaches Main (Babylon's objects and those Main's view adopted alike).
  const watch = (entry) => watchObject(entry.node, () => changed(entry));
  const state = {
    rna, world, selection, blender, ids, objects, materials, worlds, animationData, applying: false, watch,
    sceneRecords, readCollections, relations, nodeOf, forget, evaluate, evaluated: (updates) => evaluatedListeners.forEach((fn) => fn(updates)),
  };
  const mainView = createMainView(state);
  api.modifiers = createMainModifiers(api);
  // Before the adoption: a read file's compositor reads Main's compositing node group through it.
  world.mainSync = api;
  // Objects Main already holds (a project's .blend, a file the project's code opened) are the ones of their ids, with
  // Main's selection; then a read file's scene settings and collections.
  const { nodes, revived } = mainView.adopt();
  world.objects.push(...nodes);
  const adopted = [...nodes, ...revived], baseOf = (node) => blender.base(objects.get(node).ob);
  const selected = adopted.filter((node) => baseOf(node)?.selected), active = adopted.find((node) => baseOf(node)?.active);
  // Main's selection and active object (view_layer.objects.active, selected or not), drawn: nothing to write back.
  state.applying = true;
  if (selected.length) selection?.replace(selected);
  if (active) selection?.setActive(active);
  state.applying = false;
  if (ids.read && world.collections) {
    mainView.adoptScene();
    // A read file's scene without a World renders black behind its objects, as Blender's does, not the page's own.
    if (!blender.world && world.worlds?.active()?.home === 'BABYLON') world.worlds.unlink();
    ids.read = false;
  }
  // Evaluated from the start, as Blender's window evaluates Main after each event, and what Main already holds drawn; the
  // scene's settings are the page's until a read file's are adopted.
  blender.evaluate();
  mainView.drawEvaluated({ scene: false });
  world.mainSync = api;
  return api;
}
