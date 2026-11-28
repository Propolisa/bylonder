// EEVEE's subsurface scattering (draw/subsurface.js) over a view's targets (draw/view-targets.js): Principled's
// Subsurface Weight, Radius, Scale and method and the Subsurface Scattering node fill the closure's scattering, a
// material's Radius is a profile of the scene's, and in a render pass with a layout materials write it in Babylon's
// pre-pass layout (Babylon's StandardMaterial too); a pass without one (EEVEE Parity off) writes nothing more.
import assert from 'node:assert/strict';
import { Constants, FreeCamera, MeshBuilder, NullEngine, RawTexture, Scene, StandardMaterial, Vector3 } from '@babylonjs/core';
import { nodeMaterialFromTree } from '../src/nodes/blender/shader-nodes.js';
import { subsurfaceProfile, subsurfaceShader } from '../src/draw/subsurface.js';
import { TARGETS, configurePass, layoutFor } from '../src/draw/view-targets.js';

const engine = new NullEngine(), scene = new Scene(engine);
const camera = new FreeCamera('Camera', new Vector3(0, 0, -5), scene);
scene.environmentTexture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
const output = { idname: 'ShaderNodeOutputMaterial', name: 'Material Output' };
async function built(name, node, socket) {
  const { material } = nodeMaterialFromTree(name, scene, { nodes: [{ name: 'Shader', ...node }, output], links: [['Shader', socket, 'Material Output', 'Surface']] });
  const mesh = Object.assign(MeshBuilder.CreateSphere(name, {}, scene), { material });
  for (let i = 0; i < 200 && !material._buildWasSuccessful; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(material._buildWasSuccessful, `${name} builds`);
  return mesh;
}
const principled = (values, properties = {}) => ({ idname: 'ShaderNodeBsdfPrincipled', values: { 'Subsurface Radius': [1, 0.2, 0.1], 'Subsurface Scale': 0.05, ...values }, properties });
const skin = await built('Skin', principled({ 'Subsurface Weight': 1 }, { subsurface_method: 'BURLEY' }), 'BSDF');
const walk = await built('Walk', principled({ 'Subsurface Weight': 0.5 }), 'BSDF');
const node = await built('Node', { idname: 'ShaderNodeSubsurfaceScattering', values: { Radius: [0.5, 0.5, 0.25], Scale: 0.1 } }, 'BSSRDF');
const plain = await built('Plain', principled({ 'Subsurface Weight': 0 }), 'BSDF');
const box = Object.assign(MeshBuilder.CreateBox('Box', {}, scene), { material: new StandardMaterial('Standard', scene) });

// A material that scatters has its Radius as its profile's; one that does not has none.
assert.deepEqual(skin.material.blenderSubsurfaceRadius, [1, 0.2, 0.1]);
assert.deepEqual(node.material.blenderSubsurfaceRadius, [0.5, 0.5, 0.25]);
assert.equal(plain.material.blenderSubsurfaceRadius, null);
// The closure takes EEVEE's radius: Random Walk's (Principled's default method) scaled by 4 pi.
const fragment = (mesh) => mesh.material._fragmentCompilationState.compilationString;
const call = (mesh) => fragment(mesh).split('\n').find((line) => /^\s*bl_node_bsdf_principled\(/.test(line));
assert.match(call(walk), /bl_Subsurface_Scale, 12\.566370614359172, /);
assert.match(call(skin), /bl_Subsurface_Scale, 1.0, /);

// Profiles are the Radius's shape, shared by materials of the same shape, five at most.
const fresh = new Scene(engine);
assert.equal(subsurfaceProfile(fresh, [1, 0.2, 0.1]), 0);
assert.equal(subsurfaceProfile(fresh, [2, 0.4, 0.2]), 0);
assert.equal(subsurfaceProfile(fresh, [0.5, 0.5, 0.25]), 1);
for (let i = 0; i < 6; i++) subsurfaceProfile(fresh, [1, i, 0.5]);
assert.equal(subsurfaceProfile(fresh, [1, 9, 9]), 4);

// Babylon's shader with EEVEE's spread per pixel and the depth test.
const shader = subsurfaceShader();
assert.match(shader, /bl_visible\(vUV,centerDepth\)/);
assert.match(shader, /1\.9-blA\+3\.5\*\(blA-0\.8\)/);

// A device with few draw buffers keeps the most needed targets.
const all = new Set(TARGETS);
assert.deepEqual(layoutFor(all, 8), TARGETS);
assert.deepEqual(layoutFor(all, 2), [Constants.PREPASS_COLOR_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);

// The defines a mesh's material takes in a render pass.
function definesIn(mesh, renderPassId) {
  engine.currentRenderPassId = renderPassId;
  const subMesh = mesh.subMeshes[0];
  for (let i = 0; i < 3; i++) mesh.material.isReadyForSubMesh(mesh, subMesh, false);
  const defines = subMesh.materialDefines;
  engine.currentRenderPassId = 0;
  return defines;
}
// With a layout, the camera's pass writes color, depth, irradiance and albedo, Bylonder's and Babylon's materials alike.
configurePass(scene, camera.renderPassId, layoutFor(all, 8));
for (const mesh of [skin, plain, box]) {
  const defines = definesIn(mesh, camera.renderPassId);
  assert.equal(defines.PREPASS, true, `${mesh.name} writes targets`);
  assert.equal(defines.SCENE_MRT_COUNT, 4);
  assert.deepEqual(['PREPASS_COLOR_INDEX', 'PREPASS_DEPTH_INDEX', 'PREPASS_IRRADIANCE_INDEX', 'PREPASS_ALBEDO_INDEX'].map((k) => defines[k]), [0, 1, 2, 3]);
}
assert.match(fragment(skin), /gl_FragData\[PREPASS_IRRADIANCE_INDEX\] = vec4\(bl_sss_light, bl_sss_radius > 0\.0 \? bl_sss_profile : 1\.0\)/);
// Another pass (another view, or EEVEE Parity off) writes the color alone.
const other = engine.createRenderPassId('other');
for (const mesh of [skin, box]) assert.equal(definesIn(mesh, other).PREPASS, false, `${mesh.name} writes no targets elsewhere`);
configurePass(scene, camera.renderPassId, null);
assert.equal(definesIn(skin, camera.renderPassId).PREPASS, false, 'no targets once the layout is dropped');
