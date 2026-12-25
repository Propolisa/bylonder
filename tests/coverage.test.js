// The Blender Coverage view's data (docs/blender-coverage.md): the counts coverage() makes of its layers, each layer's ids
// being Blender's, and Blender's menus and panels drawn in the module as module.json has them.
import assert from 'node:assert/strict';
import { coverage, operatorOf } from '../src/coverage/coverage.js';
import { percent, plainCounts } from '../src/coverage/format.js';
import { readLayers, rowDiff, statuses } from '../scripts/coverage-layers.mjs';
import { moduleLayer } from '../scripts/coverage-module.mjs';
import { hasOperator } from '../src/bmesh/bmesh-wasm.js';
import { registered } from '../src/python/bpy_interface.js';
import { structFind, structRna } from '../src/python/bpy_rna.js';

const op = (id, l) => ({ k: 'op', id, l }), key = (id, x) => ({ k: 'key', id, x });
const surface = {
  blender: 'test', tree: [
    { k: 'area', id: 'VIEW_3D', l: '3D Viewport', c: [
      { k: 'mode', id: 'VIEW_3D:EDIT', l: 'Edit Mode', c: [
        { k: 'menu', id: 'VIEW3D_MT_mesh', l: 'Mesh', c: [op('mesh.bevel', 'Bevel'), op('mesh.fill', 'Fill'), op('mesh.gone', 'Gone'), op('mesh.split', 'Split'), op('mesh.knife_tool', 'Knife'), op('mesh.merge:LAST', 'At Last')] },
        { k: 'keymap', id: 'keymap:Mesh', l: 'Mesh', c: [key('mesh.bevel', 'Ctrl B'), key('view3d.view_axis', 'Shift NDOF Button Top')] }] },
    ] },
    { k: 'area', id: 'FCURVES', l: 'Graph Editor', c: [op('ed.undo', 'Undo'), op('graph.copy', 'Copy'), op('mesh.fill', 'Fill')] },
    { k: 'area', id: 'IMAGE_EDITOR', l: 'Image Editor', c: [{ k: 'group', id: 'Theme', l: 'IMAGE_editor' }, op('graph.copy', 'Copy')] },
  ],
};
const layers = {
  surface,
  module: { 'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.gone|': { status: 'absent' } },
  observed: { states: { edit_mesh: 'VIEW_3D:EDIT', info: 'INFO' }, operators: { 'mesh.bevel': { interactive: ['edit_mesh'] }, 'mesh.fill': { fails: { 'no edges': ['edit_mesh'] } }, 'mesh.split': { cancelled: ['edit_mesh'] }, 'mesh.knife_tool': { interactive: ['edit_mesh'], fails: { 'no cut': ['edit_mesh'] } }, 'mesh.merge': { finished: ['edit_mesh'] } } },
  policy: { 'ed.undo': { status: 'page', reason: 'The page undoes' }, 'graph.copy': { status: 'crash', reason: 'Stops', spaces: ['GRAPH_EDITOR'] } },
  web: { 'NDOF *': { status: 'not-on-web', reason: 'No NDOF' } },
  seam: { 'operator|ed.undo|': { kind: 'override', reason: 'Undo is the page\'s' }, 'operator|graph.copy|GRAPH_EDITOR': { kind: 'override' }, 'editor|SEQUENCE_EDITOR|': { kind: 'override', replaced: true },
    'operator|bylonder.run|': { kind: 'addition' }, 'operator|bylonder.blender_only|': { kind: 'addition', stays: 'its switch' } },
  notes: 'Text before\n## IMAGE_EDITOR\nOf the editor.\n## VIEW3D_MT_mesh > mesh.split\nSee: VIEW3D_MT_mesh > mesh.bevel\nUse Bevel.\n',
};
assert.deepEqual(statuses(layers), {
  'VIEW_3D:EDIT||menu|VIEW3D_MT_mesh|': 'available',
  'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.bevel|': 'ran',
  'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.fill|': 'fails',
  'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.gone|': 'absent',
  'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.split|': 'available',
  'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.knife_tool|': 'fails',
  'VIEW_3D:EDIT|VIEW3D_MT_mesh|op|mesh.merge:LAST|': 'available',
  'VIEW_3D:EDIT|keymap:Mesh|key|mesh.bevel|Ctrl B': 'ran',
  'VIEW_3D:EDIT|keymap:Mesh|key|view3d.view_axis|Shift NDOF Button Top': 'web',
  'FCURVES||op|ed.undo|': 'withheld',
  'FCURVES||op|graph.copy|': 'fails',
  'FCURVES||op|mesh.fill|': 'available',
  'IMAGE_EDITOR||op|graph.copy|': 'available',
}, 'an operator counts by what it did in that editor or mode, and by the policy in its space');
const { blender, bylonder } = coverage(layers), [view3d, graph, image] = blender.tree, [menu] = view3d.c[0].c;
assert.deepEqual([blender.total, blender.counts.web, percent(blender)], [12, 1, '58%'], 'what means nothing on the web is no part of the total');
assert.equal(menu.c[3].note.text, 'Use Bevel.');
assert.equal(menu.c[3].note.target, menu.c[0]);
assert.deepEqual([image.note.text, image.c[0].note], ['Of the editor.', undefined], 'an id is no label in other letters');
assert.deepEqual([graph.c[1].own.kind, image.c[1].own, graph.c[0].own.reason], ['override', undefined, "Undo is the page's"], 'an override of a space applies in its editors');
assert.deepEqual([bylonder.overrides.length, bylonder.additions.length], [3, 2]);
assert.equal(plainCounts(bylonder), '2 overrides, 0 additions but its switch', "Blender Only hides the additions and gives Blender's Sequencer its place back");
const without = coverage({ ...layers, seam: {} });
assert.deepEqual([without.blender.counts, without.bylonder.overrides.length], [blender.counts, 0], "taking Bylonder's overrides away changes only its own counts");
assert.deepEqual(rowDiff({ a: 1, b: { c: 1 }, d: 1 }, { b: { c: 2 }, d: 1, e: 1 }), ['- a: 1', '- b: {"c":1}', '+ b: {"c":2}', '+ e: 1']);

// The saved layers name what Blender has: its operators, settings, menus and places.
const saved = readLayers(), ids = new Set(saved.surface.ids);
const known = (id) => ids.has(id) || hasOperator(id) || id in registered;
const hasSetting = (struct, property) => structFind(struct) && (property === '*' || [...structRna(structFind(struct)).properties].some((p) => p.identifier === property));
assert.deepEqual(Object.keys(saved.policy).filter((id) => !known(id)), [], 'operators of operator-policy.json');
assert.deepEqual(Object.entries(saved.web).filter(([id, { status, reason }]) => !['not-on-web', 'not-yet'].includes(status) || !reason
  || !(id.endsWith(' *') || known(id) || hasSetting(...id.split('.')))).map(([id]) => id), [], 'rows of web.json');
assert.deepEqual(Object.entries(saved.seam).map(([row, { kind }]) => [...row.split('|'), kind]).filter(([what, id, , kind]) => (what === 'menu' || (what === 'operator' && kind === 'override')) && !known(id)), [], 'rows of seam.json');
assert.deepEqual(Object.entries(saved.seam).filter(([row, { kind }]) => /^operator\|(?!bylonder\.)/.test(row) && kind === 'addition').map(([row]) => row), [], "operators that are neither Blender's nor named as Bylonder's");
assert.equal(operatorOf('FONT_OT_text_insert_unicode'), 'font.text_insert_unicode');

const drawn = rowDiff(saved.module, moduleLayer(saved.surface));
assert.equal(drawn.length, 0, `src/coverage/module.json is not what the module draws (node scripts/coverage.mjs writes it):\n${drawn.join('\n')}`);
console.log(`Coverage: layers, counts and the module's own menus and panels (${Object.keys(saved.module).length} places differ from Blender ${saved.surface.blender})`);
process.exit(0);
