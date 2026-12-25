// The Geometry Node Editor on Main's node groups: the active Geometry Nodes modifier's group of the Hair Dynamics example,
// found by Blender from its context, is drawn from Blender's own node drawing (node-drawing.js), and the mouse and the keys
// over it are Blender's operators in its window, whose edits Blender's geometry nodes then evaluate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NullEngine, Scene } from '@babylonjs/core';
import { blenderMain, datafiles, nodeAssets } from '../src/bmesh/bmesh-wasm.js';
import { blendData, contextStruct, idStruct, inPythonContext, pointerOf, setContextPointer } from '../src/python/bpy_rna.js';
import { buttonsOf, createNodeDrawing } from '../src/editors/space_node/node-drawing.js';
import { loadKeyconfig, Window, RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER } from '../src/windowmanager/wm-window.js';
import { module } from '../src/python/bpy_interface.js';
import { windowRuns } from '../src/windowmanager/wm-operators.js';
import '../src/windowmanager/blender-operators.js';
import '../src/editors/space_node/node-editor-controller.js';
import { buttonMenu, inMenuMode, menuTree, regionLayout, viewItemDrag, MENU_POPUP, MENU_SEARCH } from '../src/editors/interface/ui-tree.js';
import { press, runOperator } from '../src/editors/interface/tree-menu.js';
import { setAreaSettings, withContextArea } from '../src/editors/screen/area-settings.js';
import { sceneMain } from './scene-main.js';

await datafiles;
loadKeyconfig(blenderMain().C);
const scene = new Scene(new NullEngine()), objects = Object.assign([], { scene });
const sync = sceneMain({ scene, objects });
const { nodes } = sync.readBlend(fs.readFileSync(new URL('../examples/hair-dynamics/hair-dynamics.blend', import.meta.url)), scene);
setContextPointer(sync.blender.C);
const python = (fn) => inPythonContext(sync.blender.C, fn);
const node = nodes.find((n) => n.name === 'Tentacles'), hair = idStruct(sync.objectOf(node));
// Only the active modifier, Generate Hair Curves, evaluates: the others would move what the checks below measure.
for (const modifier of hair.modifiers) modifier.show_viewport = modifier.name === hair.modifiers.active.name;
python(() => { contextStruct().view_layer.objects.active = hair; });

// The editor's area in Blender's window, as the page lays it out.
const WIDTH = 1200, HEIGHT = 800, SPACE_NODE = 16, window = new Window(sync.blender);
window.size = { width: WIDTH, height: HEIGHT };
const area = window.area(SPACE_NODE);
area.layout({ x: 0, y: 0, width: WIDTH, height: HEIGHT }, { 0: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
let pointer = [0, 0];
const drawing = createNodeDrawing(area, { pointer: () => [pointer[0], HEIGHT - pointer[1]] }), { space } = drawing;
space.tree_type = 'GeometryNodeTree';
assert(windowRuns('node.select', 'NODE_EDITOR') && windowRuns('transform.translate', 'NODE_EDITOR'), "Blender's window runs every node operator on its trees");
window.space = 'NODE_EDITOR';
// The tool the editor starts with (node-editor.js), whose keymap selects by a click.
area.inContext(0, () => python(() => module('bl_ui.space_toolsystem_common').activate_by_id(contextStruct(), 'NODE_EDITOR', 'builtin.select_box')));
const group = hair.modifiers.active.node_group, read = () => drawing.read();
const drawnAs = (struct) => read().nodes.find((n) => n.id === pointerOf(struct)[2]);
const byType = (type) => [...space.edit_tree.nodes].filter((n) => n.bl_idname === type);
const socket = (n, side, name) => [...n[side]].find((s) => s.identifier === name);

// Blender finds the active modifier's group and draws it.
let shown = read();
assert.equal(space.edit_tree.name, group.name, "the active modifier's node group is shown");
assert.equal(shown.nodes.filter((n) => n.idname).length, [...group.nodes].length);
assert.equal(shown.links.length, [...group.links].filter((l) => !l.is_hidden).length);
const frames = shown.nodes.filter((n) => n.idname === 'NodeFrame').map((n) => n.content.shapes.find((op) => op.op === 'text').text);
assert.deepEqual(frames.sort(), ['Base Curve', 'Distribute Base Points', 'Remove by Density Texture', 'Stable IDs', 'Surface Geometry']);
const math = drawnAs(byType('ShaderNodeMath').find((n) => n.inputs[0].enabled && !n.inputs[0].is_linked)), distribute = drawnAs(byType('GeometryNodeDistributePointsOnFaces')[0]);
assert.deepEqual(math.content.labels.map((l) => l.text).length, 1, 'a node has its name');
assert.ok(buttonsOf({ children: distribute.content.trees }).some((b) => b.rna?.prop === 'distribute_method' && b.text === 'Random'), "a node's buttons are what Blender lays out in it");
const output = byType('NodeGroupOutput')[0], drawnOutput = drawnAs(output);
assert.equal(drawnOutput.y, -Math.round(output.location_absolute[1]), "the page's y grows downward");
assert.deepEqual(drawnOutput.content.sockets.map((s) => [s.key, s.x]).slice(0, 1), [[`in:${output.inputs[0].identifier}`, 0]], "an input's socket is on the node's left edge");
assert.equal(drawnAs(output).content, drawnOutput.content, 'a node drawn the same again is kept');

// Blender's Add menu for Geometry Nodes.
const menu = buttonsOf(inMenuMode(MENU_POPUP, () => area.inContext(0, (C) => menuTree(C, 'NODE_MT_add')))).map((b) => b.text);
for (const category of ['Attribute', 'Input', 'Output', 'Geometry', 'Curve', 'Mesh', 'Point', 'Simulation', 'Utilities']) assert(menu.includes(category), `Add menu has ${category}`);

const points = () => python(() => {
  const curves = hair.evaluated_get(contextStruct().evaluated_depsgraph_get()).data;
  return [...curves.points].map((p) => [...p.position]);
});
const before = points();
assert(before.length > 1000, 'Blender evaluates the hair');
const movedUp = (by) => { const now = points(); return now.length === before.length && now.every((p, i) => Math.abs(p[2] - before[i][2] - by) < 1e-5); };

// The mouse and the keys, in the window's pixels: a place in the tree is where the region's view shows it.
const page = ([x, y]) => { const { cur } = drawing.v2d; return [((x - cur.xmin) * WIDTH) / (cur.xmax - cur.xmin), ((cur.ymax + y) * HEIGHT) / (cur.ymax - cur.ymin)].map(Math.round); };
const move = (at) => { pointer = at; return window.event('pointermove', at); };
const settle = () => { for (let i = 0; i < 40 && window.pending; i++) window.tick(); };
const click = (at) => { move(at); window.event('buttondown', [0]); const { finished } = window.event('buttonup', [0]); settle(); return finished; };
// The undo steps the page makes of what an event finished.
const steps = (finished) => finished.filter(({ undo }) => undo).map(({ idname }) => idname);
const drag = (from, to) => { move(from); window.event('buttondown', [0]); for (const t of [0.2, 0.5, 0.8, 1]) { move(from.map((v, i) => Math.round(v + (to[i] - v) * t))); read(); } const { finished } = window.event('buttonup', [0]); settle(); return steps(finished); };
const CODES = { ' ': 'Space', '-': 'Minus' };
const key = (k, held = []) => {
  const code = CODES[k] ?? (/^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : /^\d$/.test(k) ? `Digit${k}` : k);
  for (const name of held) window.event('keydown', [0], { code: `${name}Left`, key: name });
  const { finished } = window.event('keydown', [0], { code, key: k, text: k.length === 1 && !held.length ? k : '' });
  window.event('keyup', [0], { code, key: k });
  for (const name of held) window.event('keyup', [0], { code: `${name}Left`, key: name });
  settle();
  read();
  return finished.map(({ idname }) => idname);
};
const headerOf = (struct) => { const { x, y, width } = drawnAs(struct); return page([x + width - 30, y + 10]); };
const socketOf = (struct, name) => { const { x, y, content } = drawnAs(struct), at = content.sockets.find((s) => s.key === name); return page([x + at.x, y + at.y]); };
const frame = (...structs) => { for (const n of space.edit_tree.nodes) n.select = structs.some((s) => pointerOf(s)[2] === pointerOf(n)[2]); if (structs.length) space.edit_tree.nodes.active = structs.at(-1); read(); };

// A Transform Geometry node added beside the Group Output: links dragged from socket to socket put it between the curves and
// the output, and its Translation moves every point.
const geometryIn = [...output.inputs].find((s) => s.type === 'GEOMETRY'), feed = geometryIn.links[0], from = feed.from_node, fromName = `out:${feed.from_socket.identifier}`;
const transform = group.nodes.new('GeometryNodeTransform');
transform.location_absolute = [output.location_absolute[0] - 200, output.location_absolute[1] + 400];
frame(from, transform, output);
{
  const list = [from, transform, output].map(drawnAs), x0 = Math.min(...list.map((n) => n.x)) - 60, x1 = Math.max(...list.map((n) => n.x + n.width)) + 60, y0 = Math.min(...list.map((n) => n.y)) - 60, y1 = Math.max(...list.map((n) => n.y + n.height)) + 60;
  const zoom = Math.max((x1 - x0) / WIDTH, (y1 - y0) / HEIGHT);
  drawing.v2d.cur = { xmin: x0, xmax: x0 + WIDTH * zoom, ymin: -y0 - HEIGHT * zoom, ymax: -y0 };
}
assert.deepEqual(drag(socketOf(from, fromName), socketOf(transform, 'in:Geometry')), ['NODE_OT_link'], 'a link dragged is one undo step');
assert.equal(socket(transform, 'inputs', 'Geometry').is_linked, true, "a link dragged between sockets is Blender's node.link");
drag(socketOf(transform, 'out:Geometry'), socketOf(output, `in:${geometryIn.identifier}`));
assert.equal(geometryIn.links[0].from_node.name, transform.name, 'linking to a linked input replaces its link');
socket(transform, 'inputs', 'Translation').default_value = [0, 0, 1];
assert(movedUp(1), 'every point moves up by the Translation');

// A click on a node's header selects it alone; G X 1 0 0 moves it by 100, Escape gives a move up.
click(headerOf(transform));
assert.deepEqual([...group.nodes].filter((n) => n.select).map((n) => n.name), [transform.name], 'a click selects the node under it');
const at = transform.location[0];
key('g');
move(page([0, 0]));
key('Escape');
assert.equal(transform.location[0], at, 'Escape gives a move up');
for (const k of ['g', 'x', '1', '0', '0', 'Enter']) key(k);
assert.equal(Math.round(transform.location[0] - at), 100, "G X 100 is Blender's transform");

// Shift D duplicates and moves the copy, which keeps the Translation; F frames it; X deletes what is selected.
const count = group.nodes.length;
move(headerOf(transform));
key('D', ['Shift']);
key('Enter');
const copy = [...group.nodes].find((n) => n.select && n.bl_idname === 'GeometryNodeTransform');
assert(group.nodes.length === count + 1 && copy.name !== transform.name);
assert.deepEqual([...socket(copy, 'inputs', 'Translation').default_value], [0, 0, 1]);
key('f');
assert.equal(copy.parent?.bl_idname, 'NodeFrame', 'the copy is in a new frame');
copy.select = copy.parent.select = true;
key('x');
assert.equal(group.nodes.length, count, 'X deletes the frame and the copy');

// M mutes the selected node, whose geometry then passes through.
frame(transform);
move(headerOf(transform));
assert.deepEqual(key('m'), ['NODE_OT_mute_toggle']);
assert(transform.mute && movedUp(0), 'a muted node passes its input through');
key('m');

// Ctrl right drag cuts the links it crosses, Shift right drag puts a reroute on them.
{
  const links = group.links.length, a = socketOf(transform, 'out:Geometry'), b = socketOf(output, `in:${geometryIn.identifier}`), middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2].map(Math.round);
  const across = (modifier) => {
    move([middle[0], middle[1] - 60]);
    window.event('keydown', [0], { code: `${modifier}Left`, key: modifier });
    window.event('buttondown', [2]);
    for (const dy of [-30, 0, 30, 60]) move([middle[0], middle[1] + dy]);
    const { finished } = window.event('buttonup', [2]);
    window.event('keyup', [0], { code: `${modifier}Left`, key: modifier });
    settle();
    read();
    return steps(finished);
  };
  assert.deepEqual(across('Shift'), ['NODE_OT_add_reroute'], 'a reroute is one undo step');
  const reroute = [...group.nodes].find((n) => n.bl_idname === 'NodeReroute' && n.select);
  assert(reroute && group.links.length === links + 1, 'a reroute is on the link');
  group.nodes.remove(reroute);
  group.links.new(transform.outputs[0], geometryIn);
  read();
  assert.deepEqual(across('Control'), ['NODE_OT_links_cut'], 'a cut is one undo step');
  assert.equal(group.links.length, links - 1, 'the link is cut');
  group.links.new(transform.outputs[0], geometryIn);
}

// Ctrl G makes a node group of the selection, Tab enters the group node and Ctrl Tab leaves it: the drawing follows the
// space's path, and the group evaluates as its nodes did.
const groupsBefore = new Set(byType('GeometryNodeGroup').map((n) => n.name));
frame(transform);
move(headerOf(transform));
key('g', ['Control']);
if (space.edit_tree.name !== group.name) key('Tab', ['Control']);
assert.equal(space.edit_tree.name, group.name);
const groupNode = byType('GeometryNodeGroup').find((n) => !groupsBefore.has(n.name));
assert(groupNode && !byType('GeometryNodeTransform').length, 'the Transform node is in a group node');
assert(movedUp(1), 'the group evaluates as its nodes did');
frame(groupNode);
move(headerOf(groupNode));
const viewShown = drawing.v2d.cur;
key('Tab');
assert.equal(space.edit_tree.name, groupNode.node_tree.name, 'Tab shows the group');
assert.equal(read().nodes.filter((n) => n.idname === 'GeometryNodeTransform').length, 1);
key('Tab', ['Control']);
assert.equal(space.edit_tree.name, group.name, "Ctrl Tab goes back to the modifier's group");
for (const side of ['xmin', 'xmax', 'ymin', 'ymax']) assert(Math.abs(drawing.v2d.cur[side] - viewShown[side]) < 2, `at the view it had: ${side}`);

// D held, a drag draws an annotation in the tree's view.
window.event('keydown', [0], { code: 'KeyD', key: 'd', text: 'd' });
drag([100, 100], [300, 200]);
window.event('keyup', [0], { code: 'KeyD', key: 'd' });
const [stroke] = drawing.annotations();
assert(stroke?.points.length > 1 && Math.hypot(...page(stroke.points.at(-1)).map((v, i) => v - [300, 200][i])) < 3, 'an annotation follows the pointer');

// An entry of the Add menu's search adds its node as the entry has it, through the operator's collection of settings.
const ui = { inContext: drawing.inContext, undoPush() {}, refresh: read };
const entry = buttonsOf(inMenuMode(MENU_SEARCH, () => area.inContext(0, (C) => menuTree(C, 'NODE_MT_category_GEO_UTILITIES_MATH')))).find((b) => b.properties?.settings?.some(({ value }) => value === "'MULTIPLY'"));
runOperator({ ...entry, properties: { ...entry.properties, use_transform: false } }, ui, null, { invoke: true });
assert.equal([...space.edit_tree.nodes].find((n) => n.select).operation, 'MULTIPLY', 'Math > Multiply adds a Multiply');

// Every node type's buttons are drawn in the node, each one a live button of Blender's when it is pressed; Blender's
// operators and functions behind them change the node.
const idnames = new Set([...fs.readFileSync(new URL('../src/coverage/blender-surface.json', import.meta.url), 'utf8').matchAll(/node\.add_node:(\w+)/g)].map(([, idname]) => idname)), dead = [];
let withButtons = 0;
space.pin = true;
const show = (type, name) => { const tree = blendData().node_groups.new(name, type); space.tree_type = type; space.node_tree = tree; return tree; };
for (const type of ['GeometryNodeTree', 'ShaderNodeTree', 'CompositorNodeTree']) {
  const tree = show(type, type);
  for (const idname of idnames) {
    let added;
    try { added = tree.nodes.new(idname); } catch { continue; }
    idnames.delete(idname);
    const drawn = drawnAs(added), buttons = drawn ? buttonsOf({ children: drawn.content.trees }).filter((b) => b.type !== 'LABEL') : [];
    assert(drawn, `${idname} is drawn`);
    if (buttons.length) withButtons++;
    dead.push(...buttons.filter((b) => !b.id).map((b) => `${idname} ${b.type} ${b.rna?.prop ?? b.operator}`));
    tree.nodes.remove(added);
  }
}
assert(withButtons > 150, `${withButtons} node types with buttons`);
assert.deepEqual(dead, [], "every button is Blender's");
const ramps = show('ShaderNodeTree', 'Ramp'), ramp = ramps.nodes.new('ShaderNodeValToRGB');
press(buttonsOf({ children: drawnAs(ramp).content.trees }).find((b) => b.icon === 'ADD'), ui);
assert.equal(ramp.color_ramp.elements.length, 3, "a Color Ramp's + adds a stop");

// An enum's menu sets the button that opened it, though the nodes were drawn again since.
const noise = ramps.nodes.new('ShaderNodeTexNoise'), dimensions = buttonsOf({ children: drawnAs(noise).content.trees }).find((b) => b.rna?.prop === 'noise_dimensions');
const choices = buttonsOf(drawing.inContext((C) => buttonMenu(C, dimensions)));
read();
press(choices.find((b) => b.text === '4D'), ui);
assert.deepEqual([noise.noise_dimensions, noise.noise_type], ['4D', 'FBM']);

// A Principled BSDF opens with its panels closed, as Blender makes it; a press on a panel's header opens it.
const principled = ramps.nodes.new('ShaderNodeBsdfPrincipled');
const panels = () => drawnAs(principled).content.labels.map((l) => l.text).slice(1);
assert.deepEqual(panels(), ['Diffuse', 'Subsurface', 'Specular', 'Transmission', 'Coat', 'Sheen', 'Emission', 'Thin Film']);
const { height, content: { labels, presses } } = drawnAs(principled), diffuse = labels.find((l) => l.text === 'Diffuse');
drawing.press(presses.find((p) => p.y <= diffuse.y && p.y + p.h > diffuse.y && p.w > 100), 0);
assert(drawnAs(principled).height > height && drawnAs(principled).content.sockets.some((s) => s.key === 'in:Diffuse Roughness'), 'its Roughness shows');

// The Compositor's asset shelf lists Blender's own node groups, whose library is read once its editor shows.
assert(await nodeAssets('CompositorNodeTree') && !(await nodeAssets('CompositorNodeTree')), 'read once');
show('CompositorNodeTree', 'Shelf');
// Hidden as the VFX template's Masking screen has it, then as the startup file's Compositing screen: small previews with names.
const SHELF = [RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER], shelf = (settings) => area.inContext(0, (C) => withContextArea(C, (struct) => setAreaSettings(struct, settings)));
shelf({ 'regions.ASSET_SHELF.shown': false, 'regions.ASSET_SHELF.shelves': ['NODE_AST_compositor', 64, 0, 1, 1] });
assert.deepEqual(area.regionsShown(SHELF), {}, 'a screen that hides its shelf');
shelf({ 'regions.ASSET_SHELF.shown': true, 'regions.ASSET_SHELF.shelves': ['NODE_AST_compositor', 41, 1, 1, 0] });
const size = { x: 0, y: 0, width: WIDTH, height: HEIGHT };
area.layout(size, { 0: size, ...Object.fromEntries(Object.entries(area.regionsShown(SHELF)).map(([type, height]) => [type, { ...size, height }])) });
area.inContext(RGN_TYPE_ASSET_SHELF, () => sync.blender.run('asset.library_refresh', {}));
const tiles = () => area.inContext(RGN_TYPE_ASSET_SHELF, (C) => regionLayout(C)).flatMap(buttonsOf).filter((b) => b.type === 'VIEW_ITEM');
for (let i = 0; i < 100 && !tiles().length && window.pending; i++) { await new Promise((done) => setTimeout(done, 20)); window.tick(); }
assert.deepEqual(tiles().map((b) => b.label), ['Chromatic Aberration', 'Film Grain', 'Sensor Noise', 'Vignette', 'Sepia', 'Split Toning', 'Tune Image', 'Unsharp Mask', 'Retime']);
// One dragged onto the tree is Blender's drop of an asset: its group node where the pointer is.
assert.equal(area.inContext(RGN_TYPE_ASSET_SHELF, (C) => viewItemDrag(C, tiles().find((b) => b.label === 'Vignette'))), null);
move([400, 300]);
move([500, 300]);
window.event('buttonup', [0]);
settle();
const [dropped] = byType('CompositorNodeGroup');
assert.equal(dropped?.node_tree.name, 'Vignette', 'its node group is added');
console.log('Geometry Node Editor: Blender draws the tree and its window takes the mouse and the keys: links, moves, frames, groups, cuts, every node type\'s buttons');
