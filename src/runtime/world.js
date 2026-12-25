import * as BABYLON from "@babylonjs/core";
import { asObject } from "./object-transform.js";
import "../draw/draw-view.js";
import { createLightShadows } from "../blenkernel/light/light-shadows.js";
import { setCameraRays } from "../blenkernel/scene/mesh-hiding.js";
import { report } from "../windowmanager/wm-reports.js";
import { createModifierSystem, registerModifier } from "../modifiers/stack.js";
import { geometryNodesDefinition } from "../nodes/geometry-nodes.js";
import { createCompositor } from "../compositor/compositor.js";
import { createParticles } from "../nodes/particles.js";
import { createLogic } from "../nodes/logic.js";
import { createDocument, channelSlice } from "../blenkernel/document.js";
import { createAnnotations } from "../blenkernel/gpencil/annotations.js";
import { registerObjects } from "../blenkernel/animation/bindings.js";
import { identify, hasMesh } from "../editors/object/identity.js";
import { createSDK } from "./sdk.js";
import { sdkModuleSource } from "./sdk-module.js";
import { RUN_CACHE } from "../workspace/module-host.js";
import { createMaterialLibrary } from "../blenkernel/material/library.js";
import { createSceneSettings } from "../blenkernel/scene/settings.js";
import { createTextures } from "../blenkernel/texture/textures.js";
import { createWorlds } from "../blenkernel/scene/world.js";
import { createRenderSettings } from "../blenkernel/scene/render.js";
import { createCollections } from "../blenkernel/scene/collections.js";
import { createSequenceEditor } from "../sequencer/sequence-editor.js";
import * as gameModule from "../io_scene_babylon/runtime/game/define.js";
import { apply } from "../editors/undo/storage.js";
import { openProject } from "./project-state.js";
import { loadLibraries } from "../blenkernel/libraries.js";
import { files } from "../port/wasm.js";
import { projectFiles } from "../blenkernel/bpath.js";
registerModifier(geometryNodesDefinition);

// Builds the scene world from a run payload: runs the project's createScene, identifies editable objects
// and registers every document slice. Shared by the interactive viewport and the offline render context,
// so both see the same scene for the same document state. Hosts own cameras, UI, history and persistence.
//   input: run payload (base, importmap, files, animation, remember, overrides, scene: { id, name, builder })
//   hooks: commit() for undo steps, changed() for scene edits, onAnimation(data), notify(text),
//          setCamera(next) when the scene camera changes (the host decides what camera view means),
//          renameScene(name) when the scene is renamed in Properties, fileWorkspaces(read) when a .blend opened, whose UI read() gives
//   audioContext: where the scene's Babylon audio engines play (a render job's OfflineAudioContext); the speakers if none
export async function createWorld({ input, engine, canvas, hooks = {}, audioContext = null }) {
  const { commit = () => {}, changed = () => {}, onAnimation = () => {}, notify = console.warn, setCamera = () => {}, renameScene = () => {}, fileWorkspaces = () => {} } = hooks;
  const sdk = createSDK(input.base, input.overrides, () => changed(), onAnimation, fileWorkspaces);
  const animation = sdk.animation;
  const babylon = { ...BABYLON };
  let audioEngines = 0;
  // Changes apply at once: Babylon finishes its parameter ramps on animation frames, which an offline render outruns.
  if (audioContext) babylon.CreateAudioEngineAsync = (options) => { audioEngines++; return BABYLON.CreateAudioEngineAsync({ ...options, audioContext, parameterRampDuration: 0 }); };
  Object.assign(globalThis, { BABYLON: babylon, engine, canvas, workbench: sdk });
  const root = location.origin + input.base;
  const cache = await caches.open(RUN_CACHE);
  await cache.put(
    root + "__wb_babylon.js",
    new Response(
      Object.keys(BABYLON)
        .filter((k) => /^[A-Za-z_$][\w$]*$/.test(k))
        .map((k) => "export const " + k + "=globalThis.BABYLON." + k + ";")
        .join("\n"),
      { headers: { "Content-Type": "text/javascript" } },
    ),
  );
  await cache.put(
    root + "__wb_sdk.js",
    new Response(sdkModuleSource, { headers: { "Content-Type": "text/javascript" } }),
  );
  // `bylonder`, what game code is written with (io_scene_babylon/runtime/game/define.js), this window's own module.
  globalThis.__bylonderGame = gameModule;
  await cache.put(
    root + "__wb_game.js",
    new Response(Object.keys(gameModule).map((k) => `export const ${k}=globalThis.__bylonderGame.${k};`).join(""), { headers: { "Content-Type": "text/javascript" } }),
  );
  // inkjs (MIT), the Ink runtime and compiler, for a project with Ink stories: `import { Compiler } from 'inkjs/full'`.
  const ink = (input.files ?? []).some((path) => path.endsWith(".ink")) ? await import("inkjs/full") : null;
  if (ink) {
    globalThis.__inkjs = ink;
    await cache.put(root + "__wb_ink.js", new Response(Object.keys(ink).map((k) => `export const ${k}=globalThis.__inkjs.${k};`).join(""), { headers: { "Content-Type": "text/javascript" } }));
  }
  // Babylon's GUI (@babylonjs/gui), what a game draws its own screen with, for a game project (src/game.js).
  const gui = (input.files ?? []).includes("src/game.js") ? await import("@babylonjs/gui") : null;
  if (gui) {
    globalThis.__babylonGui = gui;
    await cache.put(root + "__wb_gui.js", new Response(Object.keys(gui).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k)).map((k) => `export const ${k}=globalThis.__babylonGui.${k};`).join(""), { headers: { "Content-Type": "text/javascript" } }));
  }
  const userMap = JSON.parse(input.importmap);
  const imports = {};
  for (const [key, value] of Object.entries(userMap.imports || {}))
    imports[key] = new URL(value, root).href;
  Object.assign(imports, {
    "@babylonjs/core": root + "__wb_babylon.js",
    babylonjs: root + "__wb_babylon.js",
    "@workbench/sdk": root + "__wb_sdk.js",
    bylonder: root + "__wb_game.js",
    ...(ink && { inkjs: root + "__wb_ink.js", "inkjs/full": root + "__wb_ink.js" }),
    ...(gui && { "@babylonjs/gui": root + "__wb_gui.js" }),
  });
  const scopes = {};
  for (const [scope, map] of Object.entries(userMap.scopes || {})) {
    scopes[new URL(scope, root).href] = {};
    for (const [key, value] of Object.entries(map))
      scopes[new URL(scope, root).href][key] = new URL(value, root).href;
  }
  const importmap = document.createElement("script");
  importmap.type = "importmap";
  importmap.textContent = JSON.stringify({ imports, scopes });
  document.head.append(importmap);
  // The libraries Main links from, before the project's .blend files are read (blenkernel/libraries.js).
  const projectFile = async (path) => new Uint8Array(await (await fetch(sdk.asset(path))).arrayBuffer());
  await loadLibraries(input.files ?? [], projectFile);
  // The external files the project found for its .blend, where Blender opens them (blenkernel/bpath.js).
  await Promise.all(Object.entries(input.external ?? {}).map(async ([file, path]) => { files.set(file, await projectFile(path)); projectFiles.add(file); }));
  // The scene builder: an index.js export (createScene unless the scene names another), or none for an empty
  // scene, which starts without objects and does not load the project code.
  const builder = input.scene ? input.scene.builder : "createScene";
  let scene;
  if (builder) {
    const module = await import(/* @vite-ignore */ root + "index.js");
    if (typeof module[builder] !== "function")
      throw Error(`index.js must export ${builder}()`);
    scene = await module[builder]({ BABYLON, engine, canvas, workbench: sdk });
    if (!(scene instanceof BABYLON.Scene))
      throw Error(`${builder}() must return a Babylon Scene from the supplied engine.`);
  } else scene = new BABYLON.Scene(engine);
  let authoredCamera = scene.activeCamera;
  authoredCamera?.detachControl();
  const authored = (n) => !n.name.startsWith("__") && n.metadata?.editable !== false;
  // Skyboxes (infinite-distance meshes) belong to the World, which shows them in rendered views only (world-babylon.js).
  const objects = [
    // An armature's mesh is empty: the overlay draws its bones.
    ...scene.meshes.filter((m) => (hasMesh(m) || m.metadata?.wbCreation?.armature) && !m.infiniteDistance && m.metadata?.editable !== false),
    ...scene.transformNodes.filter(authored),
    ...[...scene.lights, ...scene.cameras].filter(authored).map(asObject),
  ];
  const names = new Set();
  for (const node of objects) {
    const base = node.name || "Object";
    let i = 2;
    while (names.has(node.name)) node.name = base + "." + i++;
    names.add(node.name);
    identify(node);
  }
  objects.scene = scene;
  const world = { engine, scene, objects, animation, notify };
  // Saved scene edits: Main's .blend with what Babylon owns (project-state.js); a project saved before keeps its
  // objects' rows, which are applied once and saved in the new form.
  if (input.overrides?.blend) {
    // A saved scene that cannot be read is reported; the scene opens as the project's code makes it.
    try { openProject(world, animation.ids, input.overrides); } catch (error) { report("ERROR", `Cannot read the saved scene: ${error.message}`); }
  } else if (input.overrides?.transforms) apply(objects, input.overrides.transforms, { partial: true });
  registerObjects(animation, objects);
  const documentState = createDocument();
  world.materials = documentState.register("materials", createMaterialLibrary(world, { commit, asset: (path) => sdk.asset(path), files: input.files || [] }));
  world.textures = documentState.register("textures", createTextures(world, { commit }));
  world.sceneSettings = documentState.register("scene", createSceneSettings(world, { commit, name: input.scene?.name, rename: renameScene, cameras: {
    list: () => scene.cameras.filter((c) => !c.name.startsWith("__")),
    get: () => authoredCamera,
    set(next) {
      if (next === authoredCamera) return;
      const previous = authoredCamera;
      authoredCamera = next;
      setCamera(next, previous);
    },
  } }));
  world.worlds = documentState.register("worlds", createWorlds(world, { commit, asset: (path) => sdk.asset(path) }));
  world.renderSettings = documentState.register("render", createRenderSettings(world, { commit, authored: sdk.authoredRender }));
  world.collections = documentState.register("collections", createCollections(world, { commit }));
  world.sequenceEditor = documentState.register("sequenceEditor", createSequenceEditor({ commit }));
  world.annotations = documentState.register("annotations", createAnnotations({ frame: () => Math.round(animation.time.frame) }));
  // Views in Rendered shading show the world background and volume, render-engine effects and
  // (in one view at a time) the compositor. setViewShading runs when view shading or cameras change: it attaches
  // effects to the rendered cameras and binds the compositor camera. beforeViewRender runs per view, per frame,
  // and only flips switches.
  world.setViewShading = ({ renderedCameras = [], previewCameras = [], compositorCamera = null, lookdev }) => {
    world.worlds.setPreview(lookdev);
    world.renderSettings.setRenderedCameras(renderedCameras, previewCameras);
    world.compositor?.bindCamera(compositorCamera);
  };
  world.shadows = createLightShadows(scene, { warn: (message) => report('WARNING', message) });
  // A Material Preview view or one showing the studio light (preview) draws in scene linear through its film too, over
  // its own background (a display color) where nothing is drawn, as EEVEE's film with the world's opacity 0.
  world.beforeViewRender = ({ rendered, sceneWorld = rendered, preview = false, background = null, compositor, frame = null, studio = { viewRotation: false, rotateZ: 0 } }) => {
    world.shadows.setActive(rendered || preview, world.renderSettings.state.eevee.shadowRayCount);
    setCameraRays(rendered || preview);
    world.compositor?.setViewportActive(compositor, frame);
    // A rendered view draws in scene linear and displays through its camera's final post-process (the compositor works
    // before it); a compositor graph of Babylon's own displays what its blocks draw.
    const sceneLinear = rendered ? !world.compositor?.drawsScene : preview;
    world.renderSettings.setView({ rendered, sceneLinear, background: preview && (rendered || !sceneWorld) ? background : null });
    world.worlds.setViewportActive(sceneWorld, sceneLinear);
    world.worlds.setStudio(studio);
  };
  world.compositor = documentState.register("compositor", createCompositor(world, { commit, notify }));
  world.logic = documentState.register("logic", createLogic(world, { commit, notify }));
  documentState.register("channels", channelSlice(animation, (channel) => /^(store|modifier|world):/.test(channel.id) || channel.id === "scene"));
  world.particles = createParticles(world, { commit, notify });
  world.particles.refresh();
  documentState.apply(input.overrides);
  for (const [ref, value] of Object.entries(input.overrides?.channels || {})) animation.channels.get(ref)?.set(value);
  world.modifiers = createModifierSystem(world, { commit, notify });
  world.modifiers.refresh();
  if (input.animation) animation.load(input.animation);
  return {
    world, sdk, animation, scene, objects, documentState,
    get authoredCamera() { return authoredCamera; },
    // Whether the scene plays any sound into audioContext.
    get audible() { return audioEngines > 0; },
  };
}
