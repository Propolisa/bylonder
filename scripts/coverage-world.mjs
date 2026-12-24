// Blender's module in Node, without a page, in the states of each of Blender's editors and modes that
// scripts/coverage.mjs draws and tries operators in. Importing this starts the module.
import { readFileSync } from 'node:fs';
import { blenderMain, blenderModule, datafiles, newOperator } from '../src/bmesh/bmesh-wasm.js';
import '../src/python/bpy_interface.js';
import { blendData, contextStruct, pointerStruct, setContextPointer, structFind } from '../src/python/bpy_rna.js';
import { files } from '../src/port/wasm.js';
import { loadKeyconfig } from '../src/windowmanager/wm-window.js';
import { blenderWindow } from '../src/windowmanager/wm-areas.js';
import '../src/editors/interface/region-draw.js';
import '../src/blenkernel/animation/anim-blender.js';
import { regionPanels } from '../src/editors/interface/ui-tree.js';

const { exports: x, withArrays, withString } = blenderModule;
const WINDOW = 0, HEADER = 1, CHANNELS = 2, UI = 4, TOOLS = 5, PREVIEW = 7;
const SPACES = { VIEW_3D: 1, GRAPH_EDITOR: 2, OUTLINER: 3, PROPERTIES: 4, FILE_BROWSER: 5, IMAGE_EDITOR: 6, INFO: 7, SEQUENCE_EDITOR: 8, TEXT_EDITOR: 9,
  DOPESHEET_EDITOR: 12, NLA_EDITOR: 13, NODE_EDITOR: 16, CONSOLE: 18, PREFERENCES: 19, CLIP_EDITOR: 20, TOPBAR: 21, SPREADSHEET: 23 };
const ID_OB = 'O'.charCodeAt(0) | ('B'.charCodeAt(0) << 8);
const RECT = { x: 0, y: 0, width: 1200, height: 800 };
const TOP_VIEW = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1], winmat: [0.2, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, -0.02, 0, 0, 0, 0, 1], persp: false };

await datafiles;
globalThis.innerWidth ??= RECT.width;
globalThis.innerHeight ??= RECT.height;
export const main = blenderMain();
setContextPointer(main.C);
blenderWindow().size = RECT;
loadKeyconfig(main.C);
main.undoInit();
const data = blendData();
const context = () => contextStruct(main.C), scene = () => context().scene;

// What went wrong making a state: a step that threw or did not finish.
let faults, area;
const attempt = (step, fn) => {
  try {
    return fn();
  } catch (error) {
    faults.push(`${step}: ${error.__args__?.[0] ?? error.message ?? error}`);
  }
};
const finish = (idname, result) => { if (result.status !== 4) faults.push(`${idname}: status ${result.status} ${result.report ?? ''}`); };
const run = (idname, props = {}) => attempt(idname, () => finish(idname, main.run(idname, props)));
// An operator in the state's area.
const act = (idname, props) => attempt(idname, () => area.inContext(WINDOW, () => finish(idname, main.run(idname, props))));
const mode = (name) => act('object.mode_set', { mode: name });
const selectAll = (type) => act(`${type}.select_all`, { action: 'SELECT' });
const active = () => context().active_object;
const added = (idname, props) => { run(idname, props); main.evaluate(); return active(); };
const cube = () => added('mesh.primitive_cube_add', { size: 2 });

// An area of a space type, made for a subtype (its editor type's), its space set up by `settings`.
function open(space, { subtype, settings, regions = {} } = {}) {
  area = blenderWindow().area(SPACES[space], subtype);
  const layout = { [WINDOW]: { x: 200, y: 60, width: 700, height: 700 }, [HEADER]: { x: 0, y: 0, width: 1200, height: 26 }, [UI]: { x: 900, y: 60, width: 300, height: 700 },
    ...(space === 'VIEW_3D' && { [TOOLS]: { x: 0, y: 60, width: 60, height: 700 } }), ...regions };
  area.layout(RECT, layout);
  area.regions = Object.keys(layout).map(Number);
  if (space === 'VIEW_3D') area.view3d = TOP_VIEW;
  area.space = pointerStruct(structFind('Area'), 0, area.pointer).spaces.active;
  if (settings) attempt('settings', () => settings(area.space));
  return area;
}
const CHANNEL_LIST = { [CHANNELS]: { x: 0, y: 60, width: 200, height: 700 } };
const view3d = (add, name, after) => () => { open('VIEW_3D'); add(); if (name) mode(name); after?.(); };
const adds = (idname, props) => () => added(idname, props);
const strokes = adds('object.grease_pencil_add', { type: 'STROKE' });
const hairCurves = () => { cube(); added('object.curves_empty_hair_add'); };

function keyed() {
  const ob = cube();
  for (const [frame, value] of [[1, 0], [20, 2], [40, 1]]) {
    scene().frame_set(frame);
    ob.location = [value, 0, 0];
    run('anim.keyframe_insert_by_name', { type: 'Location' });
  }
  main.evaluate();
  return ob;
}
const image = () => data.images.new('Image', 64, 64);
const imageEditor = (ui, after) => () => { const shown = image(); open('IMAGE_EDITOR', { settings: (space) => { space.image = shown; space.mode = ui; } }); after?.(); };
function nodeEditor(type, tree) {
  open('NODE_EDITOR', { settings: (space) => { space.tree_type = type; const shown = tree(); if (!space.node_tree) space.node_tree = shown; } });
  selectAll('node');
}
const nodeGroup = (type, nodes) => { const group = data.node_groups.new('Nodes', type); nodes.forEach((node) => group.nodes.new(node)); return group; };
function sequencer(settings) {
  cube();
  scene().sequence_editor_create();
  context().workspace.sequencer_scene = scene();
  open('SEQUENCE_EDITOR', { settings, regions: { ...CHANNEL_LIST, ...(settings && { [PREVIEW]: { x: 0, y: 60, width: 900, height: 700 } }) } });
  act('sequencer.effect_strip_add', { type: 'COLOR', frame_start: 1, channel: 1, length: 50 });
  act('sequencer.effect_strip_add', { type: 'ADJUSTMENT', frame_start: 60, channel: 2, length: 50 });
  selectAll('sequencer');
}
const outliner = (settings) => () => { cube(); added('object.empty_add'); open('OUTLINER', { settings }); x.outliner_area_init(area.pointer); attempt('draw', () => area.draw(WINDOW)); selectAll('outliner'); };
const panels = () => attempt('panels', () => area.inContext(WINDOW, (C) => regionPanels(C)));

// Each state: the context of Blender's surface it is one of (an editor's ui_type, a 3D View's mode; null for one the
// surface leaves out), and what makes it from an empty scene.
const STATE = {
  object: ['VIEW_3D:OBJECT', view3d(() => { ['object.camera_add', 'object.light_add', 'object.empty_add'].forEach((idname) => added(idname)); cube(); run('object.select_all', { action: 'SELECT' }); })],
  edit_mesh: ['VIEW_3D:EDIT', view3d(() => { const ob = cube(); run('object.material_slot_add'); ob.vertex_groups.new(); run('object.shape_key_add'); }, 'EDIT', () => selectAll('mesh'))],
  edit_curve: ['VIEW_3D:EDIT_CURVE', view3d(adds('curve.primitive_bezier_curve_add'), 'EDIT', () => selectAll('curve'))],
  edit_surface: ['VIEW_3D:EDIT_SURFACE', view3d(adds('surface.primitive_nurbs_surface_surface_add'), 'EDIT', () => selectAll('curve'))],
  edit_text: ['VIEW_3D:EDIT_TEXT', view3d(adds('object.text_add'), 'EDIT')],
  edit_curves: ['VIEW_3D:EDIT_CURVES', view3d(hairCurves, 'EDIT')],
  sculpt_curves: ['VIEW_3D:SCULPT_CURVES', view3d(hairCurves, 'SCULPT_CURVES')],
  edit_lattice: ['VIEW_3D:EDIT_LATTICE', view3d(adds('object.add', { type: 'LATTICE' }), 'EDIT')],
  edit_metaball: ['VIEW_3D:EDIT_METABALL', view3d(adds('object.metaball_add', { type: 'BALL' }), 'EDIT')],
  edit_armature: ['VIEW_3D:EDIT_ARMATURE', view3d(adds('object.armature_add'), 'EDIT', () => { selectAll('armature'); act('armature.extrude_move'); selectAll('armature'); })],
  pose: ['VIEW_3D:POSE', view3d(adds('object.armature_add'), 'POSE', () => { selectAll('pose'); act('pose.constraint_add', { type: 'IK' }); })],
  sculpt: ['VIEW_3D:SCULPT', view3d(cube, 'EDIT', () => { act('mesh.subdivide', { number_cuts: 6 }); mode('OBJECT'); mode('SCULPT'); })],
  vertex_paint: ['VIEW_3D:VERTEX_PAINT', view3d(cube, 'VERTEX_PAINT')],
  weight_paint: ['VIEW_3D:WEIGHT_PAINT', view3d(cube, 'WEIGHT_PAINT')],
  texture_paint: ['VIEW_3D:TEXTURE_PAINT', view3d(() => cube().data.materials.append(data.materials.new('Material')), 'TEXTURE_PAINT')],
  particle_edit: ['VIEW_3D:PARTICLE', view3d(() => { cube(); run('object.particle_system_add'); Object.assign(data.particles[data.particles.length - 1], { type: 'HAIR', count: 20 }); main.evaluate(); }, 'PARTICLE_EDIT')],
  edit_pointcloud: [null, view3d(adds('object.pointcloud_random_add'), 'EDIT')],
  gp_edit: ['VIEW_3D:EDIT_GREASE_PENCIL', view3d(strokes, 'EDIT', () => selectAll('grease_pencil'))],
  gp_draw: ['VIEW_3D:PAINT_GREASE_PENCIL', view3d(strokes, 'PAINT_GREASE_PENCIL')],
  gp_sculpt: ['VIEW_3D:SCULPT_GREASE_PENCIL', view3d(strokes, 'SCULPT_GREASE_PENCIL')],
  gp_weight: ['VIEW_3D:WEIGHT_GREASE_PENCIL', view3d(strokes, 'WEIGHT_GREASE_PENCIL')],
  gp_vertex: ['VIEW_3D:VERTEX_GREASE_PENCIL', view3d(strokes, 'VERTEX_GREASE_PENCIL')],
  shader_nodes: ['ShaderNodeTree', () => { const material = data.materials.new('Material'); material.use_nodes = true; cube().data.materials.append(material); nodeEditor('ShaderNodeTree', () => material.node_tree); }],
  geometry_nodes: ['GeometryNodeTree', () => {
    const ob = cube();
    run('object.modifier_add', { type: 'NODES' });
    nodeEditor('GeometryNodeTree', () => (ob.modifiers[0].node_group = nodeGroup('GeometryNodeTree', ['GeometryNodeMeshCube', 'GeometryNodeTransform'])));
  }],
  compositor_nodes: ['CompositorNodeTree', () => { cube(); nodeEditor('CompositorNodeTree', () => (scene().compositing_node_group = nodeGroup('CompositorNodeTree', ['CompositorNodeBlur', 'CompositorNodeRLayers']))); }],
  graph: ['FCURVES', () => { keyed(); open('GRAPH_EDITOR', { regions: CHANNEL_LIST }); selectAll('graph'); }],
  graph_drivers: ['DRIVERS', () => {
    cube();
    withString('location', (path) => x.anim_driver_add(main.ids(ID_OB).at(-1), path, 0, 2));
    main.evaluate();
    open('GRAPH_EDITOR', { regions: CHANNEL_LIST, settings: (space) => { space.mode = 'DRIVERS'; } });
    selectAll('graph');
  }],
  action: ['DOPESHEET', () => { keyed(); open('DOPESHEET_EDITOR', { regions: CHANNEL_LIST, settings: (space) => { space.mode = 'ACTION'; } }); selectAll('action'); }],
  timeline: ['TIMELINE', () => { keyed(); run('marker.add'); open('DOPESHEET_EDITOR', { regions: CHANNEL_LIST, settings: (space) => { space.mode = 'TIMELINE'; } }); }],
  nla: ['NLA_EDITOR', () => {
    const { animation_data } = keyed(), strip = animation_data.nla_tracks.new().strips.new('Strip', 1, animation_data.action);
    animation_data.action = null;
    strip.select = true;
    main.evaluate();
    open('NLA_EDITOR', { regions: CHANNEL_LIST });
    selectAll('nla');
  }],
  sequencer: ['SEQUENCE_EDITOR', () => sequencer()],
  sequencer_preview: ['SEQUENCE_EDITOR', () => sequencer((space) => { space.view_type = 'PREVIEW'; })],
  image: ['IMAGE_EDITOR', imageEditor('VIEW')],
  image_paint: ['IMAGE_EDITOR', imageEditor('PAINT')],
  image_mask: ['IMAGE_EDITOR', imageEditor('MASK', () => { act('mask.new'); act('mask.primitive_circle_add', { size: 100 }); selectAll('mask'); })],
  uv: ['UV', () => { cube(); run('object.mode_set', { mode: 'EDIT' }); run('mesh.select_all', { action: 'SELECT' }); imageEditor('UV', () => selectAll('uv'))(); }],
  clip: ['CLIP_EDITOR', () => {
    files.set('/tmp/clip.png', new Uint8Array(readFileSync(new URL('../public/logo/bylonder-32.png', import.meta.url))));
    const clip = data.movieclips.load('/tmp/clip.png');
    open('CLIP_EDITOR', { settings: (space) => { space.clip = clip; } });
    act('clip.add_marker', { location: [0.5, 0.5] });
    selectAll('clip');
  }],
  text: ['TEXT_EDITOR', () => { const text = data.texts.new('Text'); text.from_string('import bpy\nprint(1)\n'); open('TEXT_EDITOR', { settings: (space) => { space.text = text; } }); }],
  console: ['CONSOLE', () => open('CONSOLE')],
  // Without any editor's own data: what polls here polls everywhere.
  info: ['INFO', () => open('INFO')],
  outliner: ['OUTLINER', outliner()],
  outliner_blend: ['OUTLINER', outliner((space) => { space.display_mode = 'LIBRARIES'; })],
  properties: ['PROPERTIES', () => {
    const ob = cube();
    run('object.modifier_add', { type: 'SUBSURF' });
    run('object.constraint_add', { type: 'COPY_LOCATION' });
    ['object.particle_system_add', 'rigidbody.object_add', 'object.material_slot_add', 'object.shape_key_add'].forEach((idname) => run(idname));
    ob.vertex_groups.new();
    open('PROPERTIES');
    panels();
  }],
  preferences: ['PREFERENCES', () => { open('PREFERENCES'); panels(); }],
  spreadsheet: ['SPREADSHEET', () => { cube(); open('SPREADSHEET'); attempt('draw', () => area.draw(WINDOW)); }],
  files: ['FILES', () => { files.set('/tmp/a.txt', new Uint8Array(3)); open('FILE_BROWSER'); attempt('draw', () => area.draw(WINDOW)); }],
  assets: ['ASSETS', () => { open('FILE_BROWSER', { subtype: 1 }); attempt('draw', () => area.draw(WINDOW)); }],
  topbar: ['TOPBAR', () => { cube(); open('TOPBAR'); }],
};
export const STATES = Object.fromEntries(Object.entries(STATE).map(([name, [of]]) => [name, of]));

/** What an operator's type tells: a macro's `steps`, and by name its enum and text properties (`values`: an enum's items,
 * whatever the context, or null for a text). One with a property of its own called `properties` hides them: it has none. */
export function operatorType(idname) {
  const op = newOperator(idname), { macros, properties } = pointerStruct(structFind('Operator'), 0, op);
  try {
    return {
      steps: [...(macros ?? [])].map((step) => step.bl_idname.replace(/^(\w+?)_OT_/, (_, prefix) => prefix.toLowerCase() + '.')),
      values: new Map([...(properties?.bl_rna?.properties ?? [])].filter((p) => ['ENUM', 'STRING'].includes(p.type))
        .map((p) => [p.identifier, p.type === 'ENUM' ? new Set([...p.enum_items_static].map((item) => item.identifier)) : null])),
    };
  } finally {
    x.operator_free(op);
  }
}

/** Makes a state: its area (with `regions`, the region types laid out) and what went wrong making it. */
export function build(name) {
  faults = [];
  main.view = { ...TOP_VIEW, winx: 700, winy: 700 };
  attempt(name, STATE[name][1]);
  attempt('evaluate', () => main.evaluate());
  main.undoInit();
  return { area, faults };
}
/** The blocks of the module's memory JS keeps for what it passes, grown as far as an operator will need them, so that memory
 * put back later (coverage-sweep.mjs) still holds them. */
export function growScratch() {
  const large = data.images.new('Large', 256, 256);
  void [...large.pixels];
  data.images.remove(large);
  withArrays([new Uint8Array(1 << 22)], () => {});
}
/** Leaves the state's mode, so another can be made in the same scene. */
export function leave() {
  if (active() && active().mode !== 'OBJECT') main.run('object.mode_set', { mode: 'OBJECT' });
}
