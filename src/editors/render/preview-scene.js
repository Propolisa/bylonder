// Blender's preview scene (render_preview.cc, preview.blend) drawn by Babylon on the app's engine: its shapes, floor,
// area lights and camera, read by Blender's reader into the module (render-api.cc preview_main_read) and evaluated for
// rendering there, so the sphere and cube are subdivided as Blender renders them. The scene is apart from the views'
// (its own lights and world), on the same engine, so the shaders it compiles and the textures it reads are shared.
// What a preview shows is set as preview_prepare_scene sets it: the collection of the material's Preview Render Type,
// the material on the objects whose names start with "p", the floor hidden for icons, and a world of its own.
import { BaseTexture, Color4, FreeCamera, HDRFiltering, Mesh, Scene, Texture, Vector3 } from '@babylonjs/core';
import { previewMain } from '../../bmesh/bmesh-wasm.js';
import { PREVIEW_BLEND } from '../../bmesh/datafiles.js';
import { ID_GR, ID_OB } from '../../blenkernel/main-evaluated.js';
import { babylonMatrix } from '../../io_scene_babylon/runtime/axes.js';
import { mesh_batch_cache_vertex_data } from '../../draw/mesh-batch-cache.js';
import { nodeMaterialFromTree } from '../../nodes/blender/shader-nodes.js';
import { createLight } from '../../blenkernel/light/light-home.js';
import { lightFields } from '../../blenkernel/light/light-fields.js';
import { setEvaluatedMatrix } from '../../runtime/object-transform.js';
import { readyInPasses } from '../../draw/world-nodes.js';
import { uprightProbe } from '../../overrides/babylon/world-probe.js';
import { uniformHarmonics } from '../../overrides/babylon/cube-harmonics.js';
import { idStruct } from '../../python/bpy_rna.js';

// ED_preview_collection_name: the collection each Preview Render Type (Material.preview_render_type) shows.
export const PREVIEW_COLLECTIONS = { FLAT: 'Flat', SPHERE: 'Sphere', CUBE: 'Cube', HAIR: 'Hair', SHADERBALL: 'Shader Ball', CLOTH: 'Cloth',
  FLUID: 'Fluid', LAMP: 'Lamp', SKY: 'Sky' };
// ED_preview_prepare_world_simple's colors: a dark world for a material's panel preview, none for a light's.
export const SIMPLE_WORLD = { MATERIAL: [0.05, 0.05, 0.05], LIGHT: [0, 0, 0] };

const plain = (value) => (value && typeof value === 'object' && Symbol.iterator in value ? Array.from(value) : value);
const lightSettings = (la) => Object.fromEntries(lightFields(idStruct(la).type).map((name) => [name, plain(idStruct(la)[name])]));

// The preview scene, once preview.blend is read. `shadingTree(id)`: a Material's node tree as plain data
// (main-view.js nodeTreeOf), which its objects' own materials (the floor's checker, the shader ball's base) build from.
export async function loadPreviewScene(engine, { shadingTree }) {
  previewMain.read(new Uint8Array(await (await fetch(PREVIEW_BLEND)).arrayBuffer()));
  const scene = new Scene(engine, { virtual: true });
  // Drawn, never pointed at: no input of its own on the views' canvas.
  scene.detachControl();
  scene.clearColor = new Color4(0, 0, 0, 0);
  scene.metadata = { ...scene.metadata, preview: true };
  const own = new Map();
  let probe = null;
  const ownMaterial = (ma) => {
    if (!own.has(ma)) {
      const tree = shadingTree(ma);
      own.set(ma, tree ? nodeMaterialFromTree(`__preview ${idStruct(ma).name}`, scene, tree).material : null);
    }
    return own.get(ma);
  };

  // Every object in the collection it shows, and its own collections' (Env's floor and lights are in each).
  const collections = new Map(previewMain.ids(ID_GR).map((gr) => [idStruct(gr).name, new Set([...idStruct(gr).all_objects].map((ob) => ob.name))]));
  const objects = previewMain.ids(ID_OB).map((ob) => {
    const rna = idStruct(ob), evaluated = previewMain.matrix(ob);
    if (!evaluated) return null;
    const matrix = babylonMatrix(evaluated), entry = { name: rna.name, type: rna.type, matrix, previewed: rna.name.startsWith('p'), floor: rna.name.includes('Floor') };
    if (rna.type === 'MESH') {
      const mesh = previewMain.mesh(ob);
      if (!mesh) return null;
      const node = new Mesh(`__preview ${rna.name}`, scene);
      mesh_batch_cache_vertex_data(mesh).applyToMesh(node);
      node.freezeWorldMatrix(matrix);
      const ma = rna.material_slots[0]?.material;
      entry.own = ma ? ownMaterial(ma.as_pointer()) : null;
      node.material = entry.own;
      entry.node = node;
    } else if (rna.type === 'LIGHT') {
      entry.data = rna.data.as_pointer();
      entry.node = createLight(`__preview ${rna.name}`, rna.data.type, lightSettings(entry.data), scene);
      setEvaluatedMatrix(entry.node, matrix);
    } else if (rna.type === 'LIGHT_PROBE' && rna.data.type === 'SPHERE') {
      probe = previewProbe(scene, matrix.getTranslation());
      return null;
    } else if (rna.type === 'CAMERA') {
      const camera = new FreeCamera('__previewCamera', Vector3.Zero(), scene), data = rna.data;
      // Its sensor fitted to the larger side (AUTO), as shader_preview_render narrows its lens for a wide preview.
      Object.assign(camera, { fov: 2 * Math.atan(data.sensor_width / 2 / data.lens), minZ: data.clip_start, maxZ: data.clip_end });
      setEvaluatedMatrix(camera, matrix);
      scene.activeCamera = camera;
      return null;
    } else return null;
    entry.node.setEnabled(false);
    return entry;
  }).filter(Boolean);
  probe ??= previewProbe(scene, Vector3.Zero());

  return {
    scene,
    camera: scene.activeCamera,
    // blender-port: editors/render/render_preview.cc preview_prepare_scene and ED_preview_set_visibility: shows the
    // collection of `type` (PREVIEW_COLLECTIONS), `material` on its previewed objects, the floor unless `icon`, a world
    // of `world` color (or the `environment` given, the scene's world), and for a light's preview the light's settings
    // on the preview lamp.
    show({ type, material = null, icon = false, world = [0, 0, 0], environment = null, light = null }) {
      const shown = collections.get(PREVIEW_COLLECTIONS[type]) ?? new Set();
      for (const entry of objects) {
        const on = shown.has(entry.name) && !(icon && entry.floor);
        entry.node.setEnabled(on);
        if (!on) continue;
        if (entry.type === 'MESH') entry.node.material = entry.previewed && material ? material : entry.own;
        if (entry.type === 'LIGHT' && entry.previewed && light) createLightSettings(entry, light, scene);
      }
      probe.set(objects.filter((entry) => entry.type === 'MESH' && entry.floor && entry.node.isEnabled()).map((entry) => entry.node), world, environment);
    },
    // Whether what lights the shown objects is ready: the probe baked (it bakes once its meshes' shaders are).
    ready: () => probe.ready(),
    dispose() { probe.dispose(); scene.dispose(); },
  };
}

// The preview lamp takes the previewed light's type and settings (preview_prepare_scene's lampcopy).
function createLightSettings(entry, light, scene) {
  if (entry.lightKey === light.key) return;
  entry.node.dispose();
  entry.node = createLight('__preview lamp', light.type, light.settings, scene);
  setEvaluatedMatrix(entry.node, entry.matrix);
  entry.lightKey = light.key;
}

// The preview's sphere light probe (preview.blend's "Light Probe"), as EEVEE's preview bakes it: the world and the
// floor it sees drawn into a cube, filtered for the roughness of the surfaces that reflect it (Babylon's GGX
// filtering, as world-babylon.js bakes a world's nodes). It lights them specularly only: their diffuse light is the
// world's (eevee_lightprobe.bsl.hh LightprobeRenderData::eval takes it from the volume probes, here the world alone).
// Baked again when what it sees changes; the scene's own world (`environment`) in its place where a preview is lit by it.
function previewProbe(scene, position) {
  let key = '', state = null;
  const texture = Object.assign(new BaseTexture(scene), { name: '__previewProbe', isCube: true, gammaSpace: false, coordinatesMode: Texture.CUBIC_MODE });
  const drop = () => { state?.probe.dispose(); state = null; };
  return {
    set(meshes, world, environment) {
      const next = environment ? `scene ${environment.uniqueId}` : `${meshes.map((mesh) => mesh.uniqueId)}|${world}`;
      if (next === key) return;
      key = next;
      drop();
      // One texture for every bake, so what the materials took (their reflection and refraction) is the probe's; none
      // before the first.
      scene.environmentTexture = environment ?? (texture.getInternalTexture() ? texture : null);
      if (environment) return;
      const probe = uprightProbe('__previewProbe', 128, scene);
      probe.position.copyFrom(position);
      probe.renderList.push(...meshes);
      probe.cubeTexture.clearColor = new Color4(...world, 1);
      state = { probe, meshes, world, baked: false, baking: false };
    },
    ready() {
      if (!state || state.baked) return true;
      if (state.baking || !state.meshes.every((mesh) => readyInPasses(state.probe.cubeTexture, mesh))) return false;
      state.baking = true;
      bake(state).catch((error) => console.error(error));
      return false;
    },
    dispose() { drop(); texture.dispose(); },
  };
  async function bake(baking) {
    const drawn = baking.probe.cubeTexture, camera = scene.activeCamera;
    drawn.render();
    scene.activeCamera = camera;
    await new HDRFiltering(scene.getEngine()).prefilter(drawn);
    if (state !== baking) return;
    const filtered = drawn.getInternalTexture();
    filtered.incrementReferences();
    texture._texture?.dispose();
    Object.assign(texture, { _texture: filtered, lodGenerationScale: drawn.lodGenerationScale, lodGenerationOffset: drawn.lodGenerationOffset, _prefiltered: true });
    texture.sphericalPolynomial = uniformHarmonics(baking.world);
    scene.environmentTexture = texture;
    baking.baked = true;
  }
}
