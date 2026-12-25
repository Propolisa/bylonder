// What Blender's overlay engine draws over the Image and UV Editor's image (draw/engines/overlay), through the region's
// View2D: the grid of the 0..1 tiles and their outline (overlay_grid.hh init_space_image), and the UVs being edited with
// their outlined edges and points (overlay_mesh.hh MeshUVs, overlay_edit_uv_*.glsl), or the active object's as a wireframe.
// Colors are linear: the scene shows them as sRGB (image-view.js), as Blender's viewport shows a theme's (overlay-blend.js).
import { Constants, Effect, Mesh, ShaderMaterial, VertexBuffer, VertexData } from '@babylonjs/core';
import { colorShade } from '../editors/interface/userdef-default-theme.js';
import { linear, shown } from './overlay-blend.js';
import { pointSprites, setPoints, POINT_SPRITE_FRAGMENT, POINT_SPRITE_OPTIONS, POINT_SPRITE_VERTEX } from './point-sprites.js';

export const toLinear = (c) => { const [r, g, b, a] = shown(c); return [...[r, g, b].map(linear), a]; };

Effect.ShadersStore.blImageFlatVertexShader = `precision highp float;
attribute vec3 position; attribute vec4 color; uniform mat4 worldViewProjection; varying vec4 vColor;
void main() { vColor = color; gl_Position = worldViewProjection * vec4(position.xy, 0.5, 1.0); }`;
Effect.ShadersStore.blImageFlatFragmentShader = `precision highp float;
varying vec4 vColor;
void main() { gl_FragColor = vColor; }`;

// blender-port: overlay_edit_uv_edges_vert.glsl and _frag.glsl: each edge a quad of pixels along its snapped ends, its
// color inside a dark outline. position: this end and the side, other: the other end and which this is.
const DISC_RADIUS = 1.05 / Math.sqrt(Math.PI);
Effect.ShadersStore.blUVEdgeVertexShader = `precision highp float;
attribute vec3 position; attribute vec3 other; attribute vec4 color;
uniform mat4 worldViewProjection; uniform vec2 viewport; uniform float halfSize;
varying vec4 vColor; varying float edgeCoord;
vec2 snapped(vec2 uv) { vec2 p = (worldViewProjection * vec4(uv, 0.5, 1.0)).xy; return floor(p * viewport * 0.5) / (viewport * 0.5) + 0.5 / viewport; }
void main() {
  vec2 a = snapped(position.xy), b = snapped(other.xy), along = (a - b) * viewport * other.z;
  vec2 dir = length(along) > 0.0 ? normalize(along) : vec2(1.0, 0.0);
  edgeCoord = halfSize * position.z;
  vColor = color;
  gl_Position = vec4(a + vec2(-dir.y, dir.x) * ceil(halfSize) * position.z * 2.0 / viewport, 0.5, 1.0);
}`;
Effect.ShadersStore.blUVEdgeFragmentShader = `precision highp float;
varying vec4 vColor; varying float edgeCoord; uniform float edgeSize; uniform float outline;
float line_step(float d) { return smoothstep(${0.5 - DISC_RADIUS}, ${0.5 + DISC_RADIUS}, d); }
void main() {
  float dist = abs(edgeCoord) - max(edgeSize - 0.5, 0.0);
  float inner = line_step(dist), outer = line_step(dist - max(edgeSize, 1.0));
  gl_FragColor = vec4(outline > 0.0 ? mix(vColor.rgb, vec3(0.0), inner) : vColor.rgb, vColor.a * (1.0 - (outline > 0.0 ? outer : inner)));
}`;

// blender-port: overlay_edit_uv_verts_vert.glsl and _frag.glsl.
Effect.ShadersStore.blUVVertVertexShader = `precision highp float;
attribute vec3 position; attribute vec3 point; attribute vec4 color;
uniform mat4 worldViewProjection; uniform float dotSize; varying vec4 vColor;
${POINT_SPRITE_VERTEX}
void main() { vColor = color; gl_Position = bl_point_sprite(worldViewProjection * vec4(point.xy, 0.5, 1.0), dotSize); }`;
Effect.ShadersStore.blUVVertFragmentShader = `precision highp float;
varying vec4 vColor; uniform float dotSize;
${POINT_SPRITE_FRAGMENT}
void main() {
  float radius = 0.5 * dotSize, dist = length(bl_point_coord - vec2(0.5)) * dotSize;
  gl_FragColor = vec4(vColor.rgb, dist > radius - 0.875 ? 0.0 : vColor.a * (1.0 - smoothstep(radius - 1.75, radius - 0.75, dist)));
}`;

const STEPS_LEN = 8, STEPS_DRAW = 3;
// blender-port: image_draw.cc ED_space_image_grid_steps, overlay_grid.hh init_space_image and overlay_grid_vert.glsl:
// the lines of the grid's levels in 0..1 space, a level's under the coarser one's, as [[x0, y0, x1, y1], color].
function gridLines({ grid_shape_source: source, custom_grid_subdivisions: custom, tile_grid_shape: [columns, rows] }, imageSize, pixelSize, colors) {
  const step = (axis, i) => (source === 'FIXED' ? 1 / custom[axis] : source === 'PIXEL' ? 1 / imageSize[axis] : STEPS_LEN ** (i - STEPS_LEN));
  const steps = Array.from({ length: STEPS_LEN }, (_, i) => [0, 1].map((axis) => step(axis, i) * (i && step(0, i) === step(0, i - 1) ? 10 : 1)));
  const distance = (pixelSize * 256 / STEPS_LEN ** 2) * 2;
  const at = (i) => Math.min(...steps[i]);
  const found = steps.findIndex((_, i) => at(i) >= distance), below = found > 0 ? at(found - 1) : 0;
  const level = found < 0 ? STEPS_LEN : found + (distance - below) / (at(found) - below), fraction = level % 1;
  const lines = [];
  for (let line = 0; line < STEPS_DRAW; line++) {
    const [dx, dy] = steps[Math.min(STEPS_LEN - 1, Math.floor(level) + line)];
    const fade = Math.min(1, Math.max(0, (dx * 0.5 - pixelSize) / (dx * 0.5 - dx * 2 * 0.25 ** 3)));
    const alpha = Math.min(1, line + 1 - fraction) * fade * fade * (3 - 2 * fade), emphasis = Math.min(1, Math.max(0, line - fraction));
    if (alpha <= 0) continue;
    const color = colors.grid.map((c, i) => c + (colors.emphasis[i] - c) * emphasis);
    color[3] *= alpha;
    for (let i = 0; i <= Math.round(columns / dx); i++) lines.push([[i * dx, 0, i * dx, rows], color]);
    for (let i = 0; i <= Math.round(rows / dy); i++) lines.push([[0, i * dy, columns, i * dy], color]);
  }
  // Each place's line is its coarsest level's, drawn first in Blender (depth test).
  return [...new Map(lines.map((line) => [line[0].map((v) => v.toFixed(6)).join(), line])).values()];
}

export function createImageOverlays(scene, engine) {
  let order = 1;
  const material = (name, shader, options) => Object.assign(new ShaderMaterial(name, scene, shader, { needAlphaBlending: true, ...options, uniforms: ['worldViewProjection', ...(options.uniforms ?? [])] }),
    { backFaceCulling: false, disableDepthWrite: true, depthFunction: Constants.ALWAYS, alphaMode: Constants.ALPHA_COMBINE });
  const part = (name, mat) => Object.assign(new Mesh(name, scene), { isPickable: false, alwaysSelectAsActiveMesh: true, material: mat, alphaIndex: order++ });
  const flat = (name, fillMode) => Object.assign(material(name, 'blImageFlat', { attributes: ['position', 'color'] }), { fillMode });
  const back = part('Grid Background', flat('Grid Background', Constants.MATERIAL_TriangleFillMode));
  const lines = part('Grid', flat('Grid', Constants.MATERIAL_LineListDrawMode));
  const faces = part('UV Faces', flat('UV Faces', Constants.MATERIAL_TriangleFillMode));
  const edges = part('UV Edges', material('UV Edges', 'blUVEdge', { attributes: ['position', 'other', 'color'], uniforms: ['viewport', 'halfSize', 'edgeSize', 'outline'] }));
  const verts = pointSprites(part('UV Vertices', material('UV Vertices', 'blUVVert', { attributes: ['position', 'color', ...POINT_SPRITE_OPTIONS.attributes], uniforms: ['dotSize', ...POINT_SPRITE_OPTIONS.uniforms], defines: POINT_SPRITE_OPTIONS.defines })));
  edges.material.onBindObservable.add(() => edges.material.getEffect().setFloat2('viewport', engine.getRenderWidth(), engine.getRenderHeight()));

  function geometry(mesh, { positions, colors, other, indices }) {
    mesh.setEnabled(positions.length > 0);
    if (!positions.length) return;
    Object.assign(new VertexData(), { positions, indices: indices ?? positions.slice(0, positions.length / 3).map((_, i) => i) }).applyToMesh(mesh, true);
    mesh.setVerticesData(VertexBuffer.ColorKind, colors, true, 4);
    if (other) mesh.setVerticesData('other', other, true, 3);
  }
  return {
    // The grid of the space's tiles, `pixelSize` a pixel's width in 0..1 space, or their outline alone where an image is over
    // it (`covered`); null hides both.
    grid(uvEditor, imageSize, pixelSize, theme, covered) {
      if (!uvEditor) { back.setEnabled(false); lines.setEnabled(false); return; }
      const space = toLinear(theme.space.back), shaded = (color, offset) => toLinear(colorShade([...color], offset));
      const colors = { grid: shaded(theme.grid ?? theme.space.back, 10), emphasis: shaded(theme.grid ?? theme.space.back, 20) };
      const [columns, rows] = uvEditor.tile_grid_shape, middle = space.map((v, i) => (i < 3 ? (v + colors.grid[i]) / 2 : 1));
      geometry(back, { positions: covered ? [] : [0, 0, 0, columns, 0, 0, columns, rows, 0, 0, rows, 0], colors: Array(4).fill(middle).flat(), indices: [0, 1, 2, 0, 2, 3] });
      const border = shaded(theme.space.back, 60), positions = [], vertexColors = [];
      const line = ([x0, y0, x1, y1], color) => { positions.push(x0, y0, 0, x1, y1, 0); vertexColors.push(...color, ...color); };
      if (!covered) for (const [ends, color] of gridLines(uvEditor, imageSize, pixelSize, colors)) line(ends, color);
      for (let x = 0; x < columns; x++) for (let y = 0; y < rows; y++) for (const ends of [[x, y, x + 1, y], [x, y + 1, x + 1, y + 1], [x, y, x, y + 1], [x + 1, y, x + 1, y + 1]]) line(ends, border);
      geometry(lines, { positions, colors: vertexColors });
    },
    // The UVs: faces as triangles ({ positions, colors }), edges ([[x0, y0, x1, y1, color at each end]], drawn in order),
    // and points ({ positions, colors }); `outlined` edges, or a wireframe's plain ones. Null hides them.
    uvs(shown, { edgeWidth = 1, vertexSize = 3, outlined = true } = {}) {
      if (!shown) { for (const mesh of [faces, edges, verts]) mesh.setEnabled(false); return; }
      geometry(faces, shown.faces);
      const positions = [], other = [], colors = [], indices = [];
      for (const [x0, y0, x1, y1, from, to] of shown.edges) {
        const first = positions.length / 3;
        positions.push(x0, y0, 1, x0, y0, -1, x1, y1, 1, x1, y1, -1);
        other.push(x1, y1, 1, x1, y1, 1, x0, y0, -1, x0, y0, -1);
        colors.push(...from, ...from, ...to, ...to);
        indices.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
      }
      geometry(edges, { positions, other, colors, indices });
      const size = Math.max(1, edgeWidth) / 2;
      edges.material.setFloat('edgeSize', size);
      edges.material.setFloat('outline', outlined ? 1 : 0);
      edges.material.setFloat('halfSize', size + (outlined ? Math.max(size, 1) : 0) + 0.5);
      setPoints(verts, { point: [shown.points.positions, 3], color: [shown.points.colors, 4] }, shown.points.positions.length / 3);
      verts.setEnabled(shown.points.positions.length > 0);
      verts.material.setFloat('dotSize', (vertexSize * (globalThis.devicePixelRatio ?? 1) + 1.5) * Math.SQRT2);
    },
  };
}
