import { ArcRotateCamera, Color3, Color4, Vector3 } from '@babylonjs/core';
import { iconEl, iconButton } from '../interface/icon.js';
import { createNavigation, LENS_HALF_TAN } from './navigation.js';
import { inArea, menuUI } from '../../windowmanager/wm-operators.js';
import { view_3d, user_interface, cssColor } from '../interface/userdef-default-theme.js';
import { createToolbar } from './view3d-toolbar.js';
import { createRegions } from './view3d-regions.js';
import { blenderKeys } from '../../windowmanager/keyconfig.js';
import { createToolOverlay } from '../../draw/overlay-tool.js';
import { shadowDirection } from '../../draw/workbench-shadow.js';
import { outputSize } from '../../blenkernel/scene/render.js';
import { studioLightURL } from '../../blenkernel/scene/world.js';
import { shadedChange, studioLights, view3dColors, workbenchWorld } from '../../bmesh/bmesh-wasm.js';
import { RGN_TYPE_WINDOW } from '../../windowmanager/wm-window.js';
import { contextStruct } from '../../python/bpy_rna.js';
import { createFilm } from '../../render/film.js';
import { shown } from '../../draw/overlay-blend.js';
import { createBrushCursor } from '../screen/brush-cursor.js';
// Blender's axes as Babylon directions (Babylon's (x, y, z) is Blender's (x, z, y)) and the view each axis's ball
// aligns to (the opposite view for its negative ball).
const axes = [
  { id: 'x', dir: new Vector3(1, 0, 0), color: user_interface.axis_x },
  { id: 'y', dir: new Vector3(0, 0, 1), color: user_interface.axis_y },
  { id: 'z', dir: new Vector3(0, 1, 0), color: user_interface.axis_z },
];
// The view each of the gizmo's axis handles aligns to (view3d_gizmo_navigate.cc), by handle ('-' for the negative).
const AXIS_TYPES = { x: 'RIGHT', 'x-': 'LEFT', y: 'BACK', 'y-': 'FRONT', z: 'TOP', 'z-': 'BOTTOM' };
// The navigation gizmo (view3d_gizmo_navigate_type.cc) at its default size, in pixels.
const WIDGET_RADIUS = 40, AXIS_HANDLE_SIZE = 0.2, AXIS_LINE_WIDTH = 2, AXIS_RING_WIDTH = 80 / 60;
const mixColor = (a, b, t) => cssColor([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t).concat(1));
// The keymaps an Object Mode 3D View's handlers run, in order.
const KEYMAPS = ['Object Mode', 'Object Non-modal', '3D View', '3D View Generic', 'Frames', 'Screen', 'Window'];

const background = new Color4(...shown(view_3d.background)), CLEAR = new Color4(0, 0, 0, 0);
// V3D_LIGHTING_MATCAP.
const LIGHTING_MATCAP = 2;
// Blender's startup 3D View (startup.blend: region_3d view_rotation, view_distance and view_location) as an orbit
// around its location, and its lens (LENS_HALF_TAN).
const LOOK = ['alpha', 'beta', 'radius', 'mode', 'orthoLeft', 'orthoRight', 'orthoTop', 'orthoBottom'];
const STARTUP_VIEW = { alpha: -0.415918, beta: 1.108752, radius: 18.388048, target: new Vector3(-0.020693, 0.000669, -0.046025) };

// One 3D Viewport area: its canvas, editor camera, navigation, header menus, overlays and per-view state
// (shading, overlays, camera view), as in Blender where each 3D Viewport has its own view and shading.
// Rendering goes through the shared view manager (views.js); editing goes through the shared editor.
//   ctx: { world, views, editor, creator, dock, capture, overlays, rna (createRNA),
//          sceneCamera() -> authored camera, shadingChanged(), name }
export function createView3D(ctx, { section, canvas = null, headerId, cameraName = '__editorCamera:' + headerId, from = null }) {
  const { world, views, creator, dock } = ctx;
  const { scene } = world;
  section.classList.add('viewport-area');
  if (!canvas) { canvas = document.createElement('canvas'); section.prepend(canvas); }
  canvas.classList.add('viewport-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Interactive 3D viewport');
  const editorCamera = new ArcRotateCamera(cameraName, STARTUP_VIEW.alpha, STARTUP_VIEW.beta, STARTUP_VIEW.radius, STARTUP_VIEW.target.clone(), scene);
  Object.assign(editorCamera, { minZ: 0.01, maxZ: 1000, lowerRadiusLimit: 0.1, upperRadiusLimit: 10000, inertia: 0 });
  if (from) { editorCamera.upVector = from.upVector.clone(); editorCamera.setTarget(from.target.clone()); editorCamera.setPosition(from.position.clone()); editorCamera.mode = from.mode; }
  // The view's own state, and its regions' as SpaceView3D's show_region_* (Blender's startup: no sidebar), and the
  // overlay's Bones and Weight Paint settings (View3DOverlay's defaults).
  const state = { shading: 'solid', color_type: 'MATERIAL', use_compositor: 'DISABLED', use_world_space_lighting: false, use_studiolight_view_rotation: true, studiolight_rotate_z: 0, studiolight_intensity: 1, studiolight_background_alpha: 0, studiolight_background_blur: 0.5, use_scene_lights: false, use_scene_world: false, use_scene_lights_render: true, use_scene_world_render: true, overlays: true, show_bones: true, show_gizmo: true, cameraView: false, show_region_header: true, show_region_tool_header: true, show_region_toolbar: true,
    show_region_ui: false, weight_paint_mode_opacity: 1, show_wpaint_contours: false };
  const view = {
    id: headerId, section, canvas, editorCamera, state, active: true, wantsCompositor: false,
    get camera() { return state.cameraView && ctx.sceneCamera() ? ctx.sceneCamera() : editorCamera; },
    // Camera view looks through the scene camera in the view's own shading and overlays, as Blender's does.
    get rendered() { return state.shading === 'rendered'; },
    // Material Preview: the scene's materials in studio lighting.
    get preview() { return state.shading === 'material'; },
    // Material Preview's and Rendered's lighting: the studio light in place of the scene's world, and the scene's lights
    // on or off (View3DShading.use_scene_world, use_scene_lights and their _render twins).
    get lookdev() {
      if (view.preview) return { world: !state.use_scene_world, lights: state.use_scene_lights };
      if (view.rendered) return { world: !state.use_scene_world_render, lights: state.use_scene_lights_render };
    },
    // Viewport Shading > Compositor (View3DShading.use_compositor): whether Rendered shading shows the composite.
    get composites() { return state.use_compositor === 'ALWAYS' || (state.use_compositor === 'CAMERA' && state.cameraView); },
  };

  // The view name, the navigation gizmo and its buttons.
  const label = Object.assign(document.createElement('div'), { className: 'view-label' });
  const name = Object.assign(document.createElement('span'), { className: 'view-name' });
  const detail = Object.assign(document.createElement('span'), { className: 'view-detail' });
  // The render engine's info (EEVEE's info_append: shaders left to compile; Cycles' status, view.engineInfo).
  const info = Object.assign(document.createElement('span'), { className: 'view-info', hidden: true });
  // Its Statistics overlay (ED_info_draw_stats).
  const stats = Object.assign(document.createElement('div'), { className: 'view-stats', hidden: true });
  label.append(name, detail, info, stats);
  const gizmo = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  gizmo.setAttribute('viewBox', '-48 -48 96 96');
  gizmo.classList.add('nav-gizmo');
  const navButtons = Object.assign(document.createElement('div'), { className: 'nav-buttons' });
  // The camera view's border (drawviewborder in view3d_draw.cc).
  const cameraBorder = Object.assign(document.createElement('div'), { className: 'camera-border', hidden: true });
  section.append(cameraBorder, label, gizmo, navButtons);

  const toolOverlay = createToolOverlay(view);
  // Navigating changes the view's name only: its regions draw nothing of where it looks.
  const nav = createNavigation({ camera: editorCamera, engine: world.engine, onSync: () => { nameView(); views.wake(); } });
  view.nav = nav;

  // Looking through a camera hands it the view's input, as a project's Babylon camera takes it; a Blender camera (a
  // .blend's) moves only as Blender moves it, so a drag in the view paints or selects instead of turning it.
  const takesInput = (camera) => camera && camera.metadata?.wbHome !== 'BLENDER';
  const toggleCameraView = () => {
    creator.finish(); ctx.capture.release();
    const camera = ctx.sceneCamera();
    // Without a scene camera there is nothing to look through (view3d.view_camera cancels).
    if (!camera && !state.cameraView) return;
    state.cameraView = !state.cameraView;
    if (state.cameraView && takesInput(camera)) camera.attachControl(canvas, true); else camera?.detachControl();
    views.setInput(view);
    sync(); ctx.shadingChanged();
  };
  view.toggleCameraView = toggleCameraView;
  // What its screen says of it (screen/dock.js): its settings, its place and whether it looks through the camera.
  view.place = (at) => { if (at) regions.place((taken) => world.view3dPlace(view, at, taken)); };
  const placed = ({ detail }) => view.place(detail);
  section.addEventListener('editor-place', placed);
  // Blender's operators that leave the view looking through the camera (Align Active Camera to View).
  view.enterCameraView = () => { if (!state.cameraView) toggleCameraView(); };
  view.leaveCameraView = () => { if (state.cameraView) toggleCameraView(); };
  view.setShading = id => { state.shading = id; sync(); ctx.shadingChanged(); };
  view.setCompositor = (value) => { state.use_compositor = value; ctx.shadingChanged(); };
  // How the view looks, as plain data a new scene window takes over (a GPU Backend switch).
  view.look = () => ({ state: { ...state }, name: nav.viewName, camera: { ...Object.fromEntries(LOOK.map((key) => [key, editorCamera[key]])), target: editorCamera.target.asArray(), upVector: editorCamera.upVector.asArray() } });
  view.setLook = ({ state: { cameraView, ...looks }, name, camera: { target, upVector, ...camera } }) => {
    Object.assign(state, looks);
    editorCamera.upVector = Vector3.FromArray(upVector);
    editorCamera.setTarget(Vector3.FromArray(target));
    Object.assign(editorCamera, camera);
    nav.placed(name);
    if (cameraView) view.enterCameraView();
    else view.leaveCameraView();
    view.setShading(state.shading);
  };
  // Scene Lights and Scene World (use_scene_lights, use_scene_world and their _render twins), shared by the views.
  view.setSceneLighting = (key, value) => { state[key] = value; ctx.shadingChanged(); };
  // The scene camera changed while this view looks through it.
  view.sceneCameraChanged = (next, previous) => { if (!state.cameraView) return; previous?.detachControl(); if (takesInput(next)) next.attachControl(canvas, true); sync(); ctx.shadingChanged(); };

  const header = dock.header(headerId);
  // Its menus' and buttons' operators act on this view, as Blender runs a menu's operators in the menu's area.
  const blender = menuUI({ keymaps: () => KEYMAPS }), area = { space: view, get ui() { return regions.blenderUI; } };
  const run = blender.run;
  blender.run = (idname, props, event) => { views.setInput(view); inArea(area, () => run(idname, props, event)); };
  // The toolbar region, Blender's tool system's.
  const toolbar = createToolbar({
    panel: world.toolsystem.panel, run: blender.run, python: (fn) => world.toolsystem.python(fn, view),
    keys: (idname, props, strict) => blenderKeys(['Object Mode', 'Mesh', ...KEYMAPS], idname, props, strict),
  });
  section.append(toolbar.el);
  view.toolbar = toolbar;
  // The header, the tool settings and the sidebar, Blender's, in every mode.
  const headerUI = {
    ...blender,
    run: (idname, props, event) => (idname === 'mesh.select_mode' ? world.editMode.setSelectMode(props.type, !!event?.shiftKey) : blender.run(idname, props, event)),
  };
  const regions = createRegions({
    view, area: (layout) => world.view3dArea(view, layout), scene: world.mainSync, changed: () => sync(), undoPush: (name) => ctx.rna.host.undoPush?.(name), ui: headerUI });
  header.replaceChildren(regions.header);
  section.append(...regions.over);
  const brushCursor = createBrushCursor(section, { region: () => canvas, area: () => world.view3dArea?.(view, false) });
  view.regions = regions;
  // The navigation gizmo and buttons (VIEW3D_GGT_navigate), drawn from this view's camera: a left press invokes
  // Blender's operator as the gizmo does, a drag running it modally (view3d.zoom, move, rotate) and a click on an axis
  // aligning the view (view3d.view_axis, the opposite side once aligned).
  const operate = (idname, props = {}, native = null) => { views.setInput(view); world.view3dInvoke(view, idname, props, native); views.wake(); };
  const dragOperator = (el, idname) => el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    operate(idname, {}, e);
  });
  const projection = iconButton('view_perspective', 'Switch the current view from perspective/orthographic projection (Numpad 5)', () => operate('view3d.view_persportho'));
  const zoom = iconButton('view_zoom', 'Zoom in/out in the view (drag)', () => {});
  const pan = iconButton('view_pan', 'Move the view (drag)', () => {});
  // Lock Camera to View stands in for the projection while the view looks through the camera.
  const lock = iconButton('view_unlocked', 'Lock Camera to View', () => { state.lock_camera = !state.lock_camera; sync(); });
  const lookThrough = iconButton('view_camera_unselected', 'Toggle the camera view (Numpad 0)', toggleCameraView);
  navButtons.append(zoom, pan, lookThrough, projection, lock);
  dragOperator(zoom, 'view3d.zoom');
  dragOperator(pan, 'view3d.move');
  gizmo.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.target.closest('[data-axis]');
    if (!target) return operate('view3d.rotate', {}, e);
    const axis = target.dataset.axis;
    operate('view3d.view_axis', { type: AXIS_TYPES[axis], align_active: false, relative: false }, e);
  });
  const navigates = () => state.show_gizmo && state.show_gizmo_navigate !== false;
  // What is drawn over the view keeps apart from its background, as Blender's code has it.
  let colors = { background: view_3d.background };
  const colorView = () => {
    const read = world.view3dArea?.(view)?.inContext(RGN_TYPE_WINDOW, view3dColors);
    if (!read) return;
    if (read.background.join() !== colors.background.join()) drawn = '';
    colors = read;
    Object.assign(label.style, { color: cssColor(colors.text), webkitTextStrokeColor: cssColor([...colors.shadow.slice(0, 3), 0.4]) });
  };
  let drawn = '';
  const drawGizmo = () => {
    const { camera } = view, key = [...camera.getViewMatrix().m, camera.mode].join();
    if (key === drawn) return;
    drawn = key;
    const m = camera.getViewMatrix(), r = WIDGET_RADIUS * (1 - AXIS_HANDLE_SIZE), back = colors.background;
    // Back to front; depth is toward the viewer.
    const items = axes.flatMap(a => {
      const v = Vector3.TransformNormal(a.dir, m);
      return [{ a, x: v.x * r, y: -v.y * r, depth: -v.z, pos: true }, { a, x: -v.x * r, y: v.y * r, depth: v.z, pos: false }];
    }).sort((p, q) => p.depth - q.depth);
    // The axis the view looks along, whose near end alone is drawn, with its sign.
    const along = axes.find((a) => { const { x, y } = Vector3.TransformNormal(a.dir, m); return Math.hypot(x, y) < 1e-3; });
    gizmo.innerHTML = `<circle class="nav-gizmo-bg" r="${WIDGET_RADIUS}"/>` + items.map(({ a, x, y, depth, pos }) => {
      if (a === along && depth < 0) return '';
      const fading = mixColor(back, a.color, (depth + 1) * 0.25 + 0.5), middle = mixColor(back, a.color, 0.75);
      const rad = WIDGET_RADIUS * AXIS_HANDLE_SIZE * ((depth + 1) * 0.08 + 0.92), k = AXIS_LINE_WIDTH / WIDGET_RADIUS * 0.66 / (1 - AXIS_HANDLE_SIZE);
      const id = `${headerId}-nav-${a.id}`;
      const line = pos ? `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${-x * k}" y1="${-y * k}" x2="${x}" y2="${y}"><stop offset="0" stop-color="${middle}"/><stop offset="1" stop-color="${fading}"/></linearGradient>` +
        `<line x1="${-x * k}" y1="${-y * k}" x2="${x}" y2="${y}" stroke="url(#${id})" stroke-width="${AXIS_LINE_WIDTH}" stroke-linecap="round"/>` : '';
      const inner = pos || a === along ? fading : mixColor(back, a.color, 0.25), opacity = pos ? 1 : Math.min(depth + 1, 1);
      return line + `<g data-axis="${a.id}${pos ? '' : '-'}" class="nav-axis"><circle cx="${x}" cy="${y}" r="${rad - AXIS_RING_WIDTH / 2}" fill="${inner}" fill-opacity="${opacity}" stroke="${fading}" stroke-width="${AXIS_RING_WIDTH}"/>` +
        (pos || a === along ? `<text x="${x}" y="${y + 3.6}" text-anchor="middle">${pos ? '' : '-'}${a.id.toUpperCase()}</text>` : '') + '</g>';
    }).join('');
    projection.replaceChildren(iconEl(editorCamera.mode === 0 ? 'view_perspective' : 'view_ortho'));
  };

  // The camera whose workbench shading this view set: the editor camera's, or the scene camera's in camera view.
  let shadedCamera = editorCamera;
  const nameView = () => {
    const text = state.cameraView ? (view.camera.mode === 1 ? 'Camera Orthographic' : 'Camera Perspective') : nav.viewName + (editorCamera.mode === 0 ? ' Perspective' : ' Orthographic');
    if (name.textContent !== text) name.textContent = text;
  };
  // Solid and Wireframe as Blender's space has them: Solid's Lighting (Studio, MatCap or Flat; the MatCap's images read
  // when it changes), its Single color and Backface Culling, and the background (its Theme, World or Viewport color,
  // display linear as overlay_background.hh draws it).
  let matcapShown = null, viewBackground = background, studioDrawn = null;
  // Solid and Wireframe anti-alias as Blender's Workbench does (workbench_effect_antialiasing.cc): the view's samples,
  // jittered, added up by a film of the view's camera (render/film.js), as many as Preferences > Viewport >
  // Anti-Aliasing asks (U.viewport_aa; Off and FXAA draw one).
  let solidFilm = null, solidFilmCamera = null, stopEvaluated = null, stopEffectsReady = null;
  // Blender's default (DNA_userdef_default.h) where Bylonder's preferences do not hold it yet (space_userpref/support.js).
  const solidSamples = (setting) => Number(setting ?? 8) || 1;
  const solidFilmFor = (samples) => {
    const camera = samples > 1 ? view.camera : null;
    if (solidFilmCamera !== camera) {
      solidFilm?.dispose();
      solidFilm = camera && createFilm(scene, camera);
      solidFilmCamera = camera;
    }
    if (solidFilm) solidFilm.samples = () => samples;
    // Its samples start again after an update of Main that changes what it draws, as EEVEE's films do (main-view.js), and
    // with its settings; a selection (ID_RECALC_SELECT) changes only the overlays, drawn over the film.
    stopEvaluated ??= world.mainSync?.onEvaluated((updates) => { if ([...updates.values()].some(shadedChange)) solidFilm?.reset(); });
    stopEffectsReady ??= world.workbench?.onEffectsReady.add((camera) => { if (camera === solidFilmCamera) solidFilm?.reset(); });
    solidFilm?.reset();
  };
  const workbenchShading = () => {
    const type = view.rendered || view.preview ? null : state.shading === 'solid' && state.xray ? 'xray' : state.shading;
    const value = type && world.view3dArea?.(view)?.inContext(RGN_TYPE_WINDOW, (C) => {
      const { space_data: { shading }, scene: { display }, preferences } = contextStruct();
      // Cavity's settings, the view's and the scene's (scene.display), as CavityEffect::init reads them.
      const cavity = shading.show_cavity && { type: shading.cavity_type, ridge: shading.cavity_ridge_factor, valley: shading.cavity_valley_factor,
        curvatureRidge: shading.curvature_ridge_factor, curvatureValley: shading.curvature_valley_factor,
        distance: display.matcap_ssao_distance, attenuation: display.matcap_ssao_attenuation, ssaoSamples: display.matcap_ssao_samples };
      // Shadow's settings, the view's and the scene's, as ShadowPass::init reads them.
      const shadow = shading.show_shadows && { direction: shadowDirection([...display.light_direction]), shift: display.shadow_shift,
        focus: display.shadow_focus, intensity: shading.shadow_intensity };
      return { ...workbenchWorld(C), samples: solidSamples(preferences.view.viewport_aa),
        outlineColor: shading.show_object_outline ? Color3.FromArray(shading.object_outline_color).toGammaSpace().asArray() : null, cavity, shadow };
    });
    solidFilmFor(value?.samples ?? 1);
    world.workbench.setShading(shadedCamera, type, state.color_type, { singleColor: value?.singleColor, backfaceCulling: value?.backfaceCulling, outlineColor: value?.outlineColor, cavity: value?.cavity, shadow: value?.shadow || null });
    viewBackground = value?.background?.type ? Color4.FromColor3(Color3.FromArray(value.background.color).toGammaSpace(), 1) : background;
    if (!value?.lights || type === 'wire') return;
    const name = value.lighting === LIGHTING_MATCAP ? state.studio_light : null;
    if (name !== matcapShown?.name) matcapShown = name && { name, diffuse: studioLights.image(name, 'MATCAP'), specular: studioLights.image(name, 'MATCAP', true) };
    world.workbench.setLighting(view.camera, { ...value, worldSpace: state.use_world_space_lighting, rotateZ: state.studiolight_rotate_z }, matcapShown);
  };
  const sync = () => {
    nameView();
    section.classList.toggle('overlays-off', !state.overlays);
    section.classList.toggle('gizmos-off', !navigates());
    name.hidden = detail.hidden = state.show_text === false;
    section.classList.toggle('camera-view', state.cameraView);
    projection.hidden = state.cameraView;
    lock.hidden = !state.cameraView;
    lock.replaceChildren(iconEl(state.lock_camera ? 'view_locked' : 'view_unlocked'));
    lookThrough.replaceChildren(iconEl(state.cameraView ? 'view_camera' : 'view_camera_unselected'));
    if (shadedCamera !== view.camera) { world.workbench.setShading(shadedCamera, null); shadedCamera = view.camera; }
    workbenchShading();
    colorView();
    toolbar.el.hidden = !state.show_region_toolbar;
    if (state.show_region_toolbar) toolbar.draw();
    section.classList.toggle('toolbar-shown', state.show_region_toolbar);
    section.classList.toggle('tool-header-shown', state.show_region_tool_header);
    section.classList.toggle('sidebar-shown', state.show_region_ui);
    regions.draw();
    brushCursor.redraw();
    views.wake();
  };

  // Per-view render state, applied by the view manager right before and after this view renders.
  let authored = null, overlaysDrawn = null, materialsDrawn = null;
  view.beforeRender = () => {
    const [width, height] = view.cssSize(), aspect = width / Math.max(1, height);
    editorCamera.fov = 2 * Math.atan(LENS_HALF_TAN / Math.max(1, aspect));
    if (editorCamera.mode) nav.updateBounds();
    const rendered = view.rendered;
    // Rendered and Material Preview draw through the camera's film, the studio light's background the view's own, which
    // the display transform puts under what the film covers; Solid and Wireframe through their own, over their background.
    const eevee = rendered || view.preview, studioWorld = !!view.lookdev?.world;
    const film = eevee ? (!scene.frameGraph ? world.renderSettings.film(view.camera) : null) : solidFilm;
    authored = null;
    // Material Preview with Scene World shows the scene's world, as Rendered does.
    const sceneWorld = rendered || (view.preview && !studioWorld);
    if (!sceneWorld || studioWorld) { authored = scene.clearColor; scene.clearColor = eevee && film ? CLEAR : viewBackground; }
    // Camera view shows the scene's output framed in the region, the passepartout darkening around it.
    const area = state.cameraView && world.renderSettings && world.view3dArea?.(view);
    const frame = area ? world.mainSync?.viewCamera(view.camera, outputSize(world.renderSettings.state.render), area.camera(), { width, height }) : null;
    // The camera's Type may have just changed.
    if (frame) nameView();
    // view3d_draw.cc drawviewborder: the passepartout and its outline always, the dashed guide with the overlays.
    cameraBorder.hidden = !frame;
    if (frame) {
      // Its lines on the display's pixels where drawviewborder rounds them (x1 - 1, x2 + 1, truncated), placed in the
      // section from the canvas's own place (it spans under the header). Blender darkens
      // with the passepartout in linear light: for its black, the display's (1 - alpha) to the 1 / 2.2.
      const r = canvas.getBoundingClientRect(), at = section.getBoundingClientRect(), { clientWidth: w, clientHeight: h } = canvas;
      const x1 = Math.trunc(frame.x * w - 1.0001), x2 = Math.trunc((frame.x + frame.width) * w + 0.9999);
      const y1 = Math.trunc((1 - frame.y - frame.height) * h - 1.0001), y2 = Math.trunc((1 - frame.y) * h + 0.9999);
      const left = Math.round(r.left) + x1 - at.left, top = Math.round(r.top) + h - 1 - y2 - at.top;
      cameraBorder.style.cssText = `--left:${left}px;--top:${top}px;--width:${x2 - x1 + 1}px;--height:${y2 - y1 + 1}px;--passepartout:${1 - (1 - frame.passepartout) ** (1 / 2.2)}`;
      cameraBorder.classList.toggle('passepartout', frame.passepartout > 0);
      cameraBorder.classList.toggle('guides', !!state.overlays);
    }
    const studio = { worldSpace: state.use_studiolight_view_rotation, rotateZ: state.studiolight_rotate_z, light: studioLightURL(state.studio_light) ?? undefined,
      intensity: state.studiolight_intensity, opacity: state.studiolight_background_alpha, blur: state.studiolight_background_blur, preview: studioWorld };
    // The view's samples start again with its studio light's settings, as EEVEE's do.
    if (JSON.stringify(studio) !== studioDrawn) { studioDrawn = JSON.stringify(studio); film?.reset(); }
    world.beforeViewRender({ rendered, sceneWorld, preview: !!film && (view.preview || studioWorld), background, compositor: view.wantsCompositor, frame, studio });
    ctx.lookdevSpheres.use(view.preview && state.overlays && state.show_look_dev ? { camera: view.camera, size: [width, height], ...regions.covered() } : null);
    // Rendered and Material Preview draw the overlays after the film (and the compositor), as Blender does; a compositor graph of Babylon's own
    // that draws the scene has no pass for them.
    ctx.overlays.setEnabled(state.overlays && (!rendered || !!film), state);
    overlaysDrawn = ctx.overlays.use(view.camera, film);
    if (rendered || view.preview) materialsDrawn = ctx.shaderCompile.use(view.camera);
  };
  view.afterRender = () => {
    if (authored) scene.clearColor = authored;
    authored = null;
    overlaysDrawn?.(); materialsDrawn?.();
    ctx.lookdevSpheres.use(null);
    overlaysDrawn = materialsDrawn = null;
  };
  view.tick = () => {
    // The tool overlay reads the page's layout: before the gizmo changes it, so the read forces no layout.
    toolOverlay.tick();
    if (navigates()) drawGizmo();
    const progress = view.rendered || view.preview ? ctx.shaderCompile.progress : null, queued = !!progress;
    const text = progress ? `Compiling shaders ${progress.done}/${progress.total}` : view.engineInfo ?? '';
    // The view draws until what it waits on has compiled, and until Solid's film holds all its samples.
    if (queued || (solidFilm && !solidFilm.converged && view.cssSize()[0])) views.wake();
    if (info.textContent !== text) Object.assign(info, { textContent: text, hidden: !text });
  };
  // `keyed`: whether the object it names has a key on this frame.
  // `counts`: the statistics to show (BlenderMain.statisticsOverlay), or null.
  view.setDetail = (text, keyed, counts) => {
    if (detail.textContent !== text) detail.textContent = text;
    detail.classList.toggle('is-keyed', keyed);
    stats.hidden = !counts;
    if (!counts) return;
    stats.style.gridTemplateColumns = `${counts.column}px auto`;
    stats.replaceChildren(...counts.rows.flat().map((cell) => Object.assign(document.createElement('span'), { textContent: cell })));
  };
  view.sync = sync;
  view.dispose = () => {
    views.remove(view);
    section.removeEventListener('editor-place', placed);
    if (state.cameraView) ctx.sceneCamera()?.detachControl();
    world.workbench.setShading(editorCamera, null);
    solidFilm?.dispose();
    stopEvaluated?.();
    world.workbench?.onEffectsReady.remove(stopEffectsReady);
    editorCamera.dispose();
    toolbar.dispose();
    regions.dispose();
    for (const el of [label, gizmo, navButtons]) el.remove();
    toolOverlay.dispose();
    brushCursor.dispose();
    ctx.shadingChanged();
  };
  sync();
  return view;
}
