// Shares a process
// Blender's Curve and Text objects evaluated, edited and laid out by Blender's code on Main's objects, against Blender
// 5.2's results (tools/blender-reference/curve-fixtures.py): splines after Edit Mode operators and the evaluated mesh.
// Every curve and font operator, and input in the 3D View, are curve-edits.js's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BlenderMain } from '../src/bmesh/bmesh-wasm.js';
import { contextStruct, setContextPointer } from '../src/python/bpy_rna.js';
import { CurveObject } from '../src/blenkernel/curve/curve.js';
import { selectPoints } from './edit-main.js';

const dir = new URL('./fixtures/curves/', import.meta.url), read = (file) => JSON.parse(fs.readFileSync(new URL(file, dir)));
// Results known to differ, with the reason.
const EDGE_ORDER = "edge order: mesh_calc_edges splits its work by Blender's thread count, one in the module (the same edges)";
const KNOWN = { 'text-box-scale.json': EDGE_ORDER, 'text-extrude-bevel.json': EDGE_ORDER, 'text-justify-box.json': EDGE_ORDER };

const main = new BlenderMain();
setContextPointer(main.C);
const run = (idname, props) => main.run(idname, props);
const activeObject = () => contextStruct().object;
const dataOf = (ob) => new CurveObject(ob.type, ob.name, ob.as_pointer(), main);
function clear() {
  if (activeObject() && activeObject().mode !== 'OBJECT') run('object.mode_set', { mode: 'OBJECT' });
  run('object.select_all', { action: 'SELECT' });
  run('object.delete');
}

// The struct and property an RNA path (`a.b[1].c`) names, set as Blender's RNA sets it.
function setPath(owner, path, value) {
  const parts = [...path.matchAll(/(\w+)(?:\[(\d+)\])?/g)].map(([, name, index]) => [name, index]), [name] = parts.pop();
  for (const [part, index] of parts) owner = index === undefined ? owner[part] : owner[part][index];
  owner[name] = value;
}
function add(c, targets = {}) {
  run(c.add);
  const ob = activeObject();
  if (c.body !== undefined) ob.data.body = c.body;
  for (const [key, value] of Object.entries(c.format ?? {})) for (const char of ob.data.body_format) char[key] = value;
  for (const [path, value] of Object.entries(c.set ?? {})) setPath(ob.data, path, targets[value] ?? value);
  return ob;
}
const close = (a, b) => Math.abs(a - b) <= 1e-4;
const sameNumbers = (a, b) => a.length === b.length && a.every((v, i) => close(v, b[i]));

function compareSplines(actual, expected) {
  if (actual.length !== expected.length) return `${actual.length} splines, Blender ${expected.length}`;
  for (const [i, s] of expected.entries()) {
    const a = actual[i], points = a.bezier_points ?? a.points;
    if (a.type !== s.type) return `spline ${i} is ${a.type}, Blender ${s.type}`;
    if (!!(a.flagu & 1) !== s.use_cyclic_u) return `spline ${i} cyclic differs`;
    if (points.length !== s.points.length) return `spline ${i} has ${points.length} points, Blender ${s.points.length}`;
    for (const [j, p] of s.points.entries()) {
      const q = points[j];
      for (const key of ['co', 'handle_left', 'handle_right']) if (p[key] && !sameNumbers(q[key].slice(0, p[key].length), p[key])) return `spline ${i} point ${j} ${key} differs`;
      for (const key of ['handle_left_type', 'handle_right_type', 'select_control_point', 'select_left_handle', 'select_right_handle', 'select'])
        if (key in p && q[key] !== p[key]) return `spline ${i} point ${j} ${key} is ${q[key]}, Blender ${p[key]}`;
      if (!close(q.radius, p.radius) || !close(q.tilt, p.tilt)) return `spline ${i} point ${j} radius or tilt differs`;
    }
  }
  return null;
}

function compareMesh(mesh, expected) {
  if (!expected) return mesh && mesh.verts_num ? `a mesh of ${mesh.verts_num} verts, Blender none` : null;
  if (!mesh) return 'no mesh';
  const differs = (key, a, b) => JSON.stringify(Array.from(a)) !== JSON.stringify(b) && `${key} differ`;
  const edgeSet = (edges) => JSON.stringify(edges.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]).sort((p, q) => p[0] - q[0] || p[1] - q[1]));
  const pairs = Array.from({ length: mesh.edges_num }, (_, e) => [mesh.edges[e * 2], mesh.edges[e * 2 + 1]]);
  if (edgeSet(pairs) !== edgeSet(expected.edges)) return 'edge sets differ';
  return (mesh.verts_num !== expected.positions.length && `${mesh.verts_num} verts, Blender ${expected.positions.length}`) ||
    differs('edges', mesh.edges, expected.edges.flat()) || differs('faces', mesh.face_offsets, expected.face_offsets) ||
    differs('corners', mesh.corner_verts, expected.corner_verts) ||
    (!sameNumbers(Array.from(mesh.vert_positions), expected.positions.flat()) && 'positions differ');
}

const failed = [], known = [];
const attempt = (name, fn) => {
  try {
    const problem = fn();
    if (problem) (KNOWN[name] ? known : failed).push(`${name}: ${problem}`);
  } catch (error) {
    if (process.env.STACK) console.error(error.stack);
    failed.push(`${name}: ${error.message ?? error}`);
  }
};
const cases = fs.readdirSync(dir).filter((file) => !/^(operators|events)\.json$/.test(file)).sort();
for (const file of cases) attempt(file, () => {
  const { case: c, curve, mesh } = read(file);
  clear();
  const targets = c.target ? { TARGET: add(c.target) } : {};
  if (c.target) targets.TARGET.select_set(false);
  const ob = add(c, targets);
  if (c.select || c.edit) {
    run('object.mode_set', { mode: 'EDIT' });
    if (c.select) {
      run('curve.select_all', { action: 'DESELECT' });
      selectPoints(ob, c.select);
    }
    // An operator may cancel, as in Blender (style_toggle without a selection); the result is compared after all.
    for (const [idname, props] of c.edit ?? []) if (!run(idname, props).status) throw new Error(`${idname} does not poll`);
    run('object.mode_set', { mode: 'OBJECT' });
  }
  for (const [type, props] of c.modifiers ?? []) {
    const md = ob.modifiers.new(type, type);
    for (const [key, value] of Object.entries(props)) md[key] = targets[value] ?? value;
  }
  main.evaluate();
  const data = dataOf(ob).data;
  return (curve.body !== undefined && data.text.body !== curve.body && `body is ${JSON.stringify(data.text.body)}`) || compareSplines(data.splines, curve.splines) ||
    (data.settings.dimensions !== curve.dimensions && `dimensions ${data.settings.dimensions}`) || compareMesh(main.evaluatedMesh(ob.as_pointer()), mesh);
});

assert.deepEqual(failed, [], 'Curve and text results that differ from Blender');
assert.equal(known.length, Object.keys(KNOWN).length, 'A known difference is gone: remove it from KNOWN');
console.log(`Curves and text: ${cases.length} cases match Blender 5.2 on Main's objects; ${known.length} known differences`);
