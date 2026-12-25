// An editor that is Blender's own: an area of Blender's window (wm-window.js) of one editor type, with the regions its
// space has where Blender puts them (editor-types.js). Headers and panels are laid out by Blender's uiLayout
// (TEXT_HT_header and its menus, block-view.js); the main, channel and preview regions are drawn by their types' draw
// (region-draw.js). Its input goes to Blender's window (wm-areas.js), which runs the editor's operators with Blender's
// keymaps; the page only gives the regions their rectangles, from the editor's elements.
import { createApp, h, reactive, markRaw, Teleport } from 'vue';
import { RGN_TYPE_WINDOW, RGN_TYPE_HEADER, RGN_TYPE_CHANNELS, RGN_TYPE_UI, RGN_TYPE_TOOLS, RGN_TYPE_PREVIEW, RGN_TYPE_SCRUBBING, RGN_TYPE_FOOTER, RGN_TYPE_TOOL_HEADER,
  RGN_TYPE_HUD, RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER, shelfHeight } from '../../windowmanager/wm-window.js';
import { blenderWindow, edited, registerArea, runWindow, tick, ticking, windowModal } from '../../windowmanager/wm-areas.js';
import { inArea, invokeOperator, unavailableReason } from '../../windowmanager/wm-operators.js';
import { report as windowReport } from '../../windowmanager/wm-reports.js';
import { keymapHandler, blenderKeys } from '../../windowmanager/keyconfig.js';
import { regionHeader, regionLayout, regionPanels, panelClosedSet, viewItemDrag } from '../interface/ui-tree.js';
import { icon } from '../interface/layout-view.js';
import { BlockView, keepDrawn, PanelsView, sidebarView } from '../interface/block-view.js';
import { createToolbar } from '../space_view3d/view3d-toolbar.js';
import { blenderButton } from '../animation/keyframing-button.js';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { contextStruct, idStruct, inPythonContext, structNames } from '../../python/bpy_rna.js';
import { operatorIdname } from '../../makesrna/rna.js';
import { areaRegions, editorType, spaceKeymaps, spaceName, toolbarPanel } from './editor-types.js';
import { screenSettings, setAreaSettings, withContextArea } from './area-settings.js';
import '../space_view3d/view3d-regions.css';
import { regionTabs } from './region-tabs.js';
import { redoPanel, redoPlace } from '../interface/hud.js';
import { headerRect } from '../interface/text-width.js';
import { buttonSections, unitsAcross } from '../interface/button-sections.js';
import { BUT_LABEL, BUT_TEXT, buttonAt, drawRecording } from '../interface/region-draw.js';
import { colorManagementFiles } from '../../imbuf/colormanagement.js';
import { SvgContext } from '../interface/svg-context.js';
import { createBrushCursor } from './brush-cursor.js';
import '../interface/layout-view.css';
import '../interface/components/tailwind.css';

// The keymaps a space's main region, or its preview region, adds of its own or for its mode
// (image_main_region_init, clip_main_region_init, clip_preview_region_init, sequencer_preview_region_init); every region
// adds the space's others.
const REGION_KEYMAPS = {
  IMAGE_EDITOR: ({ show_maskedit: mask, show_paint: paint, show_uvedit: uv }) => [mask && 'Mask Editing', paint && 'Paint Curve', paint && 'Image Paint', uv && 'UV Editor'],
  CLIP_EDITOR: ({ mode, view }, preview) => (preview ? [view === 'GRAPH' ? 'Clip Graph Editor' : 'Clip Dopesheet Editor'] : [mode === 'MASK' && 'Mask Editing', 'Clip Editor']),
  SEQUENCE_EDITOR: (space, preview) => [preview ? 'Preview' : 'Sequencer'],
};
const ONE_REGION = new Set(['Clip Editor', 'Clip Graph Editor', 'Clip Dopesheet Editor', 'Sequencer', 'Preview']);

// The spaces with zoom and pan buttons over a region (VIEW2D_GGT_navigate_impl), with their operators.
const NAVIGATE = {
  IMAGE_EDITOR: { region: RGN_TYPE_WINDOW, zoom: 'image.view_zoom', pan: 'image.view_pan' },
  CLIP_EDITOR: { region: RGN_TYPE_WINDOW, zoom: 'clip.view_zoom', pan: 'clip.view_pan' },
  SEQUENCE_EDITOR: { region: RGN_TYPE_PREVIEW, zoom: 'view2d.zoom', pan: 'view2d.pan' },
};

const { exports: x, withString } = blenderModule;
const SVG = 'http://www.w3.org/2000/svg';
// The spaces whose main region has an overlay of its own (ARegionType.draw_overlay: the current frame, the scrollers).
const OVERLAY = new Set(['DOPESHEET_EDITOR', 'GRAPH_EDITOR', 'NLA_EDITOR', 'SEQUENCE_EDITOR']);
// The regions that Blender draws over a picture, through a viewport.
const VIEWS = { IMAGE_EDITOR: RGN_TYPE_WINDOW, SEQUENCE_EDITOR: RGN_TYPE_PREVIEW };
// wmEventModifierFlag.
const modifiers = (e) => (e.shiftKey ? 1 : 0) | (e.ctrlKey || e.metaKey ? 2 : 0) | (e.altKey ? 4 : 0);
const isRename = ({ type, active }) => type === BUT_TEXT && active;
const SHELF = [RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER];
// The regions drawn whole by their type's draw; the others are laid out by Blender's uiLayout.
const DRAWN = [RGN_TYPE_WINDOW, RGN_TYPE_PREVIEW, RGN_TYPE_CHANNELS, RGN_TYPE_SCRUBBING];
// The spaces whose regions draw footage through Blender's color management: they wait for its files, as OpenColorIO
// stops the module on one that is missing.
const FOOTAGE = new Set(['CLIP_EDITOR', 'SEQUENCE_EDITOR']);
const pageRect = (element) => {
  const r = element.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};
// Whether an edit by a button makes an undo step (ED_undo_push's ID_CHECK_UNDO): a setting of the screen, the workspace,
// the window or the Preferences makes none.
const NO_UNDO = ['Screen', 'WorkSpace', 'WindowManager'];
const makesUndo = ({ rna } = {}) => !rna || (!!rna.pointer[1] && !NO_UNDO.some((type) => structNames(idStruct(rna.pointer[1])).includes(type)));
const tellError = (error) => windowReport('ERROR', error.message ?? String(error));

//   uiType: its editor type (Area.ui_type); header: the element its header goes in, false for none; without: its region
//   types not to show; place: what its screen says of it (dock.js), whose settings its space gets; init(area): before
//   Blender first lays the area out; drawn(main): after its main region drew, for what Babylon draws under it (main: the region's element); finished(ops): after operators finished in it;
//   edited(): after an operator that ends or runs in it, or a button, changed its data; context: what the page's own operators read of it as the
//   context area (wm-operators.js); window: whether it is in a window of its own (wm-areas.js keeps);
//   respaced: its space's refresh runs before each redraw (the Graph Editor's sets its curves' colors, which undo reads
//   again); pageMain: the page draws the main region (drawn(main) then does), and pageInput() tells whether it takes its
//   input too, Blender's window only while an operator runs modally; adjust(tree): a menu before it opens (tree-menu.js);
//   headerTrees(trees), headerEnd(): the header's layouts as the editor shows them, and what it adds after them.
export function mountBlenderArea(section, { uiType, header: headerHost, without = [], place = null, init = () => {}, drawn = () => {}, finished = () => {}, edited: changedData = () => {}, report = tellError, context: own = {}, window = false,
  respaced = false, pageMain = false, pageInput = () => false, adjust, headerTrees: shownTrees = (trees) => trees, headerEnd = () => null }) {
  const { spacetype, subtype } = editorType(uiType);
  const area = markRaw(blenderWindow().area(spacetype, subtype));
  const inOwnArea = (fn) => area.inContext(RGN_TYPE_WINDOW, (C) => withContextArea(C, fn)), settle = screenSettings(inOwnArea);
  init(area);
  const name = spaceName(area.pointer), keymaps = spaceKeymaps(name), tools = toolbarPanel(name);
  const regions = areaRegions(area.pointer).filter(({ type }) => !without.includes(type)), regionOf = (type) => regions.find((region) => region.type === type);
  const isSide = ({ type, edge, overlap }) => edge && !overlap && ![RGN_TYPE_HEADER, RGN_TYPE_FOOTER, ...SHELF].includes(type);
  const state = reactive({ revision: 0 });
  // The regions' elements by type, and the drawings of those Blender draws whole.
  const elements = {}, canvases = {};
  // The layouts a drawn region's draw makes (the channel search row), drawn over it by the shared renderer, their items at
  // the places Blender gave them.
  const laidOver = reactive({});
  // The text buttons being edited in the drawn regions (a channel's rename), which the page's field edits.
  const renames = reactive({});

  // The regions Blender shows, by their polls and flags (N, View > Sidebar), with their heights.
  let heights = {};
  const shown = (type) => type in heights && (Number(type) === RGN_TYPE_HUD || !!regionOf(Number(type)));

  // Lays the regions out from their elements, once the area shows: a region keeps its view's zoom as it grows, so one
  // laid out with no size first would show the whole of its space's range. The first time, the space makes what its
  // regions read (Area.refresh). A hidden area shows no region.
  let made = false, freed = false;
  const showing = () => !freed && section.clientWidth > 0;
  const layout = () => {
    if (freed || !elements[RGN_TYPE_WINDOW] || (!made && !showing())) return;
    const rects = {};
    if (showing()) for (const [type, element] of Object.entries(elements)) if (element?.isConnected && !element.hidden && (Number(type) === RGN_TYPE_HEADER ? element.checkVisibility() : shown(type))) rects[type] = Number(type) === RGN_TYPE_HEADER || element.closest('.bl-area-bar') ? headerRect(element) : pageRect(element);
    area.layout(pageRect(section), rects);
    if (made) return;
    made = true;
    // An operator's File Browser is set up already (fileselect_area_set); its refresh is the window's.
    if (!window) area.refresh();
    if (Object.keys(unsettled).length) inOwnArea((struct) => setAreaSettings(struct, unsettled));
  };
  // What Blender's code shows of the module's gaps is told once, and the region stays as it was.
  // Out of the region's layout, which its size must not change.
  const drawing = () => { const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'absolute top-0 left-0'); return svg; };
  const failed = new Set();
  const recording = (type) => {
    try {
      const { draw, ...rest } = area.draw(type);
      return { ...rest, draw: type === RGN_TYPE_WINDOW && OVERLAY.has(name) ? [...draw, ...area.draw(type, true).draw] : draw };
    } catch (error) {
      if (!failed.has(type)) windowReport('WARNING', `Part of the ${editorType(uiType).label} does not draw: ${error.message}`);
      failed.add(type);
      return null;
    }
  };
  const drawCanvas = (type) => {
    const element = elements[type], { width, height } = element.getBoundingClientRect();
    if (!width || !height) return;
    if (type === RGN_TYPE_WINDOW && pageMain) return drawn(element);
    const blenders = recording(type);
    if (blenders) {
      const ctx = new SvgContext(width, height);
      drawRecording(ctx, blenders, { height, view: VIEWS[name] === type });
      ctx.flush(canvases[type]);
      renames[type] ??= blenders.buttons.find(isRename) && markRaw({ ...blenders.buttons.find(isRename), bottom: height });
      laidOver[type] = blenders.draw.filter(({ op }) => op === 'layout').map((block) => ({ ...block, bottom: height }));
    }
    if (type === RGN_TYPE_WINDOW) drawn(element);
  };
  // The buttons a drawn region's own draw makes (a channel's toggles), found in a draw of it as it is now and pressed as
  // Blender's handlers press them; an operator's runs. Whether there was one.
  const pressDrawn = (type, e) => {
    const { left, bottom } = elements[type].getBoundingClientRect(), button = buttonAt(area.draw(type), e.clientX - left, bottom - e.clientY);
    if (!button || [BUT_LABEL, BUT_TEXT].includes(button.type)) return false;
    if (button.operator) run(operatorIdname(button.operator), {}, e);
    else {
      area.inContext(type, (C) => x.region_button_press(C, button.index, -1, modifiers(e)));
      edited(changedData);
      refresh();
    }
    return true;
  };
  // Return applies a rename, Escape leaves it, in the draw of the region as it is now.
  const finishRename = (type, value) => {
    if (!renames[type]) return;
    const text = value === renames[type].text ? null : value;
    renames[type] = null;
    const end = (apply) => {
      const index = area.draw(type).buttons.find(isRename)?.index;
      if (index !== undefined) area.inContext(type, (C) => apply((p) => x.region_button_text(C, index, p)));
    };
    if (text !== null) end((set) => withString(text, set));
    // A channel's stays in its rename until it is left.
    end((set) => set(0));
    if (text !== null) edited(changedData);
    refresh();
    section.focus({ preventScroll: true });
  };
  const renameField = (type, { rect: [x0, y0, x1, y1], text, maxlength, bottom }) => h('input', {
    class: 'bl-area-layout bl-field absolute z-1', value: text, maxlength: maxlength - 1,
    style: { left: x0 + 'px', top: bottom - y1 + 'px', width: x1 - x0 + 'px', height: y1 - y0 + 'px' },
    // Once the press that began it has given the area the focus.
    onVnodeMounted: ({ el }) => setTimeout(() => { el.focus(); el.select(); }),
    onKeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') finishRename(type, e.target.value); else if (e.key === 'Escape') finishRename(type, null); },
    onBlur: (e) => finishRename(type, e.target.value),
  });
  let colors = !FOOTAGE.has(name);
  const drawMain = () => {
    if (!elements[RGN_TYPE_WINDOW] || !showing()) return;
    layout();
    if (!colors) return void colorManagementFiles().then(() => { colors = true; tagRedraw(); });
    for (const type of DRAWN) if (elements[type]?.isConnected && shown(type)) drawCanvas(type);
  };
  // An area that does not show draws nothing; it draws when it shows again (resized). One an operator closed as it
  // finished (the File Browser's window) is gone, though the window may still tell it so.
  const refresh = () => { if (!showing()) return; layout(); if (toolbar) area.ensureTool(); if (respaced) area.refresh(); state.revision++; toolbar?.draw(); drawMain(); };
  // A redraw at the next frame, as ED_area_tag_redraw leaves it to the window's draw, however often it is tagged.
  let tagged = 0;
  const tagRedraw = () => { tagged ||= requestAnimationFrame(() => { tagged = 0; refresh(); }); };

  // The keymaps the region at a point runs now (the main region, or the preview shown in its place or beside it), for
  // what the page runs and the shortcuts its menus show.
  const inPreview = ({ x, y } = {}) => {
    if (!shown(RGN_TYPE_PREVIEW) || !shown(RGN_TYPE_WINDOW)) return shown(RGN_TYPE_PREVIEW);
    const { left, right, top, bottom } = elements[RGN_TYPE_PREVIEW].getBoundingClientRect();
    return x >= left && x < right && y >= top && y < bottom;
  };
  const keymapNames = (event) => [...python(({ space_data: data }) => REGION_KEYMAPS[name]?.(data, inPreview(event)) ?? []).filter(Boolean),
    ...keymaps.filter((keymap) => !ONE_REGION.has(keymap)), 'Frames', 'Screen', 'Window'];
  // This editor as the context area.
  const context = {
    space: name,
    inContext: (fn) => area.inContext(RGN_TYPE_WINDOW, fn),
    get ui() { return regionUI(RGN_TYPE_WINDOW); },
    ...own,
  };
  const run = (idname, props = {}, event = {}) => {
    inArea(context, () => invokeOperator(idname, props, event));
    // The events it queued (the File Browser's execute) are handled now, as after the window's own input.
    tick();
    refresh();
  };
  const uis = {};
  const regionUI = (type) => (uis[type] ??= markRaw({
    inContext: (fn) => area.inContext(type, fn),
    // Read while drawing, it draws again after an edit.
    get edits() { return state.revision; },
    refresh,
    // An operator's File Browser edits the operator, no data.
    undoPush: (label, button) => { if (!window && makesUndo(button)) edited(changedData); },
    adjust,
    unavailable: (idname) => inArea(context, () => unavailableReason(idname)),
    run,
    keys: (idname, props) => blenderKeys(keymapNames(), idname, props),
    panelClosed: (id, closed) => area.inContext(type, (C) => panelClosedSet(C, id, closed)),
    // The operator an item's drag calls runs from there; any other drag (an asset's) goes on in Blender's window, which drops it.
    dragged(b, e) {
      const call = area.inContext(type, (C) => viewItemDrag(C, b));
      if (call) run(call.operator, Object.fromEntries(Object.entries(call.properties).filter(([, value]) => value !== null)), { type: 'leftmouse', value: 'PRESS', x: e.clientX, y: e.clientY, clientX: e.clientX, clientY: e.clientY, invoke: true });
      else section.setPointerCapture(e.pointerId);
    },
    button: (b) => blenderButton(area, type, b, () => { if (!window && makesUndo(b)) edited(changedData); refresh(); }),
    report,
  }));
  // Blender's scripts in a region's context: fn(context).
  const python = (fn, type = RGN_TYPE_WINDOW) => area.inContext(type, (C) => inPythonContext(C, () => fn(contextStruct())));
  const toolbar = tools && regionOf(RGN_TYPE_TOOLS) && createToolbar({
    panel: tools, run: (idname, props) => run(idname, props),
    python: (fn) => python(fn, RGN_TYPE_TOOLS),
    keys: (idname, props, strict) => blenderKeys(keymapNames(), idname, props, strict),
  });
  if (toolbar) elements[RGN_TYPE_TOOLS] = toolbar.el;
  // Its screen's settings, in the space's screen's context: its region flags are found through it (rna_area_from_space).
  // Those its space cannot have before its first refresh are set after it.
  let unsettled = {};
  const setPlace = (at) => {
    if (!at) return;
    const later = settle(at);
    if (!later) return;
    if (!made) unsettled = later;
    // Laid out once the page has the screen's areas in place.
    tagRedraw();
  };

  const showRegion = (setting) => { python(({ space_data: data }) => { data[setting] = true; }); refresh(); };

  // Blender lays a region out once it has its rectangle (from its element, after the first render).
  // One ref callback per region, so a render does not detach and attach its element again.
  const refs = {};
  const regionRef = (type) => (refs[type] ??= (el) => { if (el && !elements[type]) queueMicrotask(() => state.revision++); elements[type] = el; });
  const region = (type, className, content, style) => h('div', { key: type, class: className, style, ref: regionRef(type) }, elements[type] && made ? content() : []);
  const drawnHeaders = {};
  // `edge`: a header over the main region, and where it belongs (button-sections.js).
  const headerTrees = (type, edge) => keepDrawn(drawnHeaders[type] ??= {}, shownTrees(area.inContext(type, (C) => regionHeader(C)) ?? [], type),
    (trees) => [edge && buttonSections(trees, unitsAcross(elements[type]), edge), ...trees.map((tree) => h(BlockView, { tree, ui: regionUI(type), header: true }))]);
  const bar = (type) => region(type, 'bl-ui bl-area-header flex min-w-0 flex-1 items-center', () => headerTrees(type));
  // A region its type draws of blocks it lays out itself (the Spreadsheet's row count): its background, and the blocks
  // over it by the shared renderer.
  const blocks = (type) => region(type, 'bl-ui relative min-w-0 flex-1', () => {
    const { height } = elements[type].getBoundingClientRect(), { draw } = (height && recording(type)) || { draw: [] };
    const background = draw.find((op) => op.op === 'clear')?.color;
    return [
      background && h('div', { class: 'absolute inset-0', style: { background: `rgb(${background.slice(0, 3).map((c) => Math.round(c * 255)).join(' ')})` } }),
      ...draw.filter((op) => op.op === 'layout').map(({ rect: [x0, , x1, y1], layout: trees }) => h('div', {
        class: 'absolute flex items-center', style: { left: x0 + 'px', top: height - y1 + 'px', width: x1 - x0 + 'px' },
      }, trees.map((tree) => h(BlockView, { tree, ui: regionUI(type) })))),
    ];
  });
  // A footer Blender's scripts lay out as a header (TEXT_HT_footer), else one its region type draws.
  let scripted = null;
  const footer = () => {
    if (made) scripted ??= !!area.inContext(RGN_TYPE_FOOTER, (C) => regionHeader(C))?.length;
    return h('div', { class: ['bl-area-footer flex h-(--bl-header-h) shrink-0', scripted && 'bl-area-bar bg-header'] }, [scripted ? bar(RGN_TYPE_FOOTER) : blocks(RGN_TYPE_FOOTER)]);
  };
  // A drawn region draws again at each size it gets (a region beside it opened or closed).
  const drawnSize = new ResizeObserver(() => drawMain());
  // A press invokes the button's operator as its gizmo does, which runs in Blender's window until the release.
  const navigate = (idname, props = {}) => ({ 'data-blender': idname, type: 'button', class: 'bl-icon-button', onPointerdown: (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    section.setPointerCapture(e.pointerId);
    runWindow((w) => { w.event('pointermove', [e.clientX, e.clientY]); return w.invoke(area, idname, props, NAVIGATE[name].region); }, { area: context, status: () => area.status });
  } });
  const navigation = () => made && python(({ space_data: data }) => data.show_gizmo && data.show_gizmo_navigate) && h('div', { class: 'bl-ui bl-area-layout nav-buttons is-2d' }, [
    h('button', { ...navigate(NAVIGATE[name].zoom, { use_cursor_init: false }), title: 'Zoom in/out in the view (drag)' }, icon('VIEW_ZOOM')),
    h('button', { ...navigate(NAVIGATE[name].pan), title: 'Move the view (drag)' }, icon('VIEW_PAN')),
  ]);
  // A region drawn whole: Blender's drawing over what Babylon draws under it.
  const canvas = (type, className, style) => h('div', { key: type, class: className, style, ref: (refs[type] ??= (el) => {
    if (el && el !== elements[type]) {
      if (!pageMain || type !== RGN_TYPE_WINDOW) el.append(canvases[type] ??= drawing());
      drawnSize.observe(el);
    }
    elements[type] = el;
  }) }, [renames[type] && renameField(type, renames[type]), ...(laidOver[type] ?? []).map(({ rect: [x0, , x1, y1], layout: trees, bottom }) => h('div', {
    class: 'bl-area-layout absolute z-1 flex items-center', style: { left: x0 + 'px', top: bottom - y1 + 'px', width: x1 - x0 + 'px' },
  }, trees.map((tree) => h(BlockView, { tree: tree.kind === 'root' ? { ...tree, kind: 'placed' } : tree, ui: regionUI(type) })))), NAVIGATE[name]?.region === type && navigation()]);
  // A region of panels (ED_region_panels), a side one's with the tabs of its categories where it has some.
  const panels = (type) => region(type, ['bl-ui bl-side-region relative flex min-w-0 flex-1 bg-region', regionOf(type).edge === 'left' && 'bl-left-region flex-row-reverse'], () => {
    const laidOut = area.inContext(type, (C) => regionPanels(C));
    return regionOf(type).units && laidOut.categories?.length ? sidebarView(regionUI(type)) : [h('div', { class: 'min-w-0 flex-1 overflow-y-auto' }, [h(PanelsView, { panels: laidOut.panels, ui: regionUI(type) })])];
  });
  const wide = ({ units }) => units && { width: `calc(var(--bl-row) * ${units})` };
  const side = (each) => {
    const { type } = each;
    if (type === RGN_TYPE_TOOL_HEADER) return h('div', { class: 'bl-area-bar flex h-(--bl-header-h) shrink-0 bg-header' }, [bar(type)]);
    if (type === RGN_TYPE_TOOLS && toolbar) return h('div', { key: 'toolbar', class: 'bl-area-view relative shrink-0 bg-region', style: { width: toolbar.el.style.width }, ref: (el) => { if (el && toolbar.el.parentElement !== el) el.append(toolbar.el); } });
    const width = wide(each);
    if (DRAWN.includes(type)) return canvas(type, ['relative shrink-0 overflow-hidden', type === RGN_TYPE_PREVIEW && 'flex-1'], width ?? (type === RGN_TYPE_SCRUBBING && { height: `${heights[type]}px` }));
    return h('div', { key: type, class: 'bl-area-side flex shrink-0', style: width }, [panels(type)]);
  };
  const along = (edge) => regions.filter((each) => each.edge === edge && isSide(each) && shown(each.type)).map(side);
  // The asset shelf (RGN_TYPE_ASSET_SHELF and its header), at Blender's heights; its layout may start reading an asset
  // library, a job of the window's.
  const shelf = () => shown(RGN_TYPE_ASSET_SHELF) && h('div', { class: 'bl-ui bl-asset-shelf', 'aria-label': 'Asset Shelf' }, [
    region(RGN_TYPE_ASSET_SHELF_HEADER, 'bl-asset-shelf-header', () => headerTrees(RGN_TYPE_ASSET_SHELF_HEADER, 'bottom'), { height: `${heights[RGN_TYPE_ASSET_SHELF_HEADER] ?? 0}px` }),
    region(RGN_TYPE_ASSET_SHELF, 'bl-asset-shelf-main', () => {
      const trees = area.inContext(RGN_TYPE_ASSET_SHELF, (C) => regionLayout(C)) ?? [];
      ticking();
      return trees.map((tree) => h(BlockView, { tree, ui: regionUI(RGN_TYPE_ASSET_SHELF) }));
    }, { height: `${heights[RGN_TYPE_ASSET_SHELF]}px` }),
  ]);
  const over = (type) => shown(type) && regionOf(type).overlap;
  // Some views of a space show its preview region in place of the main one (the Movie Clip Editor's graph).
  const preview = () => shown(RGN_TYPE_PREVIEW) && !regionOf(RGN_TYPE_PREVIEW).edge;

  const app = createApp({
    render() {
      void state.revision;
      heights = area.regionsShown([...regions.map(({ type }) => type).filter((type) => type !== RGN_TYPE_HEADER), RGN_TYPE_HUD]);
      if (toolbar) toolbar.el.hidden = !shown(RGN_TYPE_TOOLS);
      layout();
      const headerView = headerHost === false ? [] : [bar(RGN_TYPE_HEADER), headerEnd()];
      return h('div', { class: 'bl-ui flex h-full min-h-0 select-none flex-col', 'data-blender': name, 'data-editor': uiType }, [
        ...(headerHost ? [h(Teleport, { to: headerHost }, headerView)] : headerView),
        h('div', { class: 'relative flex min-h-0 flex-1' }, [
          ...along('left'),
          h('div', { class: 'flex min-w-0 flex-1 flex-col' }, [
            ...along('top'),
            h('div', { key: 'view', class: ['bl-area-view relative min-h-0 flex-1 overflow-hidden', over(RGN_TYPE_TOOL_HEADER) && 'tool-header-shown', over(RGN_TYPE_UI) && 'sidebar-shown', !shown(RGN_TYPE_WINDOW) && !preview() && 'hidden'],
              style: over(RGN_TYPE_UI) && { '--bl-sidebar-w': wide(regionOf(RGN_TYPE_UI)).width },
              ref: (el) => { if (toolbar && regionOf(RGN_TYPE_TOOLS).overlap && el && toolbar.el.parentElement !== el) el.append(toolbar.el); } }, [
              canvas(RGN_TYPE_WINDOW, ['bl-area-main absolute inset-0', !shown(RGN_TYPE_WINDOW) && 'invisible']),
              preview() ? canvas(RGN_TYPE_PREVIEW, 'bl-area-main absolute inset-0') : null,
              over(RGN_TYPE_TOOL_HEADER) ? region(RGN_TYPE_TOOL_HEADER, 'bl-ui bl-tool-header', () => headerTrees(RGN_TYPE_TOOL_HEADER, 'top')) : null,
              over(RGN_TYPE_UI) ? region(RGN_TYPE_UI, 'bl-ui bl-sidebar', () => sidebarView(regionUI(RGN_TYPE_UI)), { ...wide(regionOf(RGN_TYPE_UI)), bottom: `${shelfHeight(heights)}px` }) : null,
              shelf() || null,
              shown(RGN_TYPE_HUD) ? region(RGN_TYPE_HUD, 'bl-area-layout bl-hud', () => [redoPanel(regionUI(RGN_TYPE_HUD))], redoPlace({ toolbar: regionOf(RGN_TYPE_TOOLS)?.overlap && toolbar?.el, shelf: elements[RGN_TYPE_ASSET_SHELF]?.parentElement })) : null,
            ]),
            ...along('bottom'),
          ]),
          ...along('right'),
          made ? h('div', { class: ['bl-area-layout contents', over(RGN_TYPE_TOOL_HEADER) && 'tool-header-shown'] }, regionTabs(area.hiddenRegions().filter(([type]) => regionOf(type)), showRegion)) : null,
        ]),
        shown(RGN_TYPE_FOOTER) ? footer() : null,
      ]);
    },
  });
  // Before it draws, so the first draw has its screen's regions.
  setPlace(place);
  app.mount(section);
  const brushCursor = name === 'IMAGE_EDITOR' ? createBrushCursor(section, { region: () => elements[RGN_TYPE_WINDOW], area: () => area }) : null;
  const inLayout = (e) => !!e.target.closest?.('.bl-area-layout');
  // Over the buttons in a drawn region the view still zooms and pans, and the pointer's place is Blender's too.
  const throughLayout = (e) => e.type === 'wheel' || e.button === 1 || (e.type === 'pointermove' && !(e.buttons & 1));
  const drawnAt = (e) => !inLayout(e) && DRAWN.find((type) => elements[type]?.contains(e.target));
  // Keys go to the area under the pointer, as Blender's do.
  section.tabIndex = -1;
  const entered = () => { if (!section.contains(document.activeElement)) section.focus({ preventScroll: true }); };
  // A drag in a drawn region keeps going to Blender off the area; the other regions' buttons take their own clicks.
  const pressed = (e) => { if (!pageInput() && drawnAt(e)) section.setPointerCapture?.(e.pointerId); };
  const noMenu = (e) => e.preventDefault();
  // Its screen's settings, each time the screen is switched to (screen/dock.js).
  const placed = ({ detail }) => setPlace(detail);
  const listeners = { pointerenter: entered, pointerdown: pressed, contextmenu: noMenu, 'editor-place': placed };
  for (const [type, listener] of Object.entries(listeners)) section.addEventListener(type, listener);
  const resized = new ResizeObserver(() => refresh());
  resized.observe(section);
  state.revision++;

  const pageKeys = keymapHandler(keymapNames), keys = (event) => inArea(context, () => pageKeys(event));
  // The regions beside the main one that the page lays out itself (panels, a drawn footer's blocks) take their own
  // pointer input.
  const pageRegions = () => regions.filter((each) => (isSide(each) || each.type === RGN_TYPE_FOOTER && !scripted) && !DRAWN.includes(each.type)).map(({ type }) => elements[type]);
  const unregister = registerArea({
    element: section,
    area,
    context,
    window,
    layout,
    takes: (native) => (!pageInput() || !!windowModal()) && (!(native instanceof MouseEvent) || ((!inLayout(native) || throughLayout(native)) && !pageRegions().some((element) => element?.contains(native.target)))),
    button: (native) => { const type = !pageMain && native.button === 0 && drawnAt(native); return !!type && type !== RGN_TYPE_WINDOW && pressDrawn(type, native); },
    // A region with no element yet is one that starts to show.
    redraw: (types) => (types.some((type) => !DRAWN.includes(type) || !elements[type]) ? refresh() : drawMain()),
    ran: changedData,
    finished: (operators) => { finished(operators); refresh(); },
    keys,
  });
  return {
    area,
    context,
    ui: regionUI(RGN_TYPE_HEADER),
    refresh,
    // The regions around the main one, drawn again.
    redrawBars: () => { state.revision++; },
    tagRedraw,
    inContext: (fn) => area.inContext(RGN_TYPE_WINDOW, fn),
    python,
    dispose() {
      freed = true;
      settle.end();
      cancelAnimationFrame(tagged);
      unregister();
      for (const [type, listener] of Object.entries(listeners)) section.removeEventListener(type, listener);
      resized.disconnect();
      drawnSize.disconnect();
      brushCursor?.dispose();
      app.unmount();
      toolbar?.dispose();
      area.free();
    },
  };
}
