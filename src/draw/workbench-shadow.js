// Solid shading's Shadow (Options > Shadow), as Blender's Workbench draws it (workbench_shadow.cc ShadowPass): each
// object's shadow volume, its edges between faces lit and unlit by the scene's light extruded away from it with caps,
// by Blender's own shader (workbench_shadow.bsl.hh as Blender's shader tool lowers it, gpu-library.js `draw`), counted
// in the view's stencil by the depth-fail method; the composite (workbench-cavity.js) darkens where the count is not
// zero. The shader reads its points by gl_VertexID from a data texture (WebGL 2 has no storage buffers).
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { draw } from '../nodes/blender/gpu-library.js';
import { glslShader, SHADER_TOOL_MACROS } from '../nodes/blender/glsl.js';
import { mesh_batch_cache_edge_detection } from './mesh-batch-cache.js';

const POINTS_ROW = 4096;
// What the shader's create info declares (ShadowPassData, draw_view, draw_modelmat, the point buffer), as uniforms.
const PRELUDE = `precision highp float;
precision highp int;
uniform mat4 modelmat;
uniform mat4 viewmat;
uniform mat4 winmat;
uniform vec4 far_plane;
uniform vec3 light_direction_ws;
uniform sampler2D points_tx;
struct ShadowPassData { vec4 far_plane; vec3 light_direction_ws; };
ShadowPassData pass_data;
vec3 bl_point(uint i) { return texelFetch(points_tx, ivec2(int(i) % ${POINTS_ROW}, int(i) / ${POINTS_ROW}), 0).xyz; }
vec3 drw_point_object_to_world(vec3 lP) { return (modelmat * vec4(lP, 1.0)).xyz; }
vec3 drw_normal_world_to_object(vec3 N) { return transpose(mat3(modelmat)) * N; }
vec4 drw_point_world_to_homogenous(vec3 P) { return winmat * (viewmat * vec4(P, 1.0)); }`;
const MACROS = {
  ...SHADER_TOOL_MACROS, gpu_index_load: [['i'], '(i)'], gpu_attr_load_float3: [['buf', 'attr', 'i'], 'bl_point(i)'],
  CREATE_INFO_workbench_shadow_Resources: '1', SRT_CONSTANT_shadow_pass: '0',
};
// Where GLSL ES differs from the desktop GLSL Blender targets: (text, replacement, reason).
const FIXES = [
  ['float4(NAN_FLT)', 'float4(0.0, 0.0, -2.0, 1.0)', 'GLSL ES has no NaN literal: a vertex past the near plane is clipped the same'],
  [/\b(_emit_strip_vert|_emit_triangle_vert)\(this_, (\d),/g, '$1(this_, $2u,', 'GLSL ES has no implicit int to uint conversion'],
  ['out_invocation_id == 0;', 'out_invocation_id == 0u;', 'GLSL ES has no implicit int to uint conversion'],
];
const fixed = (text) => FIXES.reduce((code, [from, to, reason]) => {
  if (!(typeof from === 'string' ? code.includes(from) : from.test(code))) throw Error(`workbench-shadow.js: the fix (${reason}) no longer applies`);
  return code.replaceAll(from, to);
}, text);

// A variant of Blender's shader (its PipelineGraphic): the volume's sides or its caps, of a manifold mesh or not.
export function shadowShader(caps, manifold) {
  const entry = caps ? 'workbench_shadow_vert_main_caps' : 'workbench_shadow_vert_main';
  const macros = { ...MACROS, [`ENTRY_POINT_${entry}`]: '1', [entry]: 'bl_main', SRT_CONSTANT_double_manifold: manifold ? '0' : '1' };
  return {
    vertex: `${PRELUDE}
${glslShader(fixed(draw['workbench_shadow.bsl.hh']), 'vertex', macros)}
void main() { pass_data = ShadowPassData(far_plane, light_direction_ws); bl_main(); }`,
    fragment: 'precision highp float;\nvoid main() {}',
  };
}

// blender-port: workbench_shadow.cc ShadowPass::init, the light's direction in Blender's world from the scene's
// (scene.display.light_direction), turned to be friendlier to control.
export const shadowDirection = ([x, y, z]) => [-x, z, -y];

// A mesh's volume data (WorkbenchShadow's batches): the points of its edges with their opposite corners
// (DRW_cache_object_edge_detection_get) and of its triangles (DRW_cache_object_surface_get), and whether it is manifold.
function volumeData(mesh) {
  const positions = mesh.getVerticesData('position'), tris = mesh.getIndices() ?? [], adjacency = mesh_batch_cache_edge_detection(mesh);
  const points = (indices) => { const out = new Float32Array(indices.length * 3); indices.forEach((v, i) => out.set(positions.subarray(v * 3, v * 3 + 3), i * 3)); return out; };
  let manifold = true;
  for (let i = 0; i < adjacency.length; i += 4) if (adjacency[i] === adjacency[i + 3]) { manifold = false; break; }
  return { sides: points(adjacency), sideCount: adjacency.length / 4, caps: points(tris), capCount: tris.length / 3, manifold };
}
function pointsTexture(scene, points) {
  const count = points.length / 3, width = Math.min(POINTS_ROW, Math.max(1, count)), height = Math.max(1, Math.ceil(count / POINTS_ROW));
  const texels = new Float32Array(width * height * 4);
  for (let i = 0; i < count; i++) texels.set(points.subarray(i * 3, i * 3 + 3), i * 4);
  return RawTexture.CreateRGBATexture(texels, width, height, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
}

// GPU_STENCIL_OP_COUNT_DEPTH_FAIL under DRW_STATE_DEPTH_GREATER_EQUAL (gl_state.cc): back faces count down, front up.
const DEPTH_FAIL = {
  enabled: true, mask: 0xff, func: Constants.ALWAYS, funcRef: 0, funcMask: 0xff, backFunc: Constants.ALWAYS,
  opStencilFail: Constants.KEEP, opDepthFail: Constants.INCR_WRAP, opStencilDepthPass: Constants.KEEP,
  backOpStencilFail: Constants.KEEP, backOpDepthFail: Constants.DECR_WRAP, backOpStencilDepthPass: Constants.KEEP,
};

export function createShadowPass(scene) {
  const engine = scene.getEngine(), effects = new Map(), volumes = new WeakMap();
  const effect = (caps, manifold) => {
    const key = `${caps}${manifold}`;
    if (!effects.has(key)) {
      const { vertex, fragment } = shadowShader(caps, manifold);
      effects.set(key, engine.createEffect({ vertexSource: vertex, fragmentSource: fragment }, { attributes: [],
        uniformsNames: ['modelmat', 'viewmat', 'winmat', 'far_plane', 'light_direction_ws'], samplers: ['points_tx'], defines: '' }, engine));
    }
    return effects.get(key);
  };
  // A mesh's volume, built again when its positions change.
  const volume = (mesh) => {
    const buffer = mesh.getVertexBuffer('position'), data = buffer?.getData();
    let known = volumes.get(mesh);
    if (known?.data !== data || known?.indices !== mesh.getIndices()?.length) {
      known?.sides.dispose();
      known?.caps.dispose();
      const built = volumeData(mesh);
      known = { data, indices: mesh.getIndices()?.length, manifold: built.manifold, sideCount: built.sideCount, capCount: built.capCount,
        sides: pointsTexture(scene, built.sides), caps: pointsTexture(scene, built.caps) };
      volumes.set(mesh, known);
    }
    return known;
  };
  const ready = () => [true, false].every((caps) => [true, false].every((manifold) => effect(caps, manifold).isReady()));
  return {
    ready,
    // Into the bound targets' stencil, cleared first: the volumes of `meshes` (Babylon meshes, their world matrices
    // Blender's object matrices in Babylon's axes) for the light `direction` (Blender's world, shadowDirection).
    draw(camera, meshes, direction) {
      // The engine's own stencil state while the volumes draw (Babylon applies a material's only to its meshes), applied
      // before the clear, which writes through the stencil mask the last draw left.
      const state = engine.stencilState, saved = Object.fromEntries(Object.keys(DEPTH_FAIL).map((key) => [key, state[key]]));
      Object.assign(state, DEPTH_FAIL);
      engine.applyStates();
      engine.clear(null, false, false, true);
      const light = new Vector3(direction[0], direction[2], direction[1]);
      // The view's far plane in the world, facing away from the eye (ShadowPass::init far_plane).
      const forward = camera.getDirection(Vector3.Forward(scene.useRightHandedSystem)), far = camera.globalPosition.add(forward.scale(camera.maxZ));
      const farPlane = [forward.x, forward.y, forward.z, Vector3.Dot(forward, far)];
      const view = camera.getViewMatrix(), projection = camera.getProjectionMatrix();
      engine.setState(false);
      engine.setDepthWrite(false);
      engine.setDepthFunction(Constants.GEQUAL);
      engine.setColorWrite(false);
      for (const mesh of meshes) {
        const shape = volume(mesh);
        for (const [caps, texture, count] of [[false, shape.sides, shape.sideCount * 6 * (shape.manifold ? 1 : 2)], [true, shape.caps, shape.capCount * 6]]) {
          if (!count) continue;
          const fx = effect(caps, shape.manifold);
          engine.enableEffect(fx);
          engine.bindBuffers({}, null, fx);
          fx.setMatrix('modelmat', mesh.getWorldMatrix());
          fx.setMatrix('viewmat', view);
          fx.setMatrix('winmat', projection);
          fx.setFloat4('far_plane', ...farPlane);
          fx.setFloat3('light_direction_ws', light.x, light.y, light.z);
          fx.setTexture('points_tx', texture);
          engine.drawArraysType(Constants.MATERIAL_TriangleFillMode, 0, count);
        }
      }
      engine.setColorWrite(true);
      engine.setDepthFunction(Constants.LEQUAL);
      engine.setDepthWrite(true);
      Object.assign(state, saved);
    },
    dispose() { for (const fx of effects.values()) fx.dispose(); },
  };
}
