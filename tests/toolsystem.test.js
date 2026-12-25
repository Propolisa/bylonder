// The tool system (windowmanager/wm-toolsystem.js): Blender's own tool definitions (space_toolsystem_toolbar.py,
// transpiled) list the 3D View's tools per mode as Blender does, Blender's Python sets the active tool in the
// workspace's tools in Main (WorkSpace.tools, wm_toolsystem.cc), W cycles the select tools, and the active tool's keymap
// runs before the 3D View's with the settings the tool stores.
import assert from 'node:assert/strict';
import { BlenderMain, OPERATOR_CANCELLED } from '../src/bmesh/bmesh-wasm.js';
import { setContextPointer } from '../src/python/bpy_rna.js';
import { Window, SPACE_VIEW3D, RGN_TYPE_WINDOW, loadKeyconfig } from '../src/windowmanager/wm-window.js';
import { createToolSystem } from '../src/windowmanager/wm-toolsystem.js';
import { keymapHandler } from '../src/windowmanager/keyconfig.js';
import { registerOperator, kw } from '../src/windowmanager/wm-operators.js';
import { boxRegion, lassoRegion, circleRegion } from '../src/editors/space_view3d/view3d-select.js';
import { blenderMain } from '../src/bmesh/bmesh-wasm.js';

// Blender's key configuration, as the app loads it at startup.
loadKeyconfig(blenderMain().C);

const blender = new BlenderMain();
setContextPointer(blender.C);
const area = new Window(blender).area(SPACE_VIEW3D);
area.layout({ x: 0, y: 0, width: 800, height: 600 }, { [RGN_TYPE_WINDOW]: { x: 0, y: 0, width: 800, height: 600 } });
blender.run('mesh.primitive_cube_add');
const contextMode = () => toolsystem.python((context) => context.mode), modeSet = (mode) => blender.run('object.mode_set', { mode });
const changes = [];
const toolsystem = createToolSystem({ inContext: (fn) => area.inContext(RGN_TYPE_WINDOW, fn), changed: () => changes.push(contextMode()) });
const world = { toolsystem };
const { panel } = toolsystem;
// The mode's tool in Main's workspace, as the scripts read it.
const workspaceTool = (mode = contextMode()) => toolsystem.python((context) => context.workspace.tools.from_space_view3d_mode(mode, kw({ create: false })));

// Blender's toolbar per mode: groups in parentheses, separators as -.
const listing = (mode) => [...panel.tools_from_context({ mode })]
  .map((item) => (item === null ? '-' : Array.isArray(item) ? `(${item.map((tool) => tool.idname).join(' ')})` : item.idname)).join(' ');
const COMMON = '(builtin.select builtin.select_box builtin.select_circle builtin.select_lasso) builtin.cursor - builtin.move builtin.rotate ' +
  '(builtin.scale builtin.scale_cage) builtin.transform - (builtin.annotate builtin.annotate_line builtin.annotate_polygon builtin.annotate_eraser) ' +
  'builtin.measure - (builtin.primitive_cube_add builtin.primitive_cone_add builtin.primitive_cylinder_add builtin.primitive_uv_sphere_add builtin.primitive_ico_sphere_add)';
assert.equal(listing('OBJECT'), COMMON + ' - (builtin.breakdowner builtin.push builtin.relax)');
assert.equal(listing('EDIT_MESH'), COMMON + ' - (builtin.extrude_region builtin.extrude_manifold builtin.extrude_along_normals ' +
  'builtin.extrude_individual builtin.extrude_to_cursor) builtin.inset_faces builtin.bevel (builtin.loop_cut builtin.offset_edge_loop_cut) ' +
  '(builtin.knife builtin.bisect) builtin.poly_build builtin.spin (builtin.smooth builtin.randomize) (builtin.edge_slide builtin.vertex_slide) ' +
  '(builtin.shrink_fatten builtin.push_pull) (builtin.shear builtin.to_sphere) (builtin.rip_region builtin.rip_edge)');

// The default tool is Select Box, set up by Blender's activate_by_id with its keymap and the select group's fallback.
const active = world.toolsystem.active('OBJECT');
assert.equal(active.idname, 'builtin.select_box');
assert.deepEqual(world.toolsystem.keymaps('OBJECT'), ['3D View Tool: Select Box']);
assert.equal(workspaceTool().idname, 'builtin.select_box', "the workspace's tool in Main");

// Drawing the toolbar (draw_cls, into a layout that only takes its calls) remembers each group's shown tool.
const layout = { column: () => layout, row: () => layout, label() {}, operator: () => ({}), operator_menu_hold: () => ({}) };
const drawToolbar = () => toolsystem.python((context) => panel.draw_cls(layout, context));
// wm.tool_set_by_id, as the toolbar's buttons and Blender's keymap run it: W cycles the select group.
// Blender redraws the toolbar after each change; a cycle goes on from the tool it shows.
const set = (props) => { const { status } = area.inContext(RGN_TYPE_WINDOW, () => blender.run('wm.tool_set_by_id', props)); drawToolbar(); return status; };
drawToolbar();
for (const expected of ['builtin.select_circle', 'builtin.select_lasso', 'builtin.select', 'builtin.select_box']) {
  set({ name: 'builtin.select_box', cycle: true });
  assert.equal(world.toolsystem.active('OBJECT').idname, expected);
}
set({ name: 'builtin.move' });
assert.equal(world.toolsystem.active('OBJECT').idname, 'builtin.move');
assert.equal(world.toolsystem.active('OBJECT').gizmo_group, 'VIEW3D_GGT_xform_gizmo');
// Off its gizmo the Move tool drags with the fallback tool, the select tool the toolbar shows.
assert.deepEqual(world.toolsystem.keymaps('OBJECT', { visible: true }), ['3D View Tool: Select Box (fallback)', '3D View Tool: Move']);
assert.deepEqual(world.toolsystem.keymaps('OBJECT', { visible: true, highlight: true }), ['3D View Tool: Move', '3D View Tool: Select Box (fallback)']);
assert.equal(set({ name: 'builtin.no_such_tool' }), OPERATOR_CANCELLED);
// A mode keeps its own tool.
modeSet('EDIT');
assert.equal(world.toolsystem.active('EDIT_MESH').idname, 'builtin.select_box');
set({ name: 'builtin.extrude_region' });
assert.equal(world.toolsystem.active('EDIT_MESH').keymap, '3D View Tool: Edit Mesh, Extrude Region');
assert.equal(world.toolsystem.active('OBJECT').idname, 'builtin.move');
modeSet('OBJECT');
// A mode's default tool is set in that mode, whatever mode the file opened in (a file saved in Pose Mode asks for
// Object Mode's tool first).
blender.run('object.armature_add');
modeSet('POSE');
assert.equal(world.toolsystem.active('SCULPT')?.idname, 'builtin.brush');
assert.equal(world.toolsystem.active('POSE').idname, 'builtin.select_box');
modeSet('OBJECT');

// The active tool's keymap runs first, with the settings the tool stores (the Select Box mode in the tool header).
const ran = [];
registerOperator('view3d.select_box', { run: (props) => { ran.push(['box', props.mode ?? 'SET']); } });
registerOperator('view3d.select', { run: (props) => { ran.push(['select', !!props.deselect_all]); return props.select_passthrough ? 'PASS_THROUGH' : 'FINISHED'; } });
registerOperator('transform.translate', { run: (props) => { ran.push(['move', !!props.release_confirm]); } });
const mode = contextMode;
const keys = keymapHandler(() => [...world.toolsystem.keymaps(mode()), 'Object Mode', '3D View'], () => true,
  (name, idname) => world.toolsystem.keymapProperties(mode(), name, idname));
const event = (value, modifiers = {}) => ({ type: 'leftmouse', value, shift: false, ctrl: false, alt: false, ...modifiers });
set({ name: 'builtin.select_box' });
toolsystem.python(() => { workspaceTool().operator_properties('view3d.select_box').mode = 'XOR'; });
assert.equal(toolsystem.python(() => workspaceTool().operator_properties('view3d.select_box').mode), 'XOR');
assert.ok(keys(event('CLICK_DRAG')) && keys(event('CLICK_DRAG', { shift: true })));
assert.ok(keys(event('CLICK')));
set({ name: 'builtin.move' });
assert.ok(keys(event('CLICK_DRAG')));
set({ name: 'builtin.select' });
assert.equal(keys(event('PRESS')), false, 'the Tweak press selects and passes through, so a drag can follow');
// Circle select paints from the press (wait_for_input off) with the tool's radius; lasso begins at a drag.
registerOperator('view3d.select_circle', { run: (props) => { ran.push(['circle', props.wait_for_input, props.radius ?? 25, props.mode ?? 'SET']); } });
registerOperator('view3d.select_lasso', { run: (props) => { ran.push(['lasso', props.mode ?? 'SET']); } });
set({ name: 'builtin.select_circle' });
toolsystem.python(() => { workspaceTool().operator_properties('view3d.select_circle').radius = 40; });
assert.ok(keys(event('PRESS')) && keys(event('PRESS', { ctrl: true })));
set({ name: 'builtin.select_lasso' });
assert.ok(keys(event('CLICK_DRAG', { shift: true, ctrl: true })));
assert.deepEqual(ran, [['box', 'XOR'], ['box', 'ADD'], ['select', true], ['move', true], ['select', true],
  ['circle', false, 40, 'SET'], ['circle', false, 40, 'SUB'], ['lasso', 'AND']]);

// The regions box, lasso and circle select test points and edges against, in pixels.
const box = boxRegion({ xmin: 0, xmax: 10, ymin: 0, ymax: 10 }), lasso = lassoRegion([[0, 0], [10, 0], [0, 10]]), circle = circleRegion([0, 0], 5);
assert.ok(box.point([5, 5]) && !box.point([11, 5]) && box.edge([-5, 5], [15, 5]) && !box.edge([-5, -5], [-1, 20]));
assert.ok(lasso.point([2, 2]) && !lasso.point([8, 8]) && lasso.edge([-5, 2], [20, 2]));
assert.ok(circle.point([3, 4]) && !circle.point([4, 4]) && circle.edge([-10, 1], [10, 1]) && !circle.edge([-10, 6], [10, 6]) && !circle.edgesInsideFirst);
assert.deepEqual(changes, ['OBJECT', 'POSE'], "the page hears of a default tool it set: Object Mode's, and Sculpt Mode's in Pose Mode");

console.log('Tool system: Blender\'s toolbar lists for Object and Edit Mode, default and cycled tools, and the active tool\'s keymap with its settings passed');
