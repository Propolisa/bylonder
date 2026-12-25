// Shares a process
// EEVEE's raytraced transmission (draw/screen-refraction.js): a material with Raytraced Transmission refracts the opaque
// scene, drawn for each camera into a target projected on screen, while the scene's Raytracing is on, and the world
// otherwise; the target holds the opaque objects only, not the surface that refracts nor what blends over it.
import assert from 'node:assert/strict';
import { FreeCamera, MeshBuilder, NullEngine, RawTexture, Scene, Texture, Vector3 } from '@babylonjs/core';
import { nodeMaterialFromTree } from '../src/nodes/blender/shader-nodes.js';
import { setShaderHost, shaderHost } from '../src/io_scene_babylon/runtime/shader-host.js';
import { screenRefractionChanged, setScreenRefraction } from '../src/draw/screen-refraction.js';
import { until } from './until.js';

const scene = new Scene(new NullEngine());
new FreeCamera('Camera', new Vector3(0, 0, -5), scene);
scene.environmentTexture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
// A cornea as Rain's: Glossy and Refraction added.
const tree = { nodes: [{ idname: 'ShaderNodeBsdfGlossy', name: 'Glossy' }, { idname: 'ShaderNodeBsdfRefraction', name: 'Refraction' },
  { idname: 'ShaderNodeAddShader', name: 'Add' }, { idname: 'ShaderNodeOutputMaterial', name: 'Material Output' }],
links: [['Glossy', 'BSDF', 'Add', 'Shader'], ['Refraction', 'BSDF', 'Add', 'Shader_001'], ['Add', 'Shader', 'Material Output', 'Surface']] };
const { material } = nodeMaterialFromTree('Cornea', scene, tree);
const glass = Object.assign(MeshBuilder.CreateSphere('Glass', {}, scene), { material });
const wall = MeshBuilder.CreateBox('Wall', {}, scene);
await until(() => material._buildWasSuccessful);
const texture = () => material.getBlockByName('blender:refraction')._getTexture();

assert.equal(texture(), scene.environmentTexture, 'without Raytraced Transmission it refracts the world');
// Its Material's Raytraced Transmission turned on, as the host gives it.
const { setting } = shaderHost;
setShaderHost({ setting: (owner, path) => (owner === material && path === 'use_raytrace_refraction') || setting(owner, path) });
screenRefractionChanged(material);
assert.equal(texture(), scene.environmentTexture, 'nor with it while the scene does not raytrace');
setScreenRefraction(scene, true);
const target = texture();
assert.ok(!target.isCube && target.coordinatesMode === Texture.PROJECTION_MODE, 'with both it refracts the scene, projected on screen');
assert.ok(scene.customRenderTargets.includes(target), 'drawn for each camera before its pass');
assert.ok(target.renderListPredicate(wall) && !target.renderListPredicate(glass), 'of the opaque objects, not the refracting one');
setScreenRefraction(scene, false);
assert.equal(texture(), scene.environmentTexture, 'Raytracing off: the world again');
assert.ok(!scene.customRenderTargets.length, 'and the scene draws no target');
console.log('Screen refraction: Raytraced Transmission refracts the opaque scene while the scene raytraces, else the world');
