// The Image Editor's main region as Blender's draw engines draw it, by Babylon in a scene of its own on the app's
// engine: the image through the region's View2D, over the transparency checkerboard (image_engine_color_frag), and what
// the overlay engine draws over it (draw/overlay-image.js): the grid, and the UVs being edited, colored by their UV
// selection (image-api.cc view_edit_uv_extract), or the active object's. It draws in linear light, shown as sRGB last.
import { Color4, Constants, Effect, FreeCamera, Mesh, MeshBuilder, PostProcess, RawTexture, Scene, ShaderMaterial, Texture, Vector3 } from '@babylonjs/core';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { contextStruct, pointerOf } from '../../python/bpy_rna.js';
import { imageTexture, imagePremultiplied } from '../../imbuf/image-textures.js';
import { createImageOverlays, toLinear } from '../../draw/overlay-image.js';
import { cursorCircle, cursorLines } from '../../draw/overlay-cursor.js';

const { exports: x } = blenderModule;
// overlay_shader_shared.hh's flags, as view_edit_uv_extract gives them per corner.
const VERT_UV_SELECT = 1 << 3, VERT_UV_PINNED = 1 << 4, EDGE_UV_SELECT = 1 << 5, FACE_UV_ACTIVE = 1 << 6, FACE_UV_SELECT = 1 << 7;
const PINNED = [1, 0, 0, 1];

// The image, its alpha over Blender's transparency checkerboard, in the linear light it is kept in.
Effect.ShadersStore.blImageVertexShader = `precision highp float;
attribute vec3 position; attribute vec2 uv; uniform mat4 worldViewProjection; varying vec2 vUV;
void main() { vUV = uv; gl_Position = worldViewProjection * vec4(position, 1.0); }`;
Effect.ShadersStore.blImageFragmentShader = `precision highp float;
varying vec2 vUV; uniform sampler2D image; uniform bool imagePremultiplied; uniform float checkerSize; uniform vec3 checkerA; uniform vec3 checkerB;
void main() {
  vec4 color = texture(image, vUV);
  if (imagePremultiplied && !(color.a == 0.0 || color.a == 1.0)) color.rgb /= color.a;
  vec2 cell = floor(gl_FragCoord.xy / checkerSize);
  vec3 checker = mod(cell.x + cell.y, 2.0) < 1.0 ? checkerB : checkerA;
  gl_FragColor = vec4(mix(checker, max(color.rgb, 0.0), clamp(color.a, 0.0, 1.0)), 1.0);
}`;
// The Standard view transform, until the display transform is OpenColorIO's.
Effect.ShadersStore.blImageDisplayFragmentShader = `precision highp float;
varying vec2 vUV; uniform sampler2D textureSampler;
void main() {
  vec3 c = max(texture2D(textureSampler, vUV).rgb, 0.0);
  gl_FragColor = vec4(mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), 1.0);
}`;

// The 2D cursor (overlay_cursor.hh), as the 3D View's in the plane of the region, a unit to each side.
function cursorElement() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '-1.05 -1.05 2.1 2.1');
  svg.setAttribute('class', 'bl-image-cursor');
  for (const { positions, colors } of [cursorCircle(), cursorLines()]) {
    for (let i = 0; i < positions.length / 3; i += 2) {
      const [x1, y1, , x2, y2] = positions.slice(i * 3), [r, g, b] = colors.slice(i * 4).map((v) => Math.round(v * 255));
      if (x1 === x2 && y1 === y2) continue;
      const line = document.createElementNS(svg.namespaceURI, 'line');
      for (const [name, value] of Object.entries({ x1, y1: -y1, x2, y2: -y2, stroke: `rgb(${r} ${g} ${b})` })) line.setAttribute(name, value);
      svg.append(line);
    }
  }
  return svg;
}

export function createImageView(main, engine, views) {
  const canvas = Object.assign(document.createElement('canvas'), { className: 'bl-image-view' });
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
  const cursor = cursorElement();
  main.prepend(canvas, cursor);
  const scene = new Scene(engine);
  scene.skipPointerMovePicking = true;
  const camera = new FreeCamera('Image Editor', new Vector3(0, 0, -1), scene);
  camera.mode = FreeCamera.ORTHOGRAPHIC_CAMERA;
  camera.setTarget(Vector3.Zero());
  camera.minZ = 0.01;
  // The image spans the view's 0..1 square (image_main_region_set_view2d normalizes the View2D to it).
  const quad = MeshBuilder.CreatePlane('Image', { size: 1, sideOrientation: Mesh.DOUBLESIDE }, scene);
  quad.position.set(0.5, 0.5, 0.5);
  quad.isPickable = false;
  const material = new ShaderMaterial('Image', scene, 'blImage', { attributes: ['position', 'uv'], uniforms: ['worldViewProjection', 'imagePremultiplied', 'checkerSize', 'checkerA', 'checkerB'], samplers: ['image'] });
  material.backFaceCulling = false;
  material.setFloat('checkerSize', 8);
  for (const [name, value] of [['checkerA', 0.15], ['checkerB', 0.2]]) { const [r, g, b] = toLinear([value, value, value]); material.setColor3(name, { r, g, b }); }
  quad.material = material;
  const empty = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
  const view = views.add({ canvas, camera, active: true, input: false });
  new PostProcess('Image Display', 'blImageDisplay', { camera, engine, size: 1, samplingMode: Texture.NEAREST_SAMPLINGMODE, textureType: Constants.TEXTURETYPE_HALF_FLOAT });
  const overlays = createImageOverlays(scene, engine);
  let shown = null;

  // The edit mesh of the object in Edit Mode as the UV Editor shows it (uvedit_face_visible_test and the flags), what is
  // selected drawn last, as Blender's depths put it on top.
  function editedUVs(edit, theme, { vertices, edgeSelect }, { edge_display_type: style, show_faces: showFaces, uv_opacity: opacity }) {
    const header = x.view_edit_uv_extract(pointerOf(contextStruct().scene)[2], edit.ob);
    if (!header) return null;
    const [corners, faceCount, uvPointer, flagPointer, visiblePointer] = new Uint32Array(x.memory.buffer, header >>> 0, 5);
    const uvs = new Float32Array(x.memory.buffer, uvPointer >>> 0, corners * 2).slice();
    const flags = new Uint8Array(x.memory.buffer, flagPointer >>> 0, corners).slice(), visible = new Uint8Array(x.memory.buffer, visiblePointer >>> 0, faceCount).slice();
    const offs = edit.mesh.face_offsets, triangles = edit.mesh.corner_tris(), owners = edit.mesh.corner_tri_faces();
    const [face, faceSelect, active, wire, edgeColor, vertex, vertexSelect] = [theme.face, theme.face_select, theme.editmesh_active, theme.wire_edit, theme.edge_select, theme.vertex, theme.vertex_select].map(toLinear);
    const plain = { BLACK: [0, 0, 0, 1], WHITE: [1, 1, 1, 1], DASH: [0.35, 0.35, 0.35, 1] }[style], unselected = plain ?? (edgeSelect ? wire.map((c, i) => (i < 3 ? c * 0.5 : c)) : wire);
    for (const color of [face, faceSelect, active]) color[3] *= opacity;
    if (vertices) edgeColor[3] = unselected[3] = opacity;
    const faces = { positions: [], colors: [] }, edges = [[], []], points = [{ positions: [], colors: [] }, { positions: [], colors: [] }];
    for (let t = 0; showFaces && t < owners.length; t++) {
      if (!visible[owners[t]]) continue;
      const flag = flags[triangles[t * 3]], color = flag & FACE_UV_ACTIVE ? active : flag & FACE_UV_SELECT ? faceSelect : face;
      for (let k = 0; k < 3; k++) { const c = triangles[t * 3 + k]; faces.positions.push(uvs[c * 2], uvs[c * 2 + 1], 0); faces.colors.push(...color); }
    }
    for (let f = 0; f < faceCount; f++) {
      if (!visible[f]) continue;
      for (let c = offs[f]; c < offs[f + 1]; c++) {
        const next = c + 1 < offs[f + 1] ? c + 1 : offs[f], select = edgeSelect ? EDGE_UV_SELECT : VERT_UV_SELECT;
        const from = !!(flags[c] & select), to = edgeSelect ? from : !!(flags[next] & select);
        edges[from && to ? 1 : 0].push([uvs[c * 2], uvs[c * 2 + 1], uvs[next * 2], uvs[next * 2 + 1], from ? edgeColor : unselected, to ? edgeColor : unselected]);
        if (!vertices) continue;
        const selected = !!(flags[c] & (VERT_UV_SELECT | FACE_UV_SELECT)), list = points[selected ? 1 : 0];
        list.positions.push(uvs[c * 2], uvs[c * 2 + 1], 0);
        list.colors.push(...(selected ? vertexSelect : flags[c] & VERT_UV_PINNED ? PINNED : vertex));
      }
    }
    return { faces, edges: edges.flat(), points: { positions: points.flatMap((p) => p.positions), colors: points.flatMap((p) => p.colors) } };
  }
  // The active object's UVs as a guide (show_wireframe_uv_guide), in the theme's UV shadow color.
  function guideUVs(object, theme, opacity) {
    const header = object ? x.view_mesh_uv(pointerOf(object)[2]) : 0;
    if (!header) return null;
    const [corners, faceCount, uvPointer, offsetPointer] = new Uint32Array(x.memory.buffer, header >>> 0, 4);
    const uvs = new Float32Array(x.memory.buffer, uvPointer >>> 0, corners * 2), offs = new Int32Array(x.memory.buffer, offsetPointer >>> 0, faceCount + 1);
    const color = toLinear(theme.uv_shadow), edges = [];
    color[3] *= opacity;
    for (let f = 0; f < faceCount; f++) {
      const first = offs[f], end = offs[f + 1];
      for (let c = first; c < end; c++) {
        const next = c + 1 < end ? c + 1 : first;
        edges.push([uvs[c * 2], uvs[c * 2 + 1], uvs[next * 2], uvs[next * 2 + 1], color, color]);
      }
    }
    return { faces: { positions: [], colors: [] }, edges, points: { positions: [], colors: [] } };
  }
  // Which elements show and what an edge's color says (MeshUVs::begin_sync).
  function elements({ tool_settings: settings }) {
    if (!settings.use_uv_select_sync) return { vertices: settings.uv_select_mode !== 'EDGE', edgeSelect: settings.uv_select_mode === 'EDGE' };
    const [vertex] = settings.mesh_select_mode;
    return { vertices: settings.uv_sticky_select_mode === 'SHARED_VERTEX' || vertex, edgeSelect: !vertex };
  }

  return {
    // Drawn as the region's draw left its View2D ([cur xmin, xmax, ymin, ymax, mask...]): the space's image and, in the
    // UV editor, the edit mesh's UVs.
    draw({ space, view2d, edit }) {
      const [xmin, xmax, ymin, ymax] = view2d;
      Object.assign(camera, { orthoLeft: xmin, orthoRight: xmax, orthoBottom: ymin, orthoTop: ymax });
      const context = contextStruct(), theme = context.preferences.themes[0].image_editor;
      scene.clearColor = new Color4(...toLinear(theme.space.back).slice(0, 3), 1);
      const image = space.image, key = image ? image.session_uid : null;
      const texture = key !== shown && image ? imageTexture(image, scene, { extension: 'EXTEND' }) : null;
      if (texture) {
        material.setTexture('image', texture);
        material.setInt('imagePremultiplied', imagePremultiplied(texture) ? 1 : 0);
        shown = key;
      } else if (key !== shown) {
        // An image without pixels (a render not made yet) is the checkerboard alone.
        material.setTexture('image', empty);
        shown = null;
      }
      quad.setEnabled(!!image);
      const { overlay, uv_editor: uv, mode } = space, overlaid = overlay.show_overlays;
      const covered = !!image && !uv.show_grid_over_image, pixelSize = (xmax - xmin) / Math.max(1, view2d[5] - view2d[4]);
      overlays.grid(overlaid && overlay.show_grid_background ? uv : null, image ? [...image.size].map((n) => n || 256) : [256, 256], pixelSize, theme, covered);
      const edited = overlaid && mode === 'UV' && edit ? editedUVs(edit, theme, elements(context), uv) : null;
      const guide = !edited && overlaid && uv.show_uv && ['UV', 'PAINT'].includes(mode) && context.mode !== 'EDIT_MESH' ? guideUVs(context.active_object, theme, uv.uv_edge_opacity) : null;
      overlays.uvs(edited ?? guide, { edgeWidth: theme.edge_width, vertexSize: theme.vertex_size, outlined: !!edited && uv.edge_display_type === 'OUTLINE' });
      const [cx, cy] = space.cursor_location;
      cursor.toggleAttribute('hidden', !overlaid || !['UV', 'MASK'].includes(mode));
      Object.assign(cursor.style, { left: `${(100 * (cx - xmin)) / (xmax - xmin)}%`, bottom: `${(100 * (cy - ymin)) / (ymax - ymin)}%` });
      views.wake();
    },
    dispose() { views.remove(view); scene.dispose(); canvas.remove(); cursor.remove(); },
  };
}
