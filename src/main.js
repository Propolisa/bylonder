import './workspace/site-storage.js';
import { nextTick } from "vue";
import { preloadIcons } from "./editors/interface/icon.js";
import { mountNodeEditor, treeTypes } from './editors/space_node/node-editor.js';
import { crossingLosses } from "./blenkernel/light/light-home.js";
import { report, subscribeReports } from "./windowmanager/wm-reports.js";
import { catchErrors } from "./windowmanager/wm-errors.js";
import { loadCycles, sceneEngine } from "./render/cycles.js";
import { registerCyclesPreferences } from "./render/cycles-panels.js";
import { syncLightDirections } from "./runtime/object-transform.js";
import { appObserver, projectObserving } from "./runtime/app-observers.js";
import { createCompositorBackdrop } from './editors/space_node/compositor-backdrop.js';
import { createNodeContexts } from './editors/space_node/contexts.js';
import { registerObjects } from './blenkernel/animation/bindings.js';
import { mountRuntimeLayout } from "./editors/screen/runtime.js";
import { mountEditors } from "./editors/screen/editors.js";
import { applyRenderSettings, sizeToCanvas } from "./workspace/render-settings.js";
import { createEngine, rememberBackend } from "./render/gpu-engine.js";
import { rememberThreads } from "./port/wasm-threads.js";
import { createPipelineWarmup } from "./draw/pipeline-warmup.js";
import { createObjectCommands } from "./editors/object/commands";
import { createAddMesh } from "./editors/object/add-mesh";
import { createHud } from "./editors/interface/hud.js";
import { createOutliner } from "./editors/space_outliner/space-outliner.js";
import { visible, deleted } from "./editors/object/identity";
import { view_3d as theme } from "./editors/interface/userdef-default-theme.js";
import { originColor } from "./draw/overlay-origin.js";
import { createWorkbench } from "./draw/workbench.js";
import { windowCapture } from "./windowmanager/mouse-capture";
import { createEventSystem } from "./windowmanager/wm-event-system.js";
import { createView3DWindow } from "./editors/space_view3d/view3d-window.js";
import { RGN_TYPE_TOOLS } from "./windowmanager/wm-window.js";
import { onBack, exposeBack } from "./windowmanager/wm-back.js";
import * as BABYLON from "@babylonjs/core";
import "./style.css";
import "./theme.css";
import "./editors/space_view3d/viewport.css";
import { createViewportOverlays, createViewportStatus } from "./editors/space_view3d/viewport-ui.js";
import { createViews } from "./editors/space_view3d/views.js";
import { rememberLowLatency } from "./render/low-latency.js";
import { createView3D } from "./editors/space_view3d/view3d.js";
import { shadingState } from "./editors/space_view3d/view3d-regions.js";
import "@babylonjs/core/Debug/debugLayer";

import { createEditor } from "./editors/object/editor";
import { createHistory, restoreChannels } from "./editors/undo/storage";
import { createExportEditor } from "./editors/space_export/export-view.js";
import { projectState } from "./runtime/project-state.js";
import { createWorld } from "./runtime/world.js";
import { createRenderHost } from "./editors/render/host.js";
import { outputSize, renderDefaults } from "./blenkernel/scene/render.js";
import { timeDefaults, frameRate } from "./blenkernel/scene/time.js";
import { createSceneFrames } from "./sequencer/scene-frames.js";
import { createSceneAudio, renderSceneAudio } from "./sequencer/scene-audio.js";
import { createLiveRender } from "./render/live.js";
import { createShaderCompile } from "./draw/shader-compile.js";
import { strips } from "./sequencer/sequence-editor.js";
import { hash } from "./workspace/opfs.js";
import { createSequencerAdapter } from "./sequencer/sequencer-kubeezcut.js";
import { mountSequencerEditor, mountMediaPool } from "./editors/space_sequencer/editor.js";
import { offerSequencerSetup } from "./editors/space_sequencer/setup.js";
import { createUI } from "./editors/interface/ui";
import { createKeymap } from "./windowmanager/input/keymap.js";
import { createMeshEditMode } from "./editors/mesh/editmesh-mode.js";
import { createEditModes } from "./editors/object/edit-modes.js";
import { createEditCurve } from "./editors/curve/editcurve.js";
import { createCurveObjects } from "./editors/curve/curve-objects.js";
import { registerObjectOperators, runBlenderOperator } from "./editors/object/object-operators.js";
import { volumeProbeCaches } from "./draw/light-probes.js";
import { lightProbesSettled, registerLightProbeOperators } from "./draw/light-probe-operators.js";
import { createMainModes } from "./editors/object/main-modes.js";
import { createMainEditOverlay } from "./draw/overlay-main-edit.js";
import { registerAddOperators } from "./editors/object/add-operators.js";
import { openMenu } from "./editors/interface/menu.js";
import { createMainSync } from "./blenkernel/main-sync.js";
import { registerOperators, runOperator, invokeOperator, pollOperator, appendMenu, kw, inArea, contextArea } from "./windowmanager/wm-operators.js";
import "./windowmanager/wm-call-operators.js";
import { setOperatorScene } from "./windowmanager/blender-operators.js";
import { registerRuntimeTypes } from "./runtimes/runtimes.js";
import { registerEeveeParityTypes } from "./draw/eevee-parity-settings.js";
import { registerRenderExtensions } from "./draw/render-extension-settings.js";
import { registerExportSettings } from "./io_scene_babylon/export-settings.js";
import { registerBehaviorTypes } from "./editors/space_buttons/behaviors-panel.js";
import { registerBakeLightmaps } from "./render/bake-lightmaps.js";
import { registerCyclesGpuView } from "./render/cycles-gpu-view.js";
import { waitWhileMade } from "./overrides/webgpu/async-pipelines.js";
import { cancelJob } from "./windowmanager/wm-jobs.js";
import { blendNames } from "./editors/space_export/game-types.js";
import { repairBehaviors } from "./blenkernel/behaviors.js";
import { restorePreferences, readPreferences, onPreferencesChanged, preferencesChanged, preferences, inputPreferences, savedPreferences, savePreferences, exitPreferences } from "./windowmanager/wm-userdef.js";
import { touchKeyconfig } from "./windowmanager/input/wm-touch.js";
import { mountTouch, showScale, followPixelRatio } from "./editors/interface/touch.js";
import { applyTheme } from "./editors/interface/theme-tokens.js";
import { registerBylonderPreferences, bylonderPreferences } from "./workspace/preferences.js";
import { blenderOnly, followAddress, onBlenderOnly, showBlenderOnly } from "./windowmanager/blender-only.js";
import { loadKeyconfig, setKeyconfigPreferences } from "./windowmanager/wm-window.js";
import { registerUserprefOperators } from "./editors/space_userpref/userpref-operators.js";
import "./runtimes/armature.js";
import "./runtimes/image.js";
import "./runtimes/grease-pencil.js";
import "./runtimes/shape-keys.js";
import "./io_scene_babylon/lightmaps.js";
import { bylonderIcon } from "./python/bpy_icons.js";
import { keymapHandler, blenderKeys } from "./windowmanager/keyconfig.js";
import { refocusRegions } from "./overrides/browser/region-focus.js";
import { createToolSystem } from "./windowmanager/wm-toolsystem.js";
import { createView3DTools } from "./editors/space_view3d/view3d-tools.js";
import { tagRedraw } from "./draw/overlay-tool.js";
import { armaturePickDepth } from "./blenkernel/armature/armature.js";
import { regionView3D } from "./editors/space_view3d/view3d-project.js";
import { startGestureLasso } from "./windowmanager/wm-gesture-lasso.js";
import { startGestureCircle } from "./windowmanager/wm-gesture-circle.js";
import { lassoRegion, circleRegion } from "./editors/space_view3d/view3d-select.js";
import { createRNA } from "./makesrna/rna-bylonder.js";
import { createContext } from "./blenkernel/context.js";
import { exportScene } from "./io_scene_babylon/export.js";
import { compositorLosses } from "./io_scene_babylon/compositor-export.js";
import { exportDialog } from "./io_scene_babylon/export-dialog.js";
import { saveBlend } from "./windowmanager/wm-files.js";
import { startAutosave } from "./windowmanager/wm-autosave.js";
import { registerPlaceOperators } from "./windowmanager/wm-place-ops.js";
import { createTextFiles } from "./blenkernel/text-files.js";
import * as bpyRna from "./python/bpy_rna.js";
const { setContextPointer, pointerStruct, structFind } = bpyRna;
import * as shaderNodes from "./nodes/blender/shader-nodes.js";
import { seam } from "./coverage/seam.js";
import { blenderMain, blenderModule, workbenchObjectColor } from "./bmesh/bmesh-wasm.js";
import { files as moduleFiles } from "./port/wasm.js";
import { createTopbarArea } from "./editors/space_topbar/topbar-area.js";
import * as blenderAreas from "./windowmanager/wm-areas.js";
import * as imageTextures from "./imbuf/image-textures.js";
const { updateImageTextures, onImageTexturesChanged, imageTexture } = imageTextures;
import { setFileselectHost } from "./windowmanager/wm-fileselect.js";
import { unkeptLibraries } from "./blenkernel/libraries.js";
import { missingFiles } from "./blenkernel/bpath.js";
import "./editors/io/io-ops.js";
import { whenPythonStarts } from "./python/python.js";
import "./python/cpython-operators.js";
import { createPreviewRenderer } from "./editors/render/render-preview.js";
import { setPreviewRenderer } from "./editors/interface/preview-image.js";
import { bootStep } from "./boot-progress.js";
// Boot phases, as performance marks (the workspace marks its own).
performance.mark("bl:viewport-imported");
bootStep("Loading preferences and icons", 0.55);
await Promise.all([preloadIcons(), restorePreferences()]);
const viewportDock = mountRuntimeLayout();
// Back (wm-back.js) reaches the scene's window, and a maximized area goes back to the layout as Back to Previous does.
exposeBack();
onBack(() => !!viewportDock.focused && (viewportDock.maximize(viewportDock.focused), true));
const canvas = document.querySelector("#viewport");
let toastTimer;
const notify = (text) => {
  const el = document.querySelector("#toast");
  el.textContent = text;
  el.style.display = text ? "block" : "none";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.style.display = "none"), 2800);
};
const channel = new URLSearchParams(location.search).get("channel");
// viewport.html's startup reporter hands over to this window's own reporting.
removeEventListener("error", globalThis.startupError, true);
removeEventListener("unhandledrejection", globalThis.startupError);
const send = (type, payload) =>
  parent.postMessage({ channel, type, payload }, location.origin);
// The external files Main's data reads that the file system does not hold (blenkernel/bpath.js), for the app to find.
const reportMissingFiles = () => send("missing-files", missingFiles());
for (const level of ["log", "warn", "error"]) {
  const original = console[level];
  console[level] = (...args) => {
    original(...args);
    send("console", {
      level,
      text: args
        .map((a) => {
          try {
            return typeof a === "string" ? a : JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(" "),
    });
  };
}
BABYLON.Logger.OnNewCacheEntry = (entry) => {
  const text = entry.replace(/<br>/g, "\n").replace(/<[^>]+>/g, "").trim();
  if (text) send("console", { level: /color:\s*red/i.test(entry) ? "error" : /color:\s*(orange|yellow)/i.test(entry) ? "warn" : "log", text });
};
window.addEventListener("error", (e) =>
  send("console", {
    level: "error",
    text: e.message + " " + e.filename + ":" + e.lineno,
  }),
);
window.addEventListener("unhandledrejection", (e) =>
  send("console", {
    level: "error",
    text: String(e.reason?.stack || e.reason),
  }),
);
// Uncaught errors are ERROR reports in the Info log; every ERROR report shows in the app's error tray.
catchErrors(window, ({ message, ...about }) => { try { report("ERROR", message, about); } catch {} });
subscribeReports(({ type, message, stack, kind = "report", tray = true }) => { if (type === "ERROR" && tray) send("error", { kind, message, stack }); });
performance.mark("bl:viewport-input");
const input = await new Promise((resolve) => {
  window.addEventListener("message", function init(e) {
    if (
      e.source === parent &&
      e.origin === location.origin &&
      e.data.channel === channel &&
      e.data.type === "init"
    ) {
      window.removeEventListener("message", init);
      resolve(e.data.payload);
    }
  });
  send("ready", {});
});
// The workspace's screen, which the topbar's tabs choose.
viewportDock.setScreen(input.screen, input.workspace?.areas);
// The engine renders into a hidden working canvas; every 3D Viewport is an engine view (src/editors/space_view3d/views.js).
// User code gets the primary viewport's canvas, for camera.attachControl and input.
const workCanvas = Object.assign(document.createElement("canvas"), { className: "engine-working-canvas" });
workCanvas.setAttribute("aria-hidden", "true");
document.body.append(workCanvas);
bootStep("Starting the GPU", 0.62);
const engine = await createEngine(workCanvas, { stencil: true });
applyRenderSettings(engine);
sizeToCanvas(engine, canvas);
let changed = () => {};
let history, exportEditor;
const commit = () => history?.commit(), commitStep = (group) => history?.commit(undefined, group);
let views;
// The 3D Viewports among the engine views (the compositor backdrop is the other kind).
const viewports = () => views?.all.filter((view) => view.nav) || [];
// The Properties editor shows the data anew. The 3D Views' regions drawn from Blender's scripts draw again when Blender's
// listeners tag them (view3d-window.js), as Blender's do, or when what they show of the page changed: the active object
// and its mode.
let regionsShow = "", activeObject = () => null;
function refreshUI() {
  ui?.refresh();
  const active = activeObject(), shows = `${active?.uniqueId}:${active?.metadata?.wbMode}`;
  if (shows === regionsShow) return;
  regionsShow = shows;
  for (const view of viewports()) view.regions?.draw();
}
let built, sequenceEdit = () => input.animation?.sequenceEditor ?? null, preferencesRead;
const withPreferences = new Promise((resolve) => { preferencesRead = resolve; });
try {
  performance.mark("bl:world");
  bootStep("Building the scene", 0.7);
  built = await createWorld({ input, engine, canvas, hooks: {
    commit,
    changed: () => changed(),
    onAnimation: (data) => send("animation", { ...data, sequenceEditor: sequenceEdit() }),
    notify,
    // The scene's name belongs to the project's scene list, kept by the workspace.
    renameScene: (name) => send("rename-scene", name),
    // A .blend the code opened keeps workspaces and screens, which the workspace's tabs take on the first open when
    // Preferences > Save & Load > Load UI is on.
    fileWorkspaces: (ui) => withPreferences.then(() => preferences().filepaths.use_load_ui && send("file-workspaces", ui)),
    // Scene camera changed (Properties > Scene > Camera): views in camera view look through the new camera.
    setCamera(next, previous) {
      for (const view of viewports()) view.sceneCameraChanged(next, previous);
    },
  } });
} catch (error) {
  console.error(error);
  send("run-error", { message: String(error.stack || error) });
  throw error;
}
const { world, sdk, animation, scene, objects, documentState } = built;
const authored = () => built.authoredCamera;
// Theme wire color of an object (Resources::object_wire_theme_id): the active or selected color, else its type's.
const wireColor = (node, type = "wire") => node.metadata?.wbMode === "EDIT" ? theme.wire_edit : !editor?.selection.has(node) ? theme[type] : editor.selection.active === node ? theme.object_active : theme.object_selected;
// The meshes the view draws instances on (main-view.js drawInstances) of instancers that pass `instancer(node)`.
const instancesOf = (instancer) => scene.meshes.filter((mesh) => mesh.isVisible && mesh.metadata?.instancers?.some(instancer));
const overlays = createViewportOverlays(scene, {
  extras: {
    objects: () => world.objects,
    instances: () => world.mainSync?.cameraInstances() ?? [],
    color: wireColor,
    sceneCamera: authored,
    visible: (node) => (world.objects.includes(node) ? visible(node) && (world.collections?.status(node).visible ?? true) : node.isEnabled()),
    aspect: () => { const { width, height } = outputSize(world.renderSettings.state.render); return width / height; },
  },
  origins: { objects: () => world.objects, color: (node) => (editor && !deleted(node) ? originColor(node, { selected: editor.selection, active: editor.selection.active }) : null) },
  outlines: { outlined: () => [...(editor?.selection.outlined() ?? []), ...instancesOf((node) => editor.selection.has(node))],
    isActive: (node) => [node, ...(node.metadata?.instancers ?? [])].includes(editor.selection.active), isTransform: objectsMoving },
  armatures: {
    sync: () => world.mainSync, objects: () => world.objects,
    visible: (node) => visible(node) && (world.collections?.status(node).visible ?? true),
    selected: (node) => !!editor?.selection.has(node), active: (node) => editor?.selection.active === node,
    wake: () => views?.wake(),
  },
  relations: { sync: () => world.mainSync, wake: () => views?.wake() },
  view3dCursor: () => world.sceneSettings.state.cursor,
});
world.pickExtra = (x, y, camera, accept, scale) => overlays.extras.pick(x, y, camera, accept, scale);
// The armature whose bones a click at a view's pixel (x, y) hits nearest in Object Mode, with its depth: { node, depth },
// or null.
world.pickArmature = (view, x, y, accept) => {
  const region = regionView3D(view), k = view.scale ?? 1;
  return world.objects.filter((node) => node.metadata?.wbCreation?.armature && accept(node))
    .map((node) => ({ node, depth: armaturePickDepth(world.mainSync.blender.C, world.mainSync.objectOf(node), region, x / k, y / k) }))
    .filter(({ depth }) => depth !== null).sort((a, b) => a.depth - b.depth)[0] ?? null;
};
// Texture Paint and Solid's Texture color show the image painted: the canvas, or the active material's paint slot,
// which is its active Image Texture node outside Texture Paint (ED_object_get_active_image).
const paintTexture = (mesh) => {
  const ob = world.mainSync?.objectOf(mesh), { image_paint: paint } = bpyRna.contextStruct().tool_settings;
  const material = ob && bpyRna.idStruct(ob).active_material, active = material?.node_tree?.nodes.active;
  const image = paint.mode === "IMAGE" ? paint.canvas
    : material?.texture_paint_images[material.paint_active_slot] ?? (active?.bl_idname === "ShaderNodeTexImage" ? active.image : null);
  return image ? imageTexture(image, scene) : null;
};
// Instances take their selected instancer's wire color, as duplis take their instancer's base flags.
const objectColor = (mesh, random) => { const ob = world.mainSync?.objectOf(mesh); return ob ? workbenchObjectColor(ob, random) : null; };
world.workbench = createWorkbench(scene, { wireColor: (mesh) => wireColor(mesh.metadata?.drawOwner ?? mesh.metadata?.instancers?.find((node) => editor?.selection.has(node)) ?? mesh), paintTexture, objectColor });
// Views keep rendering while anything moves: playback, modal edits, a rendered view's film until it holds all its
// samples, the project's render loops and observers (any not the app's, app-observers.js), animations, particles,
// video; otherwise they stop until the next input or change.
const live = () =>
  animation.playing || !!editor?.modal || !world.renderSettings.converged() ||
  projectObserving(scene) || engine._activeRenderLoops.length > 1 ||
  scene.animatables.length > 0 || scene.particleSystems.some((p) => p.isStarted?.() && p.isAlive?.()) ||
  scene.textures.some((t) => t.video && !t.video.paused);
views = createViews({ engine, scene, live, settle: createPipelineWarmup(scene, () => bylonderPreferences()?.prepare_shaders !== false) });
onImageTexturesChanged(() => views.wake());
appObserver(syncLightDirections(scene));
world.views = views;
// Previews of materials, lights and worlds (the Preview panels, ID icons), drawn on the views' engine after their frame.
world.previews = createPreviewRenderer({ engine, world });
setPreviewRenderer(world.previews);
let creator;
const systems = sdk.systems;
// Main's scene as Blender's RNA reads it.
const mainScene = () => pointerStruct(structFind("Scene"), world.mainSync.blender.scene, world.mainSync.blender.scene);
// Render jobs and scene strips render from a snapshot of the scene as it is.
const liveSnapshot = () => ({ ...input, overrides: currentOverrides(), animation: animation.serialize() });
const renderHost = createRenderHost({
  world,
  live: createLiveRender({ world: () => built, engine, views: () => views, overlays, gizmos: (on) => { editor.gizmosShown = on; }, loop: () => renderScene,
    restored: () => { viewportCtx.shadingChanged(); for (const view of viewports()) view.sync(); } }),
  sceneAudio: (range, options) => renderSceneAudio(liveSnapshot(), { ...range, fps: frameRate(animation.time.state), ...options }),
  sequencer: { hasStrips: () => strips(world.sequenceEditor.state).length > 0, openCompositor: (range) => sequencerAdapter.openCompositor(range) },
  name: () => world.sceneSettings.state.name || "render",
});
// Handle for debugging and the browser tests, which run against the production build.
let topbarArea = null;
// Resolves once what the last input started is done (Blender's code and the views it changed, modifier evaluations,
// the views drawn to rest: a film holds all its samples), so a test acts next without polling or waiting. Nothing runs
// unless something awaits it.
const nextFrame = () => new Promise((done) => requestAnimationFrame(() => done()));
const settled = async () => {
  await world.modifiers.settled();
  await lightProbesSettled();
  await nextTick();
  await nextFrame();
  // Views kept busy (playback, a live render) settle after a while all the same.
  for (let frames = 0; !views.idle && frames < 600; frames++) await nextFrame();
  await world.modifiers.settled();
};
// Auto Save and quit.blend, kept by the page in the place's recovery area; the bytes move to it, not copied.
const recovery = startAutosave(world, (kind, bytes) => parent.postMessage({ channel, type: "recovery", payload: { kind, bytes } }, location.origin, [bytes.buffer]),
  { idleDelay: () => bylonderPreferences()?.auto_save_idle_delay ?? 5, compatible: () => !world.editMode?.active && [undefined, null, "TEXTURE_PAINT"].includes(world.mainModes?.mode()) });
window.__bylonder ={ world, renderHost, runOperator, settled, bylonderPreferences, dock: viewportDock, recovery,
  // Blender's invoke of an operator in this window, for the page's own (File > Open and Save As in the place).
  invokeBlender: (idname) => { world.mainSync.flush(); return world.mainSync.blender.invoke(idname, {}, {}); },
  // Files dropped on the app, [path, bytes] each, put side by side in the module's files; then each [path, idname] runs
  // its operator on it (an importer, with its default options).
  dropFiles(dropped, runs) {
    dropped.forEach(([path, bytes]) => moduleFiles.set(path, bytes));
    const sync = world.mainSync;
    for (const [path, idname] of runs) sync.run(() => sync.blender.run(idname, { filepath: path }));
    sync.view();
  },
  // The Export editor's Game mode's play mode, for tests.
  get game() { return exportEditor?.game ?? null; },
  get exports() { return exportEditor; },
  // The volume probes' baked caches, by object name.
  lightProbeCaches: (name) => volumeProbeCaches(world.scene, name),
  // The Preferences and the key configurations, for tests.
  userdef: { preferences, changed: preferencesChanged, save: savePreferences, keyconfigs: () => bpyRna.contextStruct(blenderMain().C).window_manager.keyconfigs },
  // The Top Bar's menus, laid out here for the app page's topbar.
  get topbar() { return (topbarArea ??= createTopbarArea(blenderMain(), world.mainSync)); },
  // What this window runs in the place of Blender's own, or adds (coverage/seam.js).
  seam, get editor() { return editor; }, get rna() { return blenderRNA; }, get views() { return views; }, get sequencer() { return sequencerAdapter; }, get history() { return history; }, get sceneFrames() { return sceneFrames; }, get sceneAudio() { return sceneAudio; }, get scenes() { return hostScenes(); },
  get mainScene() { return mainScene(); },
  // Modules of this window for tests (an import of the page's own would be a second instance).
  modules: { bpyRna, shaderNodes, imageTextures } };
const withStores = (scene) => ({ ...scene, stores: sdk.values(), ...documentState.capture({ save: true }) });
const currentOverrides = () => withStores(projectState(world));
// An edit of the scene: the page marks the file unsaved, Auto Save waits for edits to pause, and the scene's revision
// (cached scene frames) moves on. Edits are the user's: what the scene does as it opens, playback and an object being
// created are none.
let edits = 0, toldPage = 0, used = false;
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { used = true; }, { capture: true, passive: true });
changed = () => {
  if (!used || creator?.pending || animation.evaluating || animation.playing) return;
  edits++;
  sceneChanged({ edits });
  recovery.changed();
  if (performance.now() - toldPage > 500) { toldPage = performance.now(); send("changed"); }
};
window.addEventListener("message", (e) => {
  if (
    e.source !== parent ||
    e.origin !== location.origin ||
    e.data.channel !== channel
  )
    return;
  if (e.data.type === "reset-layout") viewportDock.reset();
  if (e.data.type === "ui-scale") setUiScale(e.data.payload);
  if (e.data.type === "address") followAddress();
  if (e.data.type === "invoke") runOperator(e.data.payload);
  // The app page's own errors, kept in the Info log; its tray shows them already.
  if (e.data.type === "error") report("ERROR", e.data.payload.message, { ...e.data.payload, tray: false });
  if (e.data.type === "view-layer") {
    const cols = world.collections, { op, id } = e.data.payload;
    ({ set: () => cols.setViewLayer(id), add: () => cols.createViewLayer(), remove: () => cols.removeViewLayer(cols.layer().id) })[op]?.();
  }
  if (e.data.type === "render-settings") applyRenderSettings(engine, e.data.payload);
  if (e.data.type === "job-cancel") cancelJob(e.data.payload.name);
  if (e.data.type === "export") {
    crossingLosses(world.objects, "BABYLON").forEach((loss) => report("WARNING", loss));
    compositorLosses(world).forEach((loss) => report("WARNING", loss));
    const { format, title } = e.data.payload;
    const failed = (error) => report("ERROR", `Export failed: ${error.message}`);
    // Live: the page in an Export area, with the dialog's options; else the files.
    const live = (options) => { const id = exportEditor.live(options); if (id) viewportDock.show(id); };
    const run = ({ destination, ...options }) => (destination === 'LIVE' ? live(options)
      : exportScene(world, { format, selected: editor.selection.nodes, ...options }).catch((error) => { failed(error); throw error; }));
    exportDialog(world, format, title, run).catch(failed);
  }
  if (e.data.type === "quit-blend") recovery.quit();
  if (e.data.type === "saved") recovery.saved();
  if (e.data.type === "save-blend") {
    crossingLosses(world.objects, "BLENDER").forEach((loss) => report("WARNING", loss));
    try { notify(`Saved .blend (${Math.ceil(saveBlend(world, e.data.payload?.name) / 1024)} KiB)`); } catch (error) { console.error(error); notify("Save failed: " + error.message); }
  }
  if (e.data.type === "render") ({ image: renderHost.renderImage, animation: renderHost.renderAnimation, view: renderHost.viewRender })[e.data.payload]?.();
  if (e.data.type === "snapshot") {
    const requestId = e.data.payload.requestId;
    if (creator?.pending || world.wm.modal) send("snapshot-result",{requestId,error:"Finish or cancel the active edit before sharing."});
    else send("snapshot-result",{requestId,state:currentOverrides(),animation:{...animation.serialize(),sequenceEditor:sequenceEdit()}});
  }
  // Another scene became active while this one stays loaded (Keep Scenes Loaded); it waits hidden.
  if (e.data.type === "suspend") animation.pause();
  if (e.data.type === "resume") { showBlenderOnly(e.data.payload); views.wake(); }
  if (e.data.type === "scene-name") world.sceneSettings.renamed(e.data.payload);
  // The workspace's screen, and its object mode where it changed, one Bylonder has, for an active object that has the
  // mode (ED_workspace_change); a project text file changed in the Code workspace.
  if (e.data.type === "screen") {
    const { screen, workspace, mode } = e.data.payload;
    setScreen(screen, workspace);
    world.mainSync.flush();
    const has = mode && (mode === "OBJECT" || world.mainModes.modes.includes(mode)) && world.mainSync.blender.enumItems("object.mode_set", "mode").some(([id]) => id === mode);
    if (has) runOperator("object.mode_set", { mode });
  }
  if (e.data.type === "text") { world.texts.load(e.data.payload.name, e.data.payload.content); exportEditor?.codeChanged(e.data.payload.name, e.data.payload.content); }
});
let ui;
let sceneChanged = () => {};
history = createHistory(world.objects, () => {
  exportEditor?.changed();
  changed();
  world.particles.refresh();
  registerObjects(animation, objects);
  world.modifiers.refresh();
  animation.changed();
  refreshUI();
}, {capture:()=>({animation:animation.serialize(),stores:sdk.values(),document:documentState.capture(),properties:Object.fromEntries([...animation.channels].filter(([,ch])=>!ch.transform&&ch.available()).map(([ref,ch])=>[ref,ch.get()]))}),restore:data=>{
  registerObjects(animation, objects);
  for(const system of systems)for(const [key,value] of Object.entries(data?.stores?.[system.id]||{}))system.store.set(key,value);
  documentState.apply(data?.document);
  restoreChannels(animation.channels,data?.properties);
  world.modifiers.refresh();
  if(data)animation.restore(data.animation);
},beforeCommit:()=>{animation.captureEdits();},main:()=>world.mainSync});
animation.setCommit(()=>history.commit());
const capture = windowCapture(notify);
// Whether a key is another editor's: Blender gives keys to the area under the pointer, so none of them reaches the 3D
// View but those of an operator running modally.
const overOtherEditor = (native) => !!native?.type?.startsWith("key") && !world.wm.modal &&
  (!!native.target.closest?.("[data-blender=PREFERENCES_WINDOW]") || (!!viewportDock.hovered && !viewports().some(({ id }) => id === viewportDock.hovered)));
// Blender's window takes the 3D Views' input in Object Mode and mesh Edit Mode (made once Main is, below).
let view3dWindow = null;
// The editors that are Blender's own (editors/screen/blender-area.js) take theirs.
const blenderWindow = {
  takes: (native, view) => blenderAreas.takes(native) || (!overOtherEditor(native) && !!view3dWindow?.takes(native, view)),
  // A left press on a transform gizmo is the page's (view3d-gizmo-xform.js), but with Alt, which its keymap leaves out.
  yields: (native, view) => !!view && native.button === 0 && !native.altKey && !world.wm.modal && !blenderAreas.takes(native) &&
    tools.grabs({ view, type: "leftmouse", value: "PRESS", x: native.clientX, y: native.clientY }),
  send: (kind, data, strings, view, native) => (blenderAreas.takes(native) ? blenderAreas.send(native, kind, data, strings) : view3dWindow.send(kind, data, strings, view)),
  pressHandled: () => blenderAreas.blenderWindow().pressHandled(),
  keeps: (native) => blenderAreas.keeps(native),
};
// Touch first: a finger's events reach the event system only as the mouse's (docs/mobile.md Input model).
const disposeTouch = mountTouch(window, { scale: { get: () => preferences().view.ui_scale, preview: (value) => showScale([document, parent.document], value), commit: (value) => setUiScale(value) },
  hint: notify, keys: (native, value) => world.wm.key(native, value), modal: () => world.wm?.modal?.modalKeymap ?? (world.wm?.modal?.blender && view3dWindow?.modalKeymap()) ?? null,
  mode: () => ({ EDIT_MESH: "EDIT", SCULPT: "SCULPT", POSE: "POSE" })[contextMode()] ?? "OBJECT" });
world.wm = createEventSystem({ layers: () => keyLayers(), viewAt: (e) => viewAt(e), accepts: (e) => acceptsKey(e), hover: (e) => tools.hover(e), blender: blenderWindow, input: inputPreferences });
const editor = createEditor(
  world,
  views,
  history,
  () => { refreshUI(); views.wake(); },
  capture,
);
activeObject = () => editor.selection.active;
const activeView = () => views.input;
// Object actions and menus act on the 3D Viewport under the pointer, as in Blender.
const commands = createObjectCommands(world, editor, history, () =>
  refreshUI(),
);
// The HUD region's Adjust Last Operation panel, for Add and Edit Mode operators.
world.hud = createHud(document.querySelector("#redo-panel"));
creator = createAddMesh(
  world,
  editor,
  history,
  commands,
  sdk.meshToolConfig,
  notify,
);
commands.setBefore(() => creator.finish());
world.curves = createCurveObjects(world);
const editModeOptions = { world, editor, views, history, notify, changed: () => { refreshUI(); tagRedraw(); views.wake(); } };
const editCurve = createEditCurve({ ...editModeOptions, curves: world.curves });
world.editMode = createEditModes(createMeshEditMode({ world, selection: editor.selection, host: () => objectOperatorHost }), editCurve);
// Edit Mode commits a pending Add, as changing mode does in Blender: its panel no longer adjusts the object.
world.onModeChange = () => {
  if (world.editMode?.active) creator.finish();
  applyTool();
  tagRedraw();
  viewports().forEach((view) => view.sync());
};
world.beforeSelection = () => creator.finish();
// bpy.data.texts: the project's text files, as Main's Texts.
setContextPointer(blenderMain().C);
// The Preferences as WM_init reads them (this browser's saved ones, else factory settings), Bylonder's own among them,
// then Blender's key configuration with them, before any editor uses them.
readPreferences();
preferencesRead();
registerBylonderPreferences(bylonderIcon());
registerCyclesPreferences();
loadKeyconfig(blenderMain().C);
// A touch device's own factory settings, where this browser has no saved Preferences (docs/mobile.md Density).
const touchSettings = !savedPreferences() && touchKeyconfig(window);
if (touchSettings) setKeyconfigPreferences(blenderMain().C, touchSettings);
world.texts = createTextFiles({ files: input.texts, save: (name, content) => send("text", { name, content }) });
const blenderRNA = createRNA({ world, selection: editor.selection, update: () => { refreshUI(); views.wake(); }, undoPush: commit, notify });
// bpy.context for a 3D Viewport (blenkernel/context.js) and one of its regions, for what is drawn from Blender's scripts.
world.blenderContext = (view, region) => createContext(blenderRNA, { space: view, region });
// The mode the tool system and Blender's keymaps go by (context.mode).
const contextMode = () => ({ MESH: "EDIT_MESH", CURVE: "EDIT_CURVE", FONT: "EDIT_TEXT" }[world.editMode.kind] ?? world.mainModes?.contextMode ?? "OBJECT");
// A scene without a camera looks through its first one, which becomes the scene's (view3d.view_camera, BKE_view_layer_camera_find).
function lookThroughFirstCamera() {
  const [first] = world.sceneSettings?.camera() ? [] : world.sceneSettings?.cameras() ?? [];
  if (first) world.sceneSettings.set("camera", first);
}
// Outlines take the transform color only while Blender transforms objects in Object Mode (G_TRANSFORM_OBJ).
function objectsMoving() { return contextMode() === "OBJECT" && /^transform\./.test(view3dWindow?.modalOperator() ?? ""); }
// Blender's tool system: the active tool's gizmo shows in Object Mode, and the views redraw their toolbars.
const TOOL_GIZMOS = { "builtin.move": "move", "builtin.rotate": "rotate", "builtin.scale": "scale", "builtin.transform": "transform" };
// Without a 3D View (the scene still loading, or one closing) there is no tool to apply.
const applyTool = () => {
  if (!world.wm?.modal && contextView()) editor.setMode((contextMode() === "OBJECT" && TOOL_GIZMOS[world.toolsystem.active("OBJECT").idname]) || "select");
};
// The 3D View operators act on: the context area's (wm-operators.js; other editors name their space), else the one under the pointer.
const contextView = () => (typeof contextArea()?.space === "object" ? contextArea().space : activeView());
world.toolsystem = createToolSystem({
  // The workspace's tools in Main, read in the context of the 3D View the window manager acts on (a view's toolbar in its
  // own area's toolbar region).
  inContext: (fn, view) => (view ? world.view3dArea(view).inContext(RGN_TYPE_TOOLS, fn) : world.view3dArea(contextView(), false).inContext(0, fn)),
  mode: contextMode,
  changed: () => { applyTool(); tagRedraw(); viewports().forEach((view) => view.sync()); },
});
// The tools' operators and the active tool's gizmos in the 3D View under the pointer.
const tools = createView3DTools({
  world, editor, views, area: { get space() { return activeView(); } }, mode: contextMode, commit, notify,
  toolSettings: () => blenderRNA.pointer("ToolSettings", world),
  gizmoStats: () => world.editMode.gizmoStats() ?? mainEditOverlay.gizmoStats(editor.selection.active),
  addPreset: (idname, placement) => creator.add(creator.catalog.find((preset) => preset.operator === idname), placement),
});
// Blender's Main, which owns the scene and its undo, drawn by Babylon (blenkernel/main-sync.js, main-view.js). As in
// Blender, an edit is an undo step (the history's), not an evaluation, which drawing and selecting cause too.
world.mainSync = createMainSync({ rna: blenderRNA, ids: animation.ids });
engine.onContextRestoredObservable.add(() => world.mainSync.redrawAll());
// The video edit is kept with the action, with the scene data, and in Main's scene
// as a custom property, so a .blend carries it too.
{
  const blender = world.mainSync.blender, property = "bylonder_sequence_editor";
  const saved = input.animation?.sequenceEditor ?? JSON.parse(blender.property(blender.scene, property) || "null");
  sequenceEdit = () => world.sequenceEditor.state ?? null;
  const keep = () => blender.setProperty(blender.scene, property, JSON.stringify(sequenceEdit()));
  world.sequenceEditor.subscribe(() => { keep(); send("animation", { ...animation.serialize(), sequenceEditor: sequenceEdit() }); });
  if (saved) world.sequenceEditor.apply(saved);
  keep();
}
// A frame change evaluates Main with Blender's animation system and draws it (main-sync.js frameChanged).
animation.evaluateMain = (frame) => world.mainSync.frameChanged(frame);
// Python drivers waiting for Python evaluate once it has started.
whenPythonStarts(() => world.mainSync.frameChanged(animation.time.frame));
world.mainSync.debug = new URLSearchParams(location.search).has("sync-check");
history.start();
// What Object Mode's operators run in: the scene's Main, undo steps, the window manager and the 3D View under the pointer.
const objectOperatorHost = { transaction: commands.transaction, notify, keying: (run) => animation.keying(run), commit, wm: () => world.wm,
  pointer: () => editor.pointer, view: () => activeView(), inWindow: (idname, props, event) => view3dWindow.invoke(event.view ?? activeView(), idname, props) };
setOperatorScene({ sync: world.mainSync, ...objectOperatorHost, commit: commitStep, before: () => creator.finish() });
registerObjectOperators({ editor, commands, creator });
registerLightProbeOperators(world, () => commit());
registerPlaceOperators((path) => world.mainSync.writeBlend(path));
// The runtimes' properties and panels (docs/runtimes.md), as an add-on registers its classes.
registerRuntimeTypes(bylonderIcon());
registerEeveeParityTypes(bylonderIcon());
registerRenderExtensions(bylonderIcon());
registerExportSettings();
// The .blend's names for the project's types/blend.d.ts (space_export/game-types.js), sent when they change.
let sentNames = "";
const sendNames = () => {
  const names = blendNames(bpyRna.blendData()), text = JSON.stringify(names);
  if (text !== sentNames) send("names", names);
  sentNames = text;
};
world.mainSync.onEvaluated(sendNames);
// A mode's gizmos follow what is selected and edited, whatever changed it.
world.mainSync.onEvaluated(() => { if (contextMode() !== "OBJECT") tagRedraw(); });
sendNames();
// Object properties > Behaviors, over the project's game code (the Export editor's Game mode's, space_export/game-code.js).
registerBehaviorTypes({
  icon: bylonderIcon(), code: () => exportEditor?.code, editSource: (path, name) => send("edit-source", { path, name }),
  select: (ob) => { const node = world.objects.find((n) => n.name === ob.name); if (node) { editor.selection.replace([node]); editor.reconcile(); } },
  changed: () => { world.mainSync.view(); commit(); refreshUI(); },
});
// Render properties > Bake > Lightmaps (Cycles' panel, once Cycles is loaded).
registerBakeLightmaps({ icon: bylonderIcon(), blender: () => world.mainSync.blender, changed: () => { world.mainSync.view(); commit(); refreshUI(); } });
registerCyclesGpuView({ world, scene, wake: () => views.wake(), icon: bylonderIcon() });
// WebGPU's render pipelines arrive asynchronously (overrides/webgpu/async-pipelines.js): the views draw again with them.
waitWhileMade(scene);
engine.onPipelinesReadyObservable?.add(() => { world.renderSettings.resetFilms(); views.wake(); });
// The theme and Resolution Scale on the design tokens of this window and the app's.
const themed = () => {
  applyTheme(preferences().themes[0], [document, parent.document]);
  showScale([document, parent.document], preferences().view.ui_scale);
};
themed();
followPixelRatio(window, [document, parent.document]);
const setUiScale = (value) => { preferences().view.ui_scale = value; preferencesChanged(); };
// A new GPU Backend: Reload Now keeps the Preferences as on exit and runs the scene again on it, the 3D Views as they
// look; Later leaves it for the next start.
let backend = bylonderPreferences().gpu_backend;
const BACKEND_NAMES = { WEBGL2: "WebGL 2", WEBGPU: "WebGPU" };
const reloadWithBackend = async () => {
  await exitPreferences();
  send("gpu-backend", { views: Object.fromEntries(viewports().map((view) => [view.id, view.look()])) });
};
const switchBackend = (next) => {
  if (next === backend) return;
  backend = next;
  if (next === (engine.isWebGPU ? "WEBGPU" : "WEBGL2")) return;
  openMenu([{ label: "Reload Now", icon: "file_refresh", run: reloadWithBackend }, { label: "Later", run: () => {} }],
    { x: innerWidth / 2, y: innerHeight / 2 }, `The scene reloads to draw with ${BACKEND_NAMES[next]}`);
};
onPreferencesChanged(() => { themed(); rememberBackend(bylonderPreferences().gpu_backend); switchBackend(bylonderPreferences().gpu_backend); rememberThreads(bylonderPreferences().threads); rememberLowLatency(bylonderPreferences().low_latency_views); send("preferences", { keep_scenes_loaded: bylonderPreferences().keep_scenes_loaded }); });
// Blender Only, or not: every editor drawn again, and the app's page told.
send("blender-only", blenderOnly());
onBlenderOnly((on) => {
  send("blender-only", on);
  blenderAreas.redrawAreas();
  viewports().forEach((view) => view.regions?.draw());
  refreshNodes();
  ui.refresh();
});
if (blenderModule.threadsError) report("WARNING", blenderModule.threadsError);
registerUserprefOperators({ showArea: () => viewportDock.show("preferences", true) });
// The 3D View under the pointer as the context area, with its regions' `ui` for its menus and its view (space) for tools.
const view3dArea = {
  get space() { return activeView(); },
  get ui() { return activeView()?.regions.blenderUI; },
};
view3dWindow = createView3DWindow({ views: viewports, takes: () => !editCurve.active, context: view3dArea, wake: () => views.wake() });
// Frame Selected (Numpad .) is the page's so Curve Edit Mode, which keeps its input from Blender's window, has it too; in
// every mode it runs Blender's in the view (Blender's window leaves operators the page registers to the page).
registerOperators({
  "view3d.view_selected": { reason: "Curve Edit Mode, which keeps its input from Blender's window, has it too; it runs Blender's own", run: (props, event) => (event?.view ? (view3dWindow.invoke(event.view, "view3d.view_selected", props), "FINISHED") : "CANCELLED") },
});
// File > Import, Export, Link and Append: Main made current (an export's meshes filled) for the operator the file dialog
// or File Browser runs in Blender's window, whose run makes the undo step (wm-areas.js), then what it changed drawn and
// the libraries Main links from kept with the project.
const keptLibraries = new Set(input.files ?? []);
setFileselectHost(async (run, { save }) => {
  const sync = world.mainSync;
  if (save) await sync.withMeshes(run);
  else { sync.flush(); await run(); }
  sync.view();
  for (const [path, bytes] of unkeptLibraries(keptLibraries)) { keptLibraries.add(path); send("library", { path, bytes }); }
});
world.view3dArea = (view, layout) => view3dWindow.area(view, layout);
// The navigation gizmo's way into Blender's navigation operators (view3d-window.js).
world.view3dInvoke = (view, idname, props, native) => view3dWindow.invoke(view, idname, props, native);
// The modes Blender runs on Main: an armature's Edit and Pose Modes, Particle Edit Mode.
world.mainModes = createMainModes({ sync: world.mainSync, selection: editor.selection, options: objectOperatorHost });
const mainEditOverlay = createMainEditOverlay({ scene, sync: () => world.mainSync, wake: () => views.wake() });
registerAddOperators(creator);
world.dock = viewportDock;
const outliners = new Set();
const outliner = (section, header, place) => {
  const made = createOutliner({ world, editor, commands, sync: world.mainSync, rna: blenderRNA, section, header, place });
  outliners.add(made);
  return made;
};
// Like Blender, objects hidden or excluded through their collections drop out of the selection.
world.collections.subscribe(() => {
  const keep = editor.selection.nodes.filter((n) => world.collections.status(n).visible);
  if (keep.length !== editor.selection.size) { editor.selection.replace(keep); editor.reconcile(); }
});
const beginSelection = editor.selection.begin;
editor.selection.begin = () => { animation.pause(); beginSelection(); };
ui = createUI(world, editor, history, systems, sdk.properties, input.files || [], blenderRNA);
// Blender's add operators leave the object they add selected and active alone, so a scene opens that way (startup.blend's cube).
const added = world.objects.findLast((n) => n.metadata?.wbCreation?.operator);
if (added) { editor.selection.replace([added]); editor.reconcile(); }
let shadingReady = false;
const backdrop = createCompositorBackdrop({
  world,
  overlays,
  camera: () => authored(),
  output: () => outputSize(world.renderSettings.state.render),
  shadingChanged: () => shadingReady && viewportCtx.shadingChanged(),
});
views.add(backdrop.view);
// The first Node Editor and those of further areas, whose tree types a screen or the editor type menu gives by ui_type;
// the backdrop is the first's.
const NODE_TREES = { ShaderNodeTree: "shader", GeometryNodeTree: "geometry", CompositorNodeTree: "compositor", ...Object.fromEntries(Object.entries(treeTypes).filter(([, tree]) => tree.idname).map(([id, tree]) => [tree.idname, id])) };
const nodeEditors = new Set();
const mountNodes = (host, id, place, options) => {
  const made = mountNodeEditor({ world, host, header: viewportDock.header(id), contexts: createNodeContexts({ world, editor, commit }), ...options });
  const placed = (at) => { const type = NODE_TREES[at?.ui_type]; if (type && type !== made.type) made.setType(type); };
  host.addEventListener("editor-place", (e) => placed(e.detail));
  placed(place);
  nodeEditors.add(made);
  return made;
};
const nodeEditor = mountNodes(document.querySelector("#nodes-section"), "nodes", viewportDock.place("nodes"), { backdrop });
viewportDock.setFactory("nodes", (host, id, place) => mountNodes(host, id, place, { storageKey: `bylonder:node-editor:${id}` }));
const refreshNodes = () => nodeEditors.forEach((each) => each.refresh());
world.openNodeEditor = (type) => { nodeEditor.setType(type); viewportDock.show("nodes"); };
for (const source of [documentState, world.particles, world.modifiers]) source.subscribe(refreshNodes);
world.modifiers.subscribe(() => world.editMode.modifiersChanged());
viewportDock.setFactory('properties',(host,id)=>ui.create(host,id));
// The Timeline, Dope Sheet, Graph Editor and Nonlinear Animation: Blender's animation editors, each area its own space (editors/animation).
const unsubscribeAnimation = animation.subscribe(() => { if (!world.wm?.modal) {editor.selection.sync();refreshUI();} });
// The object in Edit Mode with its edit mesh, whose UVs the UV Editor shows.
const editObject = () => {
  const ob = world.editMode.kind === "MESH" ? world.mainSync.objectOf(world.editMode.object) : null;
  const edit = ob && world.mainSync.blender.editMesh(ob);
  return edit ? { ob, mesh: edit.mesh } : null;
};
// The project's files, served with the run, which an export ships what it needs of (its game: io_scene_babylon/game-export.js).
// Its licence, package.json's `license`, is set from File > Export: written here at once, and in the project by the app.
world.project = (() => {
  const files = [...(input.files ?? [])];
  let manifest = null;
  const read = async (path) => (path === "package.json" && manifest ? new TextEncoder().encode(manifest) : new Uint8Array(await (await fetch(location.origin + input.base + path)).arrayBuffer()));
  const parsed = async () => (files.includes("package.json") ? JSON.parse(new TextDecoder().decode(await read("package.json"))) : {});
  return {
    files, read,
    license: async () => (await parsed()).license ?? null,
    async setLicense(license) {
      manifest = `${JSON.stringify({ ...(await parsed()), license }, null, 2)}\n`;
      if (!files.includes("package.json")) files.push("package.json");
      send("project-file", { path: "package.json", content: manifest });
    },
  };
})();
// Play takes its Export area into Focus Mode, as a game takes the screen (Preferences > System > Bylonder).
const playFullscreen = (id) => {
  if (bylonderPreferences()?.play_fullscreen === false || viewportDock.focusMode) return;
  if (viewportDock.focused) viewportDock.maximize(viewportDock.focused);
  viewportDock.maximize(id, { hidePanels: true });
};
exportEditor = createExportEditor({ world, header: (id) => viewportDock.header(id), run: { root: location.origin + input.base, files: input.files ?? [] },
  codeError: (error) => send("code-error", error), fullscreen: playFullscreen });
viewportDock.setFactory("export", (host, id) => exportEditor.mount(host, id), { eager: true });
// The .blend's behaviours follow their code as the project opens (a prop added in code, a script's kinds).
exportEditor.codeReady?.then(() => { if (exportEditor.code && repairBehaviors(new Map(exportEditor.code.behaviors.map((b) => [b.name, b])))) world.mainSync.view(); refreshUI(); });
// Blender's editors by type (editors.js), those this module does not mount itself.
const editors = mountEditors(viewportDock, { header: (id) => viewportDock.header(id), world, outliner, animation, rna: blenderRNA, commit, engine, views, editObject, finishAdd: () => creator.finish() });
world.outliner = { ...editors.objects, refresh: () => outliners.forEach((each) => each.refresh()) };
let inspectorBusy = false;
async function inspector(scene = world.scene) {
  if (inspectorBusy) return;
  inspectorBusy = true;
  try {
    if (scene.debugLayer.isVisible()) scene.debugLayer.hide();
    else {
      notify("Loading Babylon Inspector…");
      await import("@babylonjs/inspector");
      await scene.debugLayer.show({ embedMode: true });
    }
  } catch (e) {
    console.error(e);
    notify("Inspector could not load. Please retry.");
  } finally {
    inspectorBusy = false;
    views.relayout();
  }
}
// 3D Viewports: the primary area and any added by splitting it (dock factory 'viewport').
const viewportCtx = {
  world, views, editor, rna: blenderRNA, creator, dock: viewportDock, capture, overlays, shaderCompile: createShaderCompile(scene, { compiled: () => world.renderSettings.resetFilms() }),
  sceneCamera: authored,
  // Shading or camera view changed somewhere: effects attach to rendered views' cameras and one rendered view
  // whose Viewport Shading > Compositor is on (the last one clicked, else the first), or the Compositor's backdrop, shows
  // the compositor.
  shadingChanged() {
    const all = views.all, rendered = all.filter((v) => v.rendered && v.active !== false), compositing = rendered.filter((v) => v.composites !== false);
    const preferred = backdrop.shown ? backdrop.view : views.focused;
    const compositorView = world.compositor.enabled ? (compositing.includes(preferred) ? preferred : compositing[0]) || null : null;
    for (const v of all) v.wantsCompositor = v === compositorView;
    const previews = all.filter((v) => v.preview && v.active !== false);
    // The scene's lighting is shared: a rendered view's world and lights over Material Preview's.
    const lookdev = (rendered[0] ?? previews[0])?.lookdev;
    world.setViewShading({ renderedCameras: rendered.map((v) => v.camera), previewCameras: previews.map((v) => v.camera), compositorCamera: compositorView?.camera, lookdev });
    const cameraView = !!views.input?.state.cameraView;
    document.body.classList.toggle("scene-mode", cameraView);
    views.relayout();
  },
};
const mountView = (options) => {
  const view = createView3D(viewportCtx, options);
  views.add(view);
  viewportCtx.shadingChanged();
  return view;
};
shadingReady = true;
const primary = mountView({ section: document.querySelector("#viewport-section"), canvas, headerId: "viewport", cameraName: "__editorCamera" });
// Each screen's 3D Viewport keeps its own shading and its Node Editor its own tree type, as each of Blender's screens
// has its own, from what the screen says of them at first (screens.json). Each workspace keeps its 3D Viewport's overlay
// settings, from those it starts with (examples.js GENERAL).
const SCREEN_LOOK = ["shading", "studiolight_background_alpha", "show_region_toolbar", "show_region_ui", "show_region_tool_header"];
const screenLook = {}, screenNodeTree = {}, screenCamera = {};
// Whether a screen's 3D View looks through the scene camera, as its Blender screen keeps it.
const throughCamera = (place) => place?.space?.view_perspective === "CAMERA";
const lookThrough = (view, camera) => (camera ? view.enterCameraView() : view.leaveCameraView());
const workspaceOverlay = {};
let currentWorkspace = null;
// How a 3D Viewport looks at first on a screen (file-screen.js): the regions it shows and its shading.
const viewLook = ({ regions = {}, shading } = {}) => ({ show_region_toolbar: regions.TOOLS ?? true, show_region_ui: regions.UI ?? false, show_region_tool_header: regions.TOOL_HEADER ?? true,
  ...(shading && shadingState(shading)) });
function setScreen(name, { id: workspace, overlay, areas } = {}) {
  const previous = viewportDock.screen ?? "layout", previousTree = nodeEditor.type;
  viewportDock.setScreen(name, areas);
  const look = viewLook(viewportDock.place("viewport"));
  screenLook[previous] = Object.fromEntries(SCREEN_LOOK.map((key) => [key, primary.state[key]]));
  screenNodeTree[previous] = previousTree;
  screenCamera[previous] = primary.state.cameraView;
  if (currentWorkspace) workspaceOverlay[currentWorkspace] = { show_bones: primary.state.show_bones };
  currentWorkspace = workspace;
  Object.assign(primary.state, { show_bones: true, ...overlay, ...workspaceOverlay[workspace] });
  const { shading, ...studio } = { shading: "solid", studiolight_background_alpha: 0, ...look, ...screenLook[name] };
  Object.assign(primary.state, studio);
  primary.setShading(shading);
  lookThrough(primary, screenCamera[name] ?? throughCamera(viewportDock.place("viewport")));
  const tree = screenNodeTree[name];
  if (tree && tree !== nodeEditor.type) nodeEditor.setType(tree);
}
viewportDock.setFactory("viewport", (host, id, place) => {
  const view = mountView({ section: host, headerId: id, from: activeView()?.editorCamera || primary.editorCamera }), { shading, ...look } = viewLook(place);
  Object.assign(view.state, look);
  if (shading) view.setShading(shading);
  else view.sync();
  if (throughCamera(place)) {
    view.enterCameraView();
    views.setInput(primary);
  }
  return view;
});
views.setInput(primary);
currentWorkspace = input.workspace?.id;
Object.assign(primary.state, input.workspace?.overlay, viewLook(viewportDock.place("viewport")));
views.onFocus = () => viewportCtx.shadingChanged();
world.compositor.subscribe(() => viewportCtx.shadingChanged());
const status = createViewportStatus({ world, editor, views, send });
// Video Sequencer and Media Pool (KubeezCut islands, loaded on first use). The project's video uses the scene's
// output size and frame rate.
const activeSceneId = input.scene?.id;
const sceneRecords = () => input.scenes || [];
const scenePayload = (id) => {
  if (id === activeSceneId) return liveSnapshot();
  const { overrides, animation: action, ...scene } = sceneRecords().find((s) => s.id === id);
  return { ...input, scene, overrides, animation: action };
};
const hostScenes = () => sceneRecords().map((record) => {
  const live = record.id === activeSceneId;
  const time = live ? animation.time.state : { ...timeDefaults, ...record.animation?.time };
  const render = live ? world.renderSettings.state.render : { ...renderDefaults.render, ...record.overrides?.render?.render };
  return { id: record.id, name: live ? world.sceneSettings.state.name : record.name, frameStart: time.frameStart, frameEnd: time.frameEnd, fps: frameRate(time), ...outputSize(render) };
});
// A scene's revision hashes everything its frames depend on (code, builder, scene edits, animation; not the
// current frame or the sequencer edit), so cached and baked scene frames stay valid until the scene changes.
const revisions = new Map();
const sceneState = ({ builder, overrides, animation: action }) => {
  const { sequenceEditor, ...rest } = overrides || {};
  return [input.code, builder, rest, action && { ...action, sequenceEditor: undefined, time: { ...action.time, frameCurrent: 0 } }];
};
const sceneFrames = createSceneFrames({ payload: scenePayload, revision: (id) => revisions.get(id) ?? "" });
// The active scene plays its sound live while the sequencer follows the scene's time (Sync Scene Time).
const sceneAudio = createSceneAudio({ payload: scenePayload, revision: (id) => revisions.get(id) ?? "", scenes: hostScenes, live: (id) => id === activeSceneId && sequencerAdapter.syncSceneTime, notify });
const updateRevision = async (id, state) => {
  const next = await hash(JSON.stringify(state));
  if (revisions.get(id) === next) return;
  revisions.set(id, next);
  sceneFrames.changed();
  sceneAudio.changed();
};
for (const record of sceneRecords()) if (record.id !== activeSceneId) updateRevision(record.id, sceneState(record));
sceneChanged = (overrides = currentOverrides()) => updateRevision(activeSceneId, sceneState({ builder: input.scene?.builder, overrides, animation: animation.serialize() }));
sceneChanged();
const sequencerFormat = () => ({ ...outputSize(world.renderSettings.state.render), fps: frameRate(animation.time.state) });
const sequencerAdapter = createSequencerAdapter({
  project: () => ({ id: "bylonder:" + (input.projectId || "default"), name: world.sceneSettings.state.name, ...sequencerFormat() }),
  sequenceEditor: world.sequenceEditor,
  time: animation.time,
  history: { undo: () => undoRedo(false), redo: () => undoRedo(true) },
  frames: sceneFrames,
  audio: sceneAudio,
  scenes: hostScenes,
  notify,
});
world.renderSettings.subscribe(() => sequencerAdapter.setFormat(sequencerFormat()));
// Cycles is fetched and started when the scene's render engine becomes Cycles (render/cycles.js), not before.
let renderEngine = null;
blenderAreas.watchRedraws(() => {
  const engine = sceneEngine(world);
  // Its add-on's panels show once it is loaded.
  if (engine === "CYCLES" && renderEngine !== engine) loadCycles().then(refreshUI, (error) => report("ERROR", error.message));
  renderEngine = engine;
});
animation.time.subscribe((kind) => { if (kind === "settings" || kind === "load") sequencerAdapter.setFormat(sequencerFormat()); });
// Opening the Video Sequencer on an empty edit offers to set it up for video editing of this scene.
const addSceneStrip = async (menu, scene) => (await sequencerAdapter.menus()).Add.find((entry) => entry.label === menu).items()[hostScenes().findIndex((s) => s.id === scene.id)].run();
let setupOffer = null;
const mountSequencer = (host, id, place) => mountSequencerEditor(host, {
  adapter: sequencerAdapter, header: viewportDock.header(id), notify, viewType: place?.space?.view_type,
  onOpen: () => (setupOffer ??= offerSequencerSetup({
    empty: () => !strips(world.sequenceEditor.state).length, scene: hostScenes().find((s) => s.id === activeSceneId), time: animation.time, add: addSceneStrip,
    render: () => mainScene().render, commit: () => history.commit(),
  }).catch((error) => notify("Video Sequencer setup: " + (error.message || error.__args__?.[0] || error)))),
});
const sequencerEditor = mountSequencer(document.querySelector("#sequencer-section"), "sequencer", viewportDock.place("sequencer"));
viewportDock.setFactory("sequencer", mountSequencer);
const mediaPool = mountMediaPool(document.querySelector("#files-section"), { adapter: sequencerAdapter, notify });
viewportDock.setFactory("files", (host) => mountMediaPool(host, { adapter: sequencerAdapter, notify }));
refocusRegions(document);
// Input redraws the views as Blender's window redraws a region: a press or key anywhere, a move or wheel over a view (or
// leaving it); a pointer moving over a menu or another editor redraws that, not the views.
const overView = (event) => views.all.some((view) => view.canvas === event.target);
for (const event of ["pointerdown", "keydown"]) window.addEventListener(event, () => views.wake(), { passive: true, capture: true });
for (const event of ["pointermove", "wheel", "pointerout"]) window.addEventListener(event, (e) => { if (overView(e)) views.wake(); }, { passive: true, capture: true });
for (const source of [documentState, world.particles, world.modifiers, animation]) source.subscribe?.(() => views.wake());
world.modifiers.onDrawn(() => views.wake());
function undoRedo(redo) {
  creator.finish();
  redo ? history.redo() : history.undo();
  editor.reconcile();
  world.editMode.reload();
  blenderAreas.redrawAreas();
}
// Keys the window manager takes: not those typed into fields, meant for the Video Sequencer (its menu commands
// run as synthetic key events), for an open dialog or menu, or that a widget takes itself (data-takes-keys). A held key
// repeats in Blender's own areas, whose keymap items say whether they take it.
const acceptsKey = (e) => e.isTrusted && (!e.repeat || blenderAreas.takes(e)) && (e.key === "F12" || !document.querySelector(".vse-area:hover")) &&
  // An open popover takes every key, as Blender's popups do (block-view.js).
  !document.querySelector(".bl-popover-block") &&
  !e.target.closest('input,textarea,select,[contenteditable="true"],.bl-outliner,.wm-area,[data-game-input]') &&
  !e.target.closest("[data-takes-keys]")?.dataset.takesKeys.split(" ").includes(e.key) &&
  // The Node Editor runs its own keys, but for an operator running modally in it.
  (blenderAreas.windowModal() || !e.target.closest(".node-editor-host"));
const viewAt = (e) => (e ? views.all.find((v) => v.canvas === e.target) ?? null : activeView());
const inView = (event) => !!event?.view;
// The page runs every gesture; Mesh Edit Mode (editmesh-mode.js) and the modes Blender runs on Main (main-modes.js)
// select by Blender's operators, the others in the page.
const blenderSelect = () => (world.editMode.kind === "MESH" ? world.editMode : !world.editMode.active && world.mainModes.mode() ? world.mainModes : null);
const selectRegion = (view, region, mode) => (world.editMode.active ? world.editMode : editor).selectRegion(view, region, mode);
// The 3D View's and screen's operators Bylonder runs, on the view under the pointer.
registerOperators({
  "ed.undo": { run: () => undoRedo(false) },
  "ed.redo": { run: () => undoRedo(true) },
  "screen.redo_last": { run: () => creator.reopen() },
  "screen.animation_play": { run: () => animation.play() },
  "screen.animation_cancel": { poll: () => animation.playing, run: () => animation.pause() },
  "render.render": { run: ({ animation: all }) => (all ? renderHost.renderAnimation : renderHost.renderImage)() },
  "render.view_show": { run: () => renderHost.viewRender() },
  "screen.info_log_show": { run: () => viewportDock.show("info") },
  "view3d.view_camera": { run: () => { lookThroughFirstCamera(); activeView()?.toggleCameraView(); } },
  "view3d.toggle_xray": { reason: "Babylon draws the view, whose settings are the page's", poll: () => !!activeView(), run: () => { const view = activeView(); view.state.xray = !view.state.xray; view.sync(); } },
  "screen.screen_full_area": { run: ({ use_hide_panels }) => viewportDock.maximize(screenArea(), { hidePanels: !!use_hide_panels }) },
  "screen.area_split": { run: ({ direction }) => viewportDock.split(screenArea(), direction === "HORIZONTAL") },
  "screen.area_close": { run: () => viewportDock.close(screenArea()) },
  // An Export area in a window of its own (export-view.js); Blender's duplicates any area.
  "screen.area_dupli": { poll: () => !!exportEditor?.area(screenArea()), run: () => exportEditor.popOut(screenArea()) },
  "screen.area_options": { poll: () => !!areaEdge, run: (props, event) => openEdgeMenu(areaEdge, event) },
  "screen.area_swap": { poll: () => !!areaEdge, run: () => viewportDock.swap(...areaEdge.areas) },
  "screen.area_join": { poll: () => !!areaEdge?.keep, run: () => viewportDock.join(areaEdge.keep, areaEdge.remove) },
  // Picks and boxes in the mode's own way; tools' keymaps run them with the tool's settings.
  "view3d.select": { poll: (props, event) => inView(event), run: (props, event) => (world.editMode.active ? world.editMode : world.mainModes.mode() ? world.mainModes : editor).selectOperator(event, props) },
  "view3d.select_box": { run: (props, event) => (world.editMode.active ? world.editMode : world.mainModes.mode() ? world.mainModes : editor).selectBox({ ...event, view: event?.view ?? activeView() }, props) },
  "view3d.select_lasso": {
    poll: (props, event) => inView(event),
    run: ({ mode = "SET" }, event) => {
      startGestureLasso(world.wm, { begin: event, select: (path) => (blenderSelect() ? blenderSelect().selectLasso(event.view, path, mode) : selectRegion(event.view, lassoRegion(path), mode)) });
    },
  },
  "view3d.select_circle": {
    poll: (props, event) => !!(event?.view ?? activeView()),
    run: ({ mode = "SET", radius = 25, wait_for_input = true }, event) => {
      const view = event.view ?? activeView();
      startGestureCircle(world.wm, { at: event, radius, waitForInput: wait_for_input, mode,
        select: (center, r, m) => (blenderSelect() ? blenderSelect().selectCircle(view, center, r, m) : selectRegion(view, circleRegion(center, r), m)) });
    },
  },
  "bylonder.inspector": { keys: () => (inspectorKey() ? "Shift Ctrl I" : undefined), run: () => inspector() },
});
// The 3D View's own: other editors run Blender's.
registerOperators({
  // A transform starts at the mouse (initTransInfo), the 3D cursor's at a drag's press; release_confirm ends it on
  // release, cursor_transform moves the 3D cursor.
  ...Object.fromEntries([["transform.translate", "move"], ["transform.rotate", "rotate"], ["transform.resize", "scale"]].map(([idname, type]) => [idname, {
    blender: true,
    poll: (props) => editor.selection.size > 0 || !!props.cursor_transform,
    run: (props, event) => {
      creator.finish();
      if (world.editMode.active && !props.cursor_transform) return world.editMode.module(idname, props, event);
      return runBlenderOperator(world.mainSync, idname, props, { ...objectOperatorHost, event });
    },
  }])),
});
registerOperators({
  // Blender's is Python setting the data path with exec; a path to a property Bylonder does not bind passes through.
  "wm.context_toggle": {
    reason: "The 3D View's settings are the page's, which Babylon draws by",
    run: ({ data_path }) => {
      const path = data_path.split("."), key = path.pop();
      const owner = path.reduce((data, name) => data?.[name], world.blenderContext(contextView()));
      if (typeof owner?.[key] !== "boolean" || !Object.getOwnPropertyDescriptor(Object(owner), key)?.set) return "PASS_THROUGH";
      owner[key] = !owner[key];
    },
  },
}, "VIEW_3D");
appendMenu("VIEW3D_MT_view", ({ layout }) => {
  layout.separator();
  layout.operator("bylonder.inspector", kw({ text: "Babylon Inspector" }));
});
// The area the screen operators act on: the one whose header menu runs them, else the one under the pointer.
let headerArea = null;
const screenArea = () => headerArea ?? viewportDock.hovered ?? activeView().id;
// A header's context menu (screen.region_context_menu, ED_screens_header_tools_menu_create), its screen operators
// acting on that area. Bylonder's areas always show their header and menus, at the top.
viewportDock.onHeaderMenu((id, event) => {
  const view = views.all.find((v) => v.id === id && v.nav);
  const inHeader = (run) => () => { headerArea = id; try { run(); } finally { headerArea = null; } };
  const operator = (label, idname, props = {}, icon) => ({ label, icon, blender: idname, keys: blenderKeys(["Screen", "Window"], idname, props, true),
    enabled: () => pollOperator(idname, props), run: inHeader(() => runOperator(idname, props)) });
  const toggle = (name) => () => { view.state[name] = !view.state[name]; view.sync(); };
  openMenu([
    { label: "Show Header", checked: () => true, enabled: () => false },
    ...(view ? [{ label: "Show Tool Settings", checked: () => view.state.show_region_tool_header, run: toggle("show_region_tool_header") }] : []),
    { label: "Show Menus", checked: () => true, enabled: () => false },
    "-",
    operator("Flip to Bottom", "screen.region_flip"),
    "-",
    operator("Horizontal Split", "screen.area_split", { direction: "HORIZONTAL" }, "split_horizontal"),
    operator("Vertical Split", "screen.area_split", { direction: "VERTICAL" }, "split_vertical"),
    "-",
    operator(viewportDock.maximized === id ? "Back to Previous" : "Maximize Area", "screen.screen_full_area"),
    operator("Focus Mode", "screen.screen_full_area", { use_hide_panels: true }),
    operator("Duplicate Area into New Window", "screen.area_dupli"),
    "-",
    operator("Close Area", "screen.area_close", {}, "x"),
  ], event, "Header");
});
// An area edge's menu (screen_area_options_invoke), its entries acting on the areas on the edge's two sides (left or
// top first): Join Right and Join Up keep the left and the lower area, Join Left and Join Down the others.
let areaEdge = null;
const onEdge = (edge, idname, props = {}) => () => { areaEdge = edge; headerArea = edge.areas[0]; try { runOperator(idname, props); } finally { areaEdge = null; headerArea = null; } };
function openEdgeMenu({ areas: [first, second], vertical, joinable }, event) {
  const edge = { areas: [first, second] }, join = (label, keep, remove, icon) => ({ label, icon, blender: "screen.area_join", run: onEdge({ ...edge, keep, remove }, "screen.area_join") });
  openMenu([
    { label: "Vertical Split", icon: "split_vertical", blender: "screen.area_split", run: onEdge(edge, "screen.area_split", { direction: "VERTICAL" }) },
    { label: "Horizontal Split", icon: "split_horizontal", blender: "screen.area_split", run: onEdge(edge, "screen.area_split", { direction: "HORIZONTAL" }) },
    "-",
    ...(joinable ? vertical
      ? [join("Join Right", first, second, "area_join"), join("Join Left", second, first, "area_join_left"), "-"]
      : [join("Join Up", second, first, "area_join_up"), join("Join Down", first, second, "area_join_down"), "-"] : []),
    { label: "Swap Areas", icon: "area_swap", blender: "screen.area_swap", run: onEdge(edge, "screen.area_swap") },
  ], event, "Area Edge Options");
}
viewportDock.onEdgeMenu((edge, event) => { areaEdge = edge; try { invokeOperator("screen.area_options", {}, event); } finally { areaEdge = null; } });
viewportDock.onSwap((a, b) => onEdge({ areas: [a, b] }, "screen.area_swap")());
// The scene of the Babylon view under the pointer: a 3D Viewport's, the playing game's, the Export page's when
// its Babylon has the debug layer.
const hoveredScene = () => {
  if (viewports().some((view) => view.canvas.matches(":hover"))) return world.scene;
  const scene = exportEditor?.game && document.querySelector("[data-game-input] canvas:hover") ? exportEditor.game.blend?.scene
    : document.querySelector(".dock-content iframe[title='Export']:hover")?.contentWindow?.blend?.scene;
  return scene?.debugLayer ? scene : null;
};
const inspectorKey = () => !!bylonderPreferences()?.inspector_key;
// Bylonder's own keys, below Blender's keymaps; a key none of them takes is the browser's.
const bylonderKeys = createKeymap([
  // A render's own operator runs in Blender's window meanwhile (Cycles' render.render).
  { keys: "ESC", poll: () => renderHost.busy || !world.wm.modal, run: () => renderHost.escape() },
  { keys: "Shift Ctrl I", poll: () => inspectorKey() && !!hoveredScene(), run: () => inspector(hoveredScene()) },
]);
// Blender's keymaps a 3D View runs: the active tool's and its fallback's, the mode's (Object Mode, Mesh, Curve, Font, Armature, Pose or Particle), then the
// 3D View's and the window's. Tool keymaps run with the tool's settings.
const view3dKeys = keymapHandler(
  (event) => [...world.toolsystem.keymaps(contextMode(), gizmoState(event)), "Object Mode", "Mesh", "Curve", "Font", ...world.mainModes.keymaps, "Object Non-modal", "3D View", "3D View Generic", "Frames", "Screen", "Window"],
  (name) => (({ "Object Mode": !world.editMode.active, Mesh: world.editMode.kind === "MESH", Curve: /^EDIT_(CURVE|SURFACE)$/.test(contextMode()),
    Font: world.editMode.kind === "FONT" })[name] ?? true) && world.mainModes.keymapActive(name),
  (name, idname) => world.toolsystem.keymapProperties(contextMode(), name, idname));
const blenderKeymaps = (event) => inArea(view3dArea, () => view3dKeys(event));
// The handler stack below modal handlers: the gizmo map, the mode's own keymaps, then Blender's and Bylonder's.
// The gizmo map's handler comes first: a press on the tool's gizmo is the gizmo's (Babylon's transform gizmos drag
// themselves; the tools' gizmos run their keymaps).
const gizmoState = (event) => (contextMode() !== "OBJECT" || !TOOL_GIZMOS[world.toolsystem.active("OBJECT").idname] ? tools.gizmoState(event) : editor.gizmoState(event));
const gizmoKeys = (event) => (event.type === "leftmouse" && event.value === "PRESS" && !!editor.gizmoState(event).highlight) || tools.keymap(event);
// A key over an editor that runs no keymaps of its own (the Export editor) runs the window's (undo, search).
const windowKeys = keymapHandler(["Screen", "Window"]);
const otherEditorKeys = (event) => !event.native?.target?.closest?.(".bl-properties,.bl-preferences") && windowKeys(event);
const view3dLayer = (keys) => blenderAreas.outsideAreas((event) => (overOtherEditor(event.native) ? keys === blenderKeymaps && otherEditorKeys(event) : keys(event)));
const keyLayers = () => [blenderAreas.areaKeys, ...(activeView() ? [gizmoKeys, world.editMode.keymap, blenderKeymaps] : [blenderKeymaps]).map(view3dLayer), bylonderKeys];

let last = 0, lastRest = "";
// Once per animation frame, before views decide whether to render.
const perFrame = engine.onBeginFrameObservable.add(() => {
  animation.tick(performance.now());
  // Blender's window timers, as its main loop runs them: a job started outside an event (a menu's asset list) ends.
  blenderAreas.ticking();
  world.modifiers.refresh();
  updateImageTextures(engine);
  for (const view of viewports()) if (!view.state.cameraView) view.nav.updateBounds();
  status.tick();
  if (performance.now() - last > 500) {
    world.outliner.refresh();
    refreshNodes();
    // What changes outside undo steps and Main: the stores (a view's camera is no edit, though a save keeps it).
    const rest = JSON.stringify(sdk.values());
    if (rest !== lastRest) {
      lastRest = rest;
      changed();
    }
    last = performance.now();
  }
}, undefined, true);
// Runs once per visible view per frame (engine views); the view manager applies per-view state around it.
// The scene of the view being drawn: the 3D Views', or an editor's own (the Image Editor's).
const renderScene = () => (engine.activeView?.camera?.getScene() ?? scene).render();
engine.runRenderLoop(renderScene);

function dispose() {
  world.texts.flush();
  Object.values(editors).forEach((mounted) => mounted.dispose());
  mainEditOverlay.dispose();
  exportEditor?.dispose();
  engine.onBeginFrameObservable.remove(perFrame);
  for (const view of viewports()) view.dispose();
  views.dispose();
  world.previews.dispose();
  overlays.dispose();
  renderHost.dispose();
  sequencerEditor.dispose();
  mediaPool.dispose();
  sequencerAdapter.dispose();
  unsubscribeAnimation();
  world.modifiers.dispose();
  sdk.dispose();
  creator.dispose();
  world.hud.dispose();
  tools.dispose();
  world.editMode.dispose();
  nodeEditor.dispose();
  documentState.dispose();
  world.particles.dispose();
  ui.dispose();
  disposeTouch();
  viewportDock.dispose();
  editor.dispose();
  capture.dispose();
  world.wm.dispose();
  world.scene.dispose();
  world.engine.dispose();
  clearTimeout(toastTimer);
}
for (const view of viewports()) if (input.views?.[view.id]) view.setLook(input.views[view.id]);
if (!input.views && throughCamera(viewportDock.place("viewport"))) primary.enterCameraView();
performance.mark("bl:viewport-running");
bootStep("Drawing the first frame", 0.95);
send("running", {});
reportMissingFiles();
window.addEventListener("pagehide", dispose, { once: true });
if (import.meta.hot) import.meta.hot.dispose(dispose);
