// What a scene built by code holds beside Blender's data reaches its exported page as the app draws it, in one scene:
// - a texture made from code (Lumen's floor grid), which Babylon's serializer leaves out without a name;
// - an object without a material (City's Ground), in Blender's default surface, not Babylon's white default;
// - a node material whose blocks emit Babylon's helperFunctions include (a TransformBlock of a direction, as the
//   Materials example's), which the blocks use without importing, so the page imports it;
// - a sky dome (Dusk Coast's), which the app shows only in rendered views, with the probe that bakes it;
// - god rays (Dusk Coast's sun): Babylon parses them as a plain post process, without their samples or the pass that
//   draws their mesh, so the page builds them as their class; Post-processing Off in the Branches leaves them out;
// - a camera whose Look At point is keyed (Island's flight): Babylon writes no camera's locked target;
// - a camera turned by its animation (Dusk Coast's flight), as a quaternion, which Babylon's parser gives no camera.
import assert from 'node:assert/strict';
import { FreeCamera, Mesh, MeshBuilder, NodeMaterial, NullEngine, Quaternion, RawTexture, ReflectionProbe, Scene, StandardMaterial, TargetCamera, Vector3, VolumetricLightScatteringPostProcess } from '@babylonjs/core';
import { createAnimationModel } from '../src/blenkernel/animation/model.js';
import { bindProperties, registerObjects } from '../src/blenkernel/animation/bindings.js';
import { createRenderSettings } from '../src/blenkernel/scene/render.js';
import { createSceneSettings } from '../src/blenkernel/scene/settings.js';
import { createWorlds } from '../src/blenkernel/scene/world.js';
import { createMaterialLibrary } from '../src/blenkernel/material/library.js';
import { createModifierSystem } from '../src/modifiers/stack.js';
import { asObject } from '../src/runtime/object-transform.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { writePackage } from './export-package.js';

const engine = new NullEngine(), scene = new Scene(engine), ground = (name) => MeshBuilder.CreateGround(name, { width: 10, height: 10 }, scene);
const camera = new FreeCamera('Camera', new Vector3(0, 2, -8), scene);
const aimed = Object.assign(new TargetCamera('Aimed', new Vector3(0, 2, -8), scene), { lockedTarget: new Vector3(0, 1, 0) });
const turned = Object.assign(new FreeCamera('Turned', new Vector3(0, 2, -8), scene), { rotationQuaternion: Quaternion.Identity() });
scene.activeCamera = camera;
const floor = ground('Floor'), bare = ground('Ground'), surface = ground('Surface'), disc = MeshBuilder.CreateDisc('Sun Disc', {}, scene);
floor.material = new StandardMaterial('Grid', scene);
floor.material.emissiveTexture = RawTexture.CreateRGBATexture(new Uint8Array(4 * 4 * 4).fill(200), 4, 4, scene);
surface.material = new NodeMaterial('Surface', scene);
surface.material.setToDefault();
surface.material.build();
const dome = Object.assign(MeshBuilder.CreateSphere('Sky', { diameter: 100, sideOrientation: Mesh.BACKSIDE }, scene), { infiniteDistance: true });
const probe = new ReflectionProbe('Sky Probe', 16, scene);
probe.renderList.push(dome);
scene.environmentTexture = probe.cubeTexture;
const rays = Object.assign(new VolumetricLightScatteringPostProcess('God Rays', 0.5, camera, disc, 60, undefined, engine, false, scene), { decay: 0.97, exposure: 0.22 });

const cameras = [camera, aimed, turned], animation = createAnimationModel();
const objects = Object.assign([floor, bare, surface, disc, dome, ...cameras.map(asObject)], { scene }), world = { scene, objects, animation };
world.sceneSettings = createSceneSettings(world, { cameras: { list: () => cameras, get: () => camera, set: () => {} } });
world.renderSettings = createRenderSettings(world);
world.materials = createMaterialLibrary(world);
world.worlds = createWorlds(world);
world.modifiers = createModifierSystem(world, { notify: (message) => { throw Error(message); } });
registerObjects(animation, objects);
animation.time.configure({ frameStart: 1, frameEnd: 20 });
const lookAt = bindProperties(animation, aimed, { id: 'aimed', properties: { lockedTarget: { label: 'Look At' } } }).ref('lockedTarget.x'), yaw = animation.ref('object:Turned', 'rotation.y');
for (const [ref, last] of [[lookAt, 4], [yaw, 1]]) {
  animation.insert([ref], 1, 0);
  animation.insert([ref], 20, last);
}
animation.seek(1);
scene.render();
world.worlds.setViewportActive(false);
assert.equal(dome.isEnabled(false), false, 'the app hides the dome outside rendered views');

const files = await exportModule(world), written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine()), page = blend.scene;
assert.ok(page.getMaterialByName('Grid').emissiveTexture, "the page draws the floor's grid");
assert.equal(floor.material.emissiveTexture.name, '', "the app's texture keeps its name");
assert.equal(page.getMeshByName('Ground').material, null, 'the ground has no material');
assert.equal(page.defaultMaterial.getClassName(), scene.defaultMaterial.getClassName(), "the page's default material is the app's");
assert.deepEqual(page.defaultMaterial.albedoColor.asArray(), scene.defaultMaterial.albedoColor.asArray(), 'in its color');
for (const language of ['Shaders', 'ShadersWGSL']) assert.match(files['scene.js'], new RegExp(`import '@babylonjs/core/${language}/ShadersInclude/helperFunctions.js'`), `the page imports ${language}/ helperFunctions`);
assert.ok(page.getMeshByName('Sky').isEnabled(false), 'the page draws the dome');
assert.equal(page.environmentTexture, page.reflectionProbes[0].cubeTexture, 'and lights with the probe that bakes it');
const drawn = page.postProcesses.filter((pp) => pp.name === 'God Rays'), [streamed] = drawn;
assert.equal(drawn.length, 1, 'the god rays once');
assert.ok(streamed instanceof VolumetricLightScatteringPostProcess, 'as god rays');
assert.equal(streamed.mesh?.name, 'Sun Disc', 'from their source');
assert.deepEqual([streamed.decay, streamed.exposure], [rays.decay, rays.exposure], 'with their settings');
assert.match(streamed.getEffect()?.defines ?? '', /NUM_SAMPLES 60/, 'and samples');
blend.playhead.pause();
blend.playhead.seek(20);
assert.ok(Math.abs(page.getCameraByName('Aimed').lockedTarget?.x - 4) < 1e-3, 'the aimed camera looks at the last key');
assert.ok(Math.abs(page.getCameraByName('Turned').rotationQuaternion?.toEulerAngles().y - 1) < 1e-3, 'the turned one is turned at the last frame');
blend.dispose();
written.remove();
const off = await exportModule(world, { branches: { postProcessing: { state: 'OFF', instances: {} } } });
assert.match(off['scene.js'], /const POST_PROCESSES = \[\];/, 'Off ships no post-processes');
console.log("Export code scene: a texture and a node material made from code, Blender's default material, a sky dome, god rays and keyed cameras reach the page as the app draws them");
process.exit(0);
