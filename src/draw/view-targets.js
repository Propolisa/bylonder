// The per-view EEVEE data path, EEVEE's G-buffer the Babylon way: with EEVEE Parity on, a view whose screen passes read
// surface data draws its own pass into several targets at once, in Babylon's pre-pass layout (Constants.PREPASS_*),
// and those passes read them. Materials keep shading forward; they also write what the layout asks, as Babylon's
// StandardMaterial and PBRMaterial do through their pre-pass support and Bylonder's materials through their output
// (shader-nodes.js). Babylon's PrePassRenderer is not used: it is one scene-wide switch, and views of different shading
// share one scene. Per view instead: the layout is a geometry rendering configuration of the camera's render pass
// (MaterialHelperGeometryRendering, as Babylon's Frame Graph keys it), and the targets are the input of the camera's
// first post-process.
// Other materials (ShaderMaterial, other node materials, plugins) draw their color only. A screen pass compares a
// pixel's DEPTH target with the view's depth texture and leaves pixels they disagree on untouched.
// A device with fewer draw buffers than the layout drops targets from the end of TARGETS first (WebGL 2 has at least 4).
import { Constants, MaterialHelperGeometryRendering, MultiRenderTarget, NodeMaterial } from '@babylonjs/core';

const T = Constants;
// Bylonder's own targets, which Babylon's materials know nothing of: each surface's object id and its encoded view
// normal (Workbench's object_id_tx and normal_tx), which Solid's materials write.
export const OBJECT_ID_TEXTURE_TYPE = 1000, WORKBENCH_NORMAL_TEXTURE_TYPE = 1001;
// By importance: the color first, then what more passes read.
export const TARGETS = [T.PREPASS_COLOR_TEXTURE_TYPE, T.PREPASS_DEPTH_TEXTURE_TYPE, T.PREPASS_IRRADIANCE_TEXTURE_TYPE, T.PREPASS_ALBEDO_TEXTURE_TYPE, OBJECT_ID_TEXTURE_TYPE,
  WORKBENCH_NORMAL_TEXTURE_TYPE];
const DEFINES = {
  [T.PREPASS_COLOR_TEXTURE_TYPE]: 'PREPASS_COLOR', [T.PREPASS_DEPTH_TEXTURE_TYPE]: 'PREPASS_DEPTH',
  [T.PREPASS_IRRADIANCE_TEXTURE_TYPE]: 'PREPASS_IRRADIANCE', [T.PREPASS_ALBEDO_TEXTURE_TYPE]: 'PREPASS_ALBEDO',
  [OBJECT_ID_TEXTURE_TYPE]: 'PREPASS_OBJECT_ID', [WORKBENCH_NORMAL_TEXTURE_TYPE]: 'PREPASS_WORKBENCH_NORMAL',
};
// What a target holds where nothing drew: no irradiance and "nothing to scatter" (alpha 1, Babylon's subsurface test).
const CLEAR = { r: 0, g: 0, b: 0, a: 1 };
// View depth and object ids in one float channel, where the device renders to float; the others in half float.
const FORMATS = { [T.PREPASS_DEPTH_TEXTURE_TYPE]: T.TEXTUREFORMAT_R, [OBJECT_ID_TEXTURE_TYPE]: T.TEXTUREFORMAT_R };
const FLOAT_TARGETS = new Set([T.PREPASS_DEPTH_TEXTURE_TYPE, OBJECT_ID_TEXTURE_TYPE]);
const typeOf = (engine, type) => (FLOAT_TARGETS.has(type) && engine.getCaps().textureFloatRender ? T.TEXTURETYPE_FLOAT : T.TEXTURETYPE_HALF_FLOAT);

// Babylon's geometry rendering knows the geometry targets; the color is the view's own, at attachment 0.
const descriptions = MaterialHelperGeometryRendering.GeometryTextureDescriptions;
if (!descriptions.some((d) => d.type === T.PREPASS_COLOR_TEXTURE_TYPE)) {
  descriptions.push({ type: T.PREPASS_COLOR_TEXTURE_TYPE, name: 'Color', clearType: 0, define: 'PREPASS_COLOR', defineIndex: 'PREPASS_COLOR_INDEX' });
}

const STATE = Symbol('viewTargets');
const stateOf = (scene) => (scene[STATE] ??= createState(scene));

/** The targets the layout keeps on this device, in attachment order. */
export const layoutFor = (types, maxDrawBuffers) => TARGETS.filter((type) => types.has(type)).slice(0, maxDrawBuffers);

// A draw writes every target when its effect does and its material is one that fills them: Babylon's own pre-pass
// materials and Bylonder's (blenderViewTargets); blended surfaces and other node materials draw their color only.
const writesTargets = (effect, mesh, material) => effect._multiTarget && !!material
  && (!(material instanceof NodeMaterial) || material.blenderViewTargets) && !material.needAlphaBlendingForMesh(mesh);

function createState(scene) {
  const engine = scene.getEngine(), views = new Map(); // camera -> view
  const current = () => views.get(scene.activeCamera);
  const drawing = (view) => view && engine._currentRenderTarget === view.mrt.renderTarget;
  // Each draw of the view's pass binds what it writes, as Babylon's pre-pass renderer does.
  scene._beforeRenderingMeshStage.registerStep(90, null, (mesh, subMesh, batch, effect) => {
    const view = current();
    if (!effect || !drawing(view)) return;
    engine.bindAttachments(writesTargets(effect, mesh, subMesh.getMaterial()) ? view.all : view.color);
  });
  scene._afterRenderingMeshStage.registerStep(90, null, () => { const view = current(); if (drawing(view)) engine.bindAttachments(view.color); });
  // After the post-process cleared the view's targets to its background: the others to theirs, then the color alone.
  scene.onBeforeDrawPhaseObservable.add(() => {
    const view = current();
    if (!drawing(view)) return;
    engine.bindAttachments(view.others);
    engine.clear(CLEAR, true, false, false);
    engine.bindAttachments(view.color);
  });
  // The targets as large as the view's post-processes draw (whole textures), the input of its first.
  scene.onBeforeCameraRenderObservable.add((camera) => {
    const view = views.get(camera);
    if (!view) return;
    const width = engine.getRenderWidth(true), height = engine.getRenderHeight(true), size = view.mrt.getSize();
    if (size.width !== width || size.height !== height) view.mrt.resize({ width, height });
    const first = camera._postProcesses.find(Boolean);
    if (first !== view.first) { if (view.first) view.first.inputTexture = null; view.first = first; }
    if (first && first.inputTexture !== view.mrt.renderTarget) first.inputTexture = view.mrt.renderTarget;
  });
  return { views };
}

/** The layout materials write in a render pass (attachment order), or none: their draws of it build again. */
export function configurePass(scene, renderPassId, layout) {
  if (layout) {
    const configuration = MaterialHelperGeometryRendering.CreateConfiguration(renderPassId);
    layout.forEach((type, index) => { configuration.defines[`${DEFINES[type]}_INDEX`] = index; });
  } else MaterialHelperGeometryRendering.DeleteConfiguration(renderPassId);
  MaterialHelperGeometryRendering.MarkAsDirty(renderPassId, scene.meshes);
}

function createView(scene, camera, types) {
  const engine = scene.getEngine(), caps = engine.getCaps(), layout = layoutFor(types, caps.drawBuffersExtension ? caps.maxDrawBuffers ?? 4 : 1);
  const mrt = new MultiRenderTarget(`__viewTargets:${camera.uniqueId}`, { width: engine.getRenderWidth(true), height: engine.getRenderHeight(true) }, layout.length, scene, {
    types: layout.map((type) => typeOf(engine, type)), formats: layout.map((type) => FORMATS[type] ?? T.TEXTUREFORMAT_RGBA),
    samplingModes: layout.map(() => T.TEXTURE_NEAREST_SAMPLINGMODE), generateDepthTexture: true, generateStencilBuffer: true,
    depthTextureFormat: T.TEXTUREFORMAT_DEPTH24_STENCIL8, doNotChangeAspectRatio: true,
  });
  mrt.ignoreCameraViewport = true;
  configurePass(scene, camera.renderPassId, layout);
  const bits = (keep) => engine.buildTextureLayout(layout.map((type, index) => keep(index)));
  return { layout, mrt, first: null, all: bits(() => true), color: bits((i) => i === 0), others: bits((i) => i > 0) };
}

function dropView(scene, camera, view) {
  if (view.first) view.first.inputTexture = null;
  configurePass(scene, camera.renderPassId, null);
  view.mrt.dispose();
}

/**
 * The camera's view draws into targets of these types (TARGETS) beside its color, or none (an empty set): set by the
 * screen passes that read them, each time what they need changes. Returns the view's targets: `texture(type)`, the
 * view's `depth` texture, or null.
 */
export function setViewTargets(camera, types) {
  const scene = camera.getScene(), { views } = stateOf(scene), view = views.get(camera);
  const wanted = new Set([T.PREPASS_COLOR_TEXTURE_TYPE, ...types]);
  if (view && wanted.size === view.wanted.size && [...wanted].every((type) => view.wanted.has(type))) return view.targets;
  if (view) { dropView(scene, camera, view); views.delete(camera); }
  if (wanted.size === 1) return null;
  const made = Object.assign(createView(scene, camera, wanted), { wanted });
  made.targets = {
    texture: (type) => { const index = made.layout.indexOf(type); return index < 0 ? null : made.mrt.textures[index]; },
    get depth() { return made.mrt.depthTexture; },
    // The targets as a render target, and the color alone bound for drawing (a pass over the view's color).
    get renderTarget() { return made.mrt.renderTarget; },
    bindColor: () => camera.getScene().getEngine().bindAttachments(made.color),
  };
  views.set(camera, made);
  return made.targets;
}

/** The camera's targets, or null. */
export const viewTargets = (camera) => stateOf(camera.getScene()).views.get(camera)?.targets ?? null;
