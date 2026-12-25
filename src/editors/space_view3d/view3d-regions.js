// The 3D View's regions besides the toolbar: the header (VIEW3D_HT_header), the tool settings row
// (RGN_TYPE_TOOL_HEADER, VIEW3D_HT_tool_header), the sidebar (RGN_TYPE_UI) with its tabs and the asset shelf
// (RGN_TYPE_ASSET_SHELF and its header), laid out by Blender in the view's area of its window (ui-tree.js) and drawn by
// block-view.js.
import { createApp, h, reactive, markRaw } from 'vue';
import { BlockView, keepDrawn, sidebarView } from '../interface/block-view.js';
import { regionHeader, regionLayout, panelClosedSet, viewItemDrag } from '../interface/ui-tree.js';
import { isinstance, py_TypeError } from '../../bl_py/org.transcrypt.__runtime__.js';
import { contextStruct } from '../../python/bpy_rna.js';
import { buttonSections, unitsAcross } from '../interface/button-sections.js';
import { headerRect } from '../interface/text-width.js';
import { ticking } from '../../windowmanager/wm-areas.js';
import { redoPanel, redoPlace } from '../interface/hud.js';
import { regionTabs } from '../screen/region-tabs.js';
import './view3d-regions.css';
import { RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER, RGN_TYPE_HEADER, RGN_TYPE_HUD, RGN_TYPE_TOOL_HEADER, RGN_TYPE_TOOLS, RGN_TYPE_UI, RGN_TYPE_WINDOW, shelfHeight } from '../../windowmanager/wm-window.js';

const SHELF = [RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER];
// The regions Blender shows itself.
const POLLED = [...SHELF, RGN_TYPE_HUD];
// The view's state Bylonder draws with (view3d.js) as the area's SpaceView3D has it, by RNA path.
const SHADING = { wire: 'WIREFRAME', solid: 'SOLID', material: 'MATERIAL', rendered: 'RENDERED' };
const SPACE_STATE = [
  ['show_gizmo', ['show_gizmo']],
  ['overlays', ['overlay', 'show_overlays']],
  ...['show_bones', 'show_floor', 'show_ortho_grid', 'show_axis_x', 'show_axis_y', 'show_axis_z', 'show_cursor', 'show_text', 'show_extras',
    'show_object_origins', 'show_object_origins_all', 'show_relationship_lines', 'show_outline_selected', 'show_stats'].map((name) => [name, ['overlay', name]]),
  ...['show_gizmo_navigate', 'lock_camera', 'show_region_tool_header'].map((name) => [name, [name]]),
  ['xray', ['shading', 'show_xray'], (value) => !!value],
  ['color_type', ['shading', 'color_type']],
  ['use_compositor', ['shading', 'use_compositor']],
  ['shading', ['shading', 'type'], (value) => SHADING[value], (type) => Object.keys(SHADING).find((id) => SHADING[id] === type)],
  ['weight_paint_mode_opacity', ['overlay', 'weight_paint_mode_opacity']],
  // Material Preview's studio light (its own studio light in Solid) and its Strength, World Opacity, Blur and Rotation,
  // Solid's World Space Lighting and lighting, and Material Preview's and Rendered's Scene Lights and Scene World.
  ...['studio_light', 'studiolight_intensity', 'studiolight_background_alpha', 'studiolight_background_blur', 'studiolight_rotate_z',
    'use_studiolight_view_rotation', 'use_world_space_lighting', 'light', 'use_scene_world', 'use_scene_lights', 'use_scene_world_render',
    'use_scene_lights_render'].map((name) => [name, ['shading', name]]),
  // Weight Paint's contours, Edit Mode's curve handles and normals, and Material Preview's spheres.
  ...['show_wpaint_contours', 'display_handle', 'show_curve_normals', 'normals_length', 'show_look_dev'].map((name) => [name, ['overlay', name]]),
];
// A value Blender's enum does not list now is left as the space has it, as Python's `except TypeError` would: Rendered
// shading is listed only for engines that draw the viewport (rna_3DViewShading_type_itemf), which Cycles here does not.
const assign = (owner, name, value) => {
  try {
    owner[name] = value;
  } catch (error) {
    if (!isinstance(error, py_TypeError)) throw error;
  }
};
// Region flags follow the page's regions (rects()): only Blender's changes to them come back. The tool header's setting is
// a flag of its own (RGN_FLAG_HIDDEN_BY_USER), so it goes both ways as the others above.
const REGION_STATE = { show_region_toolbar: RGN_TYPE_TOOLS, show_region_ui: RGN_TYPE_UI };

// `area()` is the view's area in Blender's window, `scene` the scene's Main (main-sync.js), `ui` runs operators and names
// their keys (menuUI), `changed()` redraws after an edit, which `undoPush(name)` records.
export function createRegions({ view, area, scene, ui, changed, undoPush }) {
  const headerRegion = Object.assign(document.createElement('div'), { className: 'bl-ui bl-view3d-header' });
  const toolHeader = Object.assign(document.createElement('div'), { className: 'bl-ui bl-tool-header' });
  const sidebar = Object.assign(document.createElement('div'), { className: 'bl-ui bl-sidebar' });
  sidebar.setAttribute('aria-label', 'Sidebar');
  const shelf = Object.assign(document.createElement('div'), { className: 'bl-ui bl-asset-shelf', hidden: true });
  const shelfHeader = Object.assign(document.createElement('div'), { className: 'bl-asset-shelf-header' });
  const shelfMain = Object.assign(document.createElement('div'), { className: 'bl-asset-shelf-main' });
  shelf.setAttribute('aria-label', 'Asset Shelf');
  shelf.append(shelfHeader, shelfMain);
  const hud = Object.assign(document.createElement('div'), { className: 'bl-hud', hidden: true });
  const tabs = document.createElement('div');
  tabs.className = 'bl-ui';
  tabs.style.display = 'contents';
  // Shown as the view's state says from the first draw (draw() keeps them so).
  toolHeader.hidden = !view.state.show_region_tool_header;
  sidebar.hidden = !view.state.show_region_ui;
  const state = reactive({ revision: 0, tagged: { [RGN_TYPE_HEADER]: 0, [RGN_TYPE_TOOL_HEADER]: 0, [RGN_TYPE_UI]: 0 }, edits: 0 });

  // The view's state into the area's space before Blender reads it, and back after Blender changed it.
  const space = (layout) => area(layout).inContext(RGN_TYPE_WINDOW, () => contextStruct().space_data);
  // `synced`: each setting as the view and the space last agreed on it, so only what one side changed since goes to the
  // other: a button's edit of the space (set through RNA before the module runs) stays, and so does the view's own.
  const synced = {}, stateOf = (type) => view.state[type === RGN_TYPE_TOOL_HEADER ? 'show_region_tool_header' : Object.keys(REGION_STATE).find((key) => REGION_STATE[key] === type)];
  const toSpace = () => {
    const data = space();
    for (const [key, path, out = (v) => v] of SPACE_STATE) {
      const owner = path.slice(0, -1).reduce((o, name) => o[name], data), value = out(view.state[key]);
      // A setting the view has not taken from the space yet is the space's.
      if (value === undefined || value === synced[key]) continue;
      if (owner[path.at(-1)] !== value) assign(owner, path.at(-1), value);
      synced[key] = owner[path.at(-1)];
    }
  };
  const fromSpace = () => {
    const data = space(false);
    // Read first: a setting taken lays the page's regions out, which sets them.
    const { laidOut } = area(false), regions = Object.entries(REGION_STATE).map(([key, type]) => [key, data[key], laidOut.has(type)]).filter(([, shown, was]) => shown !== was);
    for (const [key, path, , back = (v) => v] of SPACE_STATE) {
      const raw = path.reduce((o, name) => o[name], data), value = back(raw);
      // An enum whose items are not there yet (the studio lights, before their files are) reads as ''.
      if (raw === '' || raw === synced[key]) continue;
      synced[key] = raw;
      if (value !== view.state[key]) (key === 'shading' ? view.setShading(value) : key === 'use_compositor' ? view.setCompositor(value)
        : key.startsWith('use_scene_') ? view.setSceneLighting(key, value) : (view.state[key] = value));
    }
    for (const [key, shown] of regions) view.state[key] = shown;
    view.sync?.();
  };

  // Its screen's settings, which put(taken) sets: the view draws by them, its regions as they say whatever the page last
  // laid out.
  const place = (put) => {
    toSpace();
    put(() => {
      const data = space(false);
      for (const key of Object.keys(REGION_STATE)) view.state[key] = data[key];
      fromSpace();
    });
  };

  // What block-view.js needs to draw a region of the view's area: Main and the view made current before Blender reads
  // them, the scene and the view after a button changed them.
  const after = () => { scene.view(); fromSpace(); changed(); state.revision++; state.edits++; };
  const blenderUI = (type) => markRaw({
    inContext: (fn) => { scene.flush(); toSpace(); return area().inContext(type, fn); },
    // Read while drawing, it draws again after an edit (a press, an operator), not after Blender only redrew.
    get edits() { return state.edits; },
    refresh: after,
    undoPush: (name) => { after(); undoPush(name); },
    report: (error) => console.warn(error),
    run: (idname, props, event) => { ui.run(idname, props, event); fromSpace(); state.revision++; state.edits++; },
    keys: (idname, props) => ui.keys(idname, props),
    panelClosed: (id, closed) => area().inContext(type, (C) => panelClosedSet(C, id, closed)),
  });
  const blenderUIs = Object.fromEntries([RGN_TYPE_HEADER, RGN_TYPE_TOOL_HEADER, RGN_TYPE_UI, ...POLLED].map((type) => [type, blenderUI(type)]));
  // An asset's drag invokes the shelf's drag operator (Blend Pose Asset) from where it leaves the press, as a press does.
  blenderUIs[RGN_TYPE_ASSET_SHELF].dragged = (b, e) => {
    const call = blenderUIs[RGN_TYPE_ASSET_SHELF].inContext((C) => viewItemDrag(C, b));
    const properties = call && Object.fromEntries(Object.entries(call.properties).filter(([, value]) => value !== null));
    if (call) ui.run(call.operator, properties, { type: 'leftmouse', value: 'PRESS', x: e.clientX, y: e.clientY, clientX: e.clientX, clientY: e.clientY, view, invoke: true });
  };
  const drawnHeaders = {};
  // `el`, `edge`: a header over the view, its element and where it belongs (button-sections.js).
  const blenderHeader = (type, el, edge) => keepDrawn(drawnHeaders[type] ??= {}, blenderUIs[type].inContext((C) => regionHeader(C)) ?? [],
    (trees) => [el && buttonSections(trees, unitsAcross(el), edge), ...trees.map((tree) => h(BlockView, { tree, ui: blenderUIs[type], header: true }))]);

  // The asset shelf shows as Blender shows it (its shelf types' polls, the pose library's in Pose Mode, and View > Asset
  // Shelf), at Blender's heights, and the redo panel after an operator, once per redraw.
  const placeRedo = (el) => Object.assign(el.style, redoPlace({ toolbar: view.toolbar?.el, shelf }));
  let polledRevision = -1, heights = {};
  const polledShown = (type) => {
    if (polledRevision !== state.revision) {
      polledRevision = state.revision;
      heights = !view.canvas.clientWidth ? {} : area(false).regionsShown(POLLED);
      shelf.hidden = !(RGN_TYPE_ASSET_SHELF in heights);
      shelfHeader.style.height = `${heights[RGN_TYPE_ASSET_SHELF_HEADER] ?? 0}px`;
      shelfMain.style.height = `${heights[RGN_TYPE_ASSET_SHELF] ?? 0}px`;
      sidebar.style.bottom = `${shelfHeight(heights)}px`;
      hud.hidden = !(RGN_TYPE_HUD in heights);
      placeRedo(hud);
    }
    return type in heights;
  };
  // Its layout may start reading an asset library, a job of the window's.
  const shelfRegion = (type, layout) => {
    if (!polledShown(type)) return null;
    const trees = blenderUIs[type].inContext(layout) ?? [];
    ticking();
    const header = type === RGN_TYPE_ASSET_SHELF_HEADER;
    return [header && buttonSections(trees, unitsAcross(shelfHeader), 'bottom'), ...trees.map((tree) => h(BlockView, { tree, ui: blenderUIs[type], header }))];
  };

  const mount = (el, type, render) => {
    const app = createApp({ render: () => { void state.revision; void state.tagged[type]; return render(); } });
    app.mount(el);
    return app;
  };

  // Blender lays the tool settings out in the tool header region once the view's area has it (a split's new view has
  // none on its first draw).
  const toolSettings = () => (view.canvas.clientWidth && toolHeader.isConnected && !toolHeader.hidden ? blenderHeader(RGN_TYPE_TOOL_HEADER, toolHeader, 'top') : []);
  const showRegion = (setting) => { space(false)[setting] = true; after(); };
  const apps = [
    mount(tabs, null, () => (view.canvas.clientWidth ? regionTabs(area().hiddenRegions(), showRegion) : [])),
    mount(headerRegion, RGN_TYPE_HEADER, () => blenderHeader(RGN_TYPE_HEADER)),
    // The tool settings are the workspace's tools' (WorkSpace.tools) in every mode.
    mount(toolHeader, RGN_TYPE_TOOL_HEADER, toolSettings),
    mount(sidebar, RGN_TYPE_UI, () => (sidebar.hidden ? null : sidebarView(blenderUIs[RGN_TYPE_UI]))),
    mount(shelfHeader, RGN_TYPE_ASSET_SHELF_HEADER, () => shelfRegion(RGN_TYPE_ASSET_SHELF_HEADER, (C) => regionHeader(C))),
    mount(hud, RGN_TYPE_HUD, () => (polledShown(RGN_TYPE_HUD) ? redoPanel(blenderUIs[RGN_TYPE_HUD]) : null)),
    mount(shelfMain, RGN_TYPE_ASSET_SHELF, () => shelfRegion(RGN_TYPE_ASSET_SHELF, (C) => regionLayout(C))),
  ];

  // Blender lays the regions out for the view's size.
  const sized = new ResizeObserver(() => draw());
  sized.observe(view.canvas);

  // Draws every region again, or those of `tagged` (region types Blender's listeners tagged) unless one of them is one
  // Blender shows itself, which follow every redraw.
  function draw(tagged = null) {
    const { state: regions } = view;
    toolHeader.hidden = !regions.show_region_tool_header;
    sidebar.hidden = !regions.show_region_ui;
    if (!tagged || tagged.some((type) => POLLED.includes(type))) state.revision++;
    else for (const type of tagged) state.tagged[type]++;
  }
  // The regions' rectangles in the page, for the view's area (the regions not listed are hidden there): those the view's
  // state shows, whether the page has sized them yet or not, and the others the page shows.
  const rectOf = (type, el) => (type === RGN_TYPE_HEADER ? headerRegion.isConnected && headerRegion.clientWidth > 0 && headerRect(headerRegion) : el?.getBoundingClientRect()) || new DOMRect();
  const rects = () => Object.fromEntries([[RGN_TYPE_HEADER, headerRegion], [RGN_TYPE_TOOL_HEADER, toolHeader], [RGN_TYPE_UI, sidebar], [RGN_TYPE_TOOLS, view.toolbar?.el], [RGN_TYPE_HUD, hud],
    [RGN_TYPE_ASSET_SHELF, shelfMain], [RGN_TYPE_ASSET_SHELF_HEADER, shelfHeader]]
    .map(([type, el]) => [type, rectOf(type, el), stateOf(type)]).filter(([, r, shown]) => shown ?? (r.width && r.height))
    .map(([type, { x, y, width, height }]) => [type, { x, y, width, height }]));
  // What the regions at the right and the bottom cover of the view, in pixels.
  const covered = () => ({ right: sidebar.hidden ? 0 : sidebar.offsetWidth, bottom: shelf.hidden ? 0 : shelf.offsetHeight });
  return { header: headerRegion, over: [toolHeader, sidebar, shelf, hud, tabs], placeRedo, draw, rects, place, covered, blenderUI: blenderUI(RGN_TYPE_WINDOW), dispose: () => { sized.disconnect(); apps.forEach((app) => app.unmount()); [headerRegion, toolHeader, sidebar, shelf, hud, tabs].forEach((el) => el.remove()); } };
}
