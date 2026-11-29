// Edit Mode overlay (overlay_edit_mesh.cc): vertices, edges colored by selection and selected faces tinted, in the
// theme's colors.
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { view_3d as theme } from '../editors/interface/userdef-default-theme.js';
import { SCE_SELECT_VERTEX } from '../bmesh/intern/bmesh-marking.js';
import { POINT_SPRITE_FRAGMENT, POINT_SPRITE_OPTIONS, POINT_SPRITE_VERTEX, pointSprites, setPoints } from './point-sprites.js';

// blender-port: gpu_matrix.cc GPU_polygon_offset_calc at distance 1, Blender's unit of overlay depth offset
// (View::OffsetData::polygon_offset_factor) for a view's projection (Babylon's, row-major): a share of the perspective's
// depth term, so it shrinks with distance as the depth it offsets does; for an orthographic view, a share of its extent.
export function polygonOffsetFactor(projection) {
  const m = projection.m;
  if (m[15] > 0.5) return 0.00001 * 0.5 / Math.max(Math.abs(m[0]), Math.abs(m[5]));
  return Math.abs(m[14]) * 0.0025 * 0.5;
}

// Each part is pulled toward the eye by its ndc_offset in that unit, as overlay_edit_mesh_vert.glsl does
// (overlay_mesh.hh: faces 0, edges 1, vertices 1.5), and drawn where it is not behind what the view drew.
const SHADER = {
  vertex: `precision highp float;
attribute vec3 position; attribute vec4 color;
uniform mat4 worldViewProjection; uniform float pointSize; uniform float ndcOffsetFactor; uniform float ndcOffset;
varying vec4 vColor;
#ifdef POINT_SPRITES
attribute vec3 point;
${POINT_SPRITE_VERTEX}
#else
#define point position
#endif
void main() {
  gl_Position = worldViewProjection * vec4(point, 1.0);
  gl_Position.z -= ndcOffsetFactor * ndcOffset;
#ifdef POINT_SPRITES
  gl_Position = bl_point_sprite(gl_Position, pointSize);
#endif
  vColor = color;
}`,
  fragment: `precision highp float;
varying vec4 vColor; uniform float roundPoint;
#ifdef POINT_SPRITES
${POINT_SPRITE_FRAGMENT}
#endif
void main() {
#ifdef POINT_SPRITES
  if (vColor.a == 0.0) discard;
  if (roundPoint > 0.5) { vec2 c = bl_point_coord * 2.0 - 1.0; if (dot(c, c) > 1.0) discard; }
#endif
  gl_FragColor = vColor;
}`,
};

// A material of points draws them as point sprites (point-sprites.js) on a mesh made pointSprites.
export function overlayMaterial(scene, name, { fillMode, pointSize = 1, ndcOffset = 0, round = 0, alpha = false }) {
  const points = fillMode === Material.PointListDrawMode || fillMode === Material.PointFillMode, sprites = points ? POINT_SPRITE_OPTIONS : { attributes: [], uniforms: [], defines: [] };
  const material = new ShaderMaterial(name, scene, { vertexSource: SHADER.vertex, fragmentSource: SHADER.fragment }, {
    attributes: ['position', 'color', ...sprites.attributes], uniforms: ['worldViewProjection', 'pointSize', 'ndcOffsetFactor', 'ndcOffset', 'roundPoint', ...sprites.uniforms],
    defines: sprites.defines, needAlphaBlending: alpha,
  });
  material.fillMode = points ? Material.TriangleFillMode : fillMode;
  material.backFaceCulling = false;
  material.setFloat('pointSize', pointSize);
  material.setFloat('ndcOffset', ndcOffset);
  material.setFloat('roundPoint', round);
  material.onBindObservable.add(() => material.getEffect().setFloat('ndcOffsetFactor', polygonOffsetFactor(scene.getProjectionMatrix())));
  if (alpha) material.alphaMode = Constants.ALPHA_COMBINE;
  return material;
}

// A hidden vertex keeps its point, which the shader discards, so that the points stay the vertices in order.
const ACTIVE = [1, 1, 1, 1], HIDDEN = [0, 0, 0, 0];
// Colors are normalized bytes, one 32-bit word per vertex. A part's colors are painted per vertex, and the range that
// changed (lo to hi) is what goes to the GPU, as a click changes a few elements of a dense mesh.
const word = (c) => new Uint32Array(Uint8Array.from(c, (v) => v * 255 + 0.5).buffer)[0];
const WORDS = Object.fromEntries(Object.entries({ ACTIVE, HIDDEN, vertex: theme.vertex, vertex_select: theme.vertex_select, edge_select: theme.edge_select,
  wire_edit: theme.wire_edit, face_select: theme.face_select, editmesh_active: theme.editmesh_active }).map(([name, c]) => [name, word(c)]));
function paint(b, value, vertex) {
  if (b.words[vertex] === value) return;
  b.words[vertex] = value;
  if (vertex < b.lo) b.lo = vertex;
  if (vertex > b.hi) b.hi = vertex;
}
const changedColors = (b) => (b.lo <= b.hi ? b.colors.subarray(b.lo * 4, (b.hi + 1) * 4) : null);
const babylon = (p, v, out, o) => { out[o] = p[v * 3]; out[o + 1] = p[v * 3 + 2]; out[o + 2] = p[v * 3 + 1]; };

export function createEditMeshOverlay(owner) {
  const scene = owner.getScene();
  const part = (name, options) => {
    const mesh = new Mesh(owner.name + ' ' + name, scene);
    mesh.parent = owner;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.metadata = { overlay: true, editMode: true };
    mesh.material = overlayMaterial(scene, owner.name + ' ' + name, options);
    return mesh;
  };
  const faces = part('edit faces', { fillMode: Material.TriangleFillMode, alpha: true });
  const edges = part('edit edges', { fillMode: Material.LineListDrawMode, ndcOffset: 1 });
  const verts = part('edit verts', { fillMode: Material.PointListDrawMode, pointSize: theme.vertex_size * 2, ndcOffset: 1.5, round: 1 });
  pointSprites(verts);
  // Positions, colors and drawn indices per part, kept while the topology stays, as Blender keeps its edit mode
  // buffers and refills the ones out of date.
  let buffers = null;

  function fillPositions(mesh) {
    const p = mesh.vert_positions, edgeVerts = mesh.edges, cv = mesh.corner_verts, tris = mesh.corner_tris();
    for (let v = 0; v < mesh.verts_num; v++) babylon(p, v, buffers.verts.positions, v * 3);
    for (let i = 0; i < edgeVerts.length; i++) babylon(p, edgeVerts[i], buffers.edges.positions, i * 3);
    for (let t = 0; t < tris.length; t++) babylon(p, cv[tris[t]], buffers.faces.positions, t * 3);
  }

  // The edges at each vertex (offsets into a list, by vertex), for the edges a vertex's selection colors.
  function vertexEdges(mesh) {
    const offsets = new Int32Array(mesh.verts_num + 1), list = new Int32Array(mesh.edges_num * 2), edgeVerts = mesh.edges;
    for (const v of edgeVerts) offsets[v + 1]++;
    for (let v = 0; v < mesh.verts_num; v++) offsets[v + 1] += offsets[v];
    const next = offsets.slice(0, -1);
    for (let i = 0; i < edgeVerts.length; i++) list[next[edgeVerts[i]]++] = i >> 1;
    return { offsets, list };
  }
  const FLAGS = ['.select_vert', '.select_edge', '.select_poly', '.hide_vert', '.hide_edge', '.hide_poly'];
  const same = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
  // The flags, select mode and active element the colors were painted from: a selection repaints only the elements
  // whose flags changed (and the edges at a changed vertex); a change of hiding, select mode or the active element
  // repaints them all.
  let painted = null, adjacency = null;

  function fillColors(mesh, selectmode, active) {
    const flags = FLAGS.map((name) => mesh.attribute(name)), [selVert, selEdge, selFace, hideVert, hideEdge, hideFace] = flags;
    const edgeVerts = mesh.edges, vertexMode = selectmode & SCE_SELECT_VERTEX, activeKey = active ? `${active.type}:${active.index}` : '';
    const isActive = (type, index) => active?.type === type && active.index === index;
    const { verts: vb, edges: eb } = buffers, W = WORDS;
    const paintVert = (v) => paint(vb, hideVert[v] ? W.HIDDEN : isActive('vert', v) ? W.ACTIVE : selVert[v] ? W.vertex_select : W.vertex, v);
    const paintEdge = (e) => {
      for (let k = 0; k < 2; k++) paint(eb, isActive('edge', e) ? W.ACTIVE : (vertexMode ? selVert[edgeVerts[e * 2 + k]] : selEdge[e]) ? W.edge_select : W.wire_edit, e * 2 + k);
    };
    for (const b of Object.values(buffers)) [b.lo, b.hi] = [Infinity, -1];
    const was = painted?.selectmode === selectmode && painted.active === activeKey && flags.slice(3).every((f, i) => same(f, painted.flags[i + 3])) ? painted.flags : null;
    if (was) {
      for (let v = 0; v < mesh.verts_num; v++) {
        if (selVert[v] === was[0][v]) continue;
        paintVert(v);
        for (let i = adjacency.offsets[v]; i < adjacency.offsets[v + 1]; i++) paintEdge(adjacency.list[i]);
      }
      for (let e = 0; e < mesh.edges_num; e++) if (selEdge[e] !== was[1][e]) paintEdge(e);
      if (!same(selFace, was[2])) fillFaces(mesh, selFace, hideFace, isActive);
    } else {
      for (let v = 0; v < mesh.verts_num; v++) paintVert(v);
      let n = 0;
      for (let e = 0; e < mesh.edges_num; e++) {
        paintEdge(e);
        if (!hideEdge[e]) {
          eb.shown ||= eb.indices[n] !== e * 2;
          eb.indices[n++] = e * 2;
          eb.indices[n++] = e * 2 + 1;
        }
      }
      eb.shown ||= eb.count !== n;
      eb.count = n;
      fillFaces(mesh, selFace, hideFace, isActive);
    }
    vb.count = vertexMode ? mesh.verts_num : 0;
    painted = { selectmode, active: activeKey, flags: flags.map((f) => f.slice()) };
  }

  // The selected faces' triangles, tinted, are the ones drawn.
  function fillFaces(mesh, selFace, hideFace, isActive) {
    const fb = buffers.faces, triFace = mesh.corner_tri_faces();
    let n = 0;
    for (let t = 0; t < triFace.length; t++) {
      const f = triFace[t];
      if (hideFace[f]) continue;
      const tint = isActive('face', f) ? WORDS.editmesh_active : selFace[f] ? WORDS.face_select : 0;
      if (!tint) continue;
      for (let k = t * 3; k < t * 3 + 3; k++) { paint(fb, tint, k); fb.indices[n++] = k; }
    }
    fb.count = n;
    fb.shown = true;
  }

  const buffer = (elements, perElement) => {
    const words = new Uint32Array(elements * perElement);
    return { positions: new Float32Array(elements * perElement * 3), words, colors: new Uint8Array(words.buffer), indices: new Uint32Array(elements * perElement), count: 0 };
  };
  const colorBuffer = (target, colors) => target.setVerticesBuffer(new VertexBuffer(target.getEngine(), colors, VertexBuffer.ColorKind,
    { updatable: true, size: 4, type: VertexBuffer.UNSIGNED_BYTE, normalized: true }));
  const drawn = (b) => b.indices.subarray(0, b.count);

  return {
    // Redraws from the edit mesh's Mesh (selection and hiding in its attributes) and the active element, refilling
    // what changed: `topology`, `positions` or `flags` (selection, hiding, the select mode and the active element),
    // the drawn elements (`shown`) only when they changed.
    update(mesh, { selectmode, active, topology = true, positions = true, flags = true }) {
      topology ||= !buffers;
      if (topology) {
        buffers = { verts: buffer(mesh.verts_num, 1), edges: buffer(mesh.edges_num, 2), faces: buffer(mesh.corner_tris().length / 3, 3) };
        [painted, adjacency] = [null, vertexEdges(mesh)];
      }
      if (topology || positions) fillPositions(mesh);
      if (topology || flags) fillColors(mesh, selectmode, active);
      const vb = buffers.verts;
      setPoints(verts, { ...((topology || positions) && { point: [vb.positions, 3] }), ...(topology && { color: [vb.colors, 4] }) }, vb.count);
      if (!topology && flags && changedColors(vb)) verts.getVertexBuffer(VertexBuffer.ColorKind).updateDirectly(changedColors(vb), vb.lo);
      for (const [target, b] of [[edges, buffers.edges], [faces, buffers.faces]]) {
        if (topology) {
          target.geometry?.dispose();
          target.setVerticesData(VertexBuffer.PositionKind, b.positions, true);
          colorBuffer(target, b.colors);
          target.setIndices(drawn(b));
        } else {
          if (positions) target.getVertexBuffer(VertexBuffer.PositionKind).updateDirectly(b.positions, 0);
          if (flags) {
            if (changedColors(b)) target.getVertexBuffer(VertexBuffer.ColorKind).updateDirectly(changedColors(b), b.lo);
            if (b.shown) target.setIndices(drawn(b));
          }
        }
        b.shown = false;
        target.setEnabled(b.count > 0);
      }
    },
    dispose() { for (const mesh of [faces, edges, verts]) { mesh.material.dispose(); mesh.dispose(); } },
  };
}
