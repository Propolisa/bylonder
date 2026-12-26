// Shares a process
// Blender's particle systems, force fields and rigid bodies, run by Blender's code in the module and drawn by the view
// (main-view.js) as thin instances from one packed buffer: the overlay's shapes by Blender's shaders from each
// particle's point, an instanced object's geometry, hair paths' segments; a frame jumped to shows what playing up to it shows (view-api.cc view_frame_set), and
// a cache bakes.
import assert from 'node:assert/strict';
import { Material, NodeMaterial, NullEngine, Scene } from '@babylonjs/core';
import { shaderNodeClasses, blenderDefaultTree } from '../src/nodes/blender/shader-nodes.js';
import { CurvesPlugin } from '../src/draw/curves.js';
import { buildMesh } from '../src/editors/object/mesh-catalog.js';
import { createSelection } from '../src/editors/object/selection.js';
import { blendData, setContextPointer } from '../src/python/bpy_rna.js';
import { OPERATOR_FINISHED, blenderModule } from '../src/bmesh/bmesh-wasm.js';
import { sceneMain } from './scene-main.js';

const scene = new Scene(new NullEngine()), objects = [];
objects.scene = scene;
const cube = (name) => {
  const node = buildMesh(scene, name, { operator: 'mesh.primitive_cube_add', options: {} });
  node.metadata = { wbId: name, wbCreation: { operator: 'mesh.primitive_cube_add', options: {} } };
  objects.push(node);
  return node;
};
const emitter = cube('Emitter'), puff = cube('Puff');
const selection = createSelection(scene, objects);
selection.replace([emitter]);
const world = { scene, objects }, sync = sceneMain(world, selection);
sync.flush();
setContextPointer(sync.blender.C);
const drawn = (prefix) => scene.meshes.filter((m) => m.name.startsWith(prefix));
const play = (to) => { for (let f = 1; f <= to; f++) sync.frameChanged(f); };

// A particle system as Blender adds it: Halo particles, which the overlay draws as dots of their display size.
const ob = blendData().objects.get('Emitter');
ob.modifiers.new('ParticleSystem', 'PARTICLE_SYSTEM');
const settings = ob.particle_systems[0].settings;
sync.view();
play(30);
const [dots] = drawn('__instances');
assert(dots.thinInstanceCount > 100, `particles born over 30 frames are dots: ${dots.thinInstanceCount}`);
assert.equal(dots.geometry, scene.getMeshByName('__shape DOT').geometry);
// Crosses are lines Blender's shape shader expands each particle into; colored by speed, each particle's point carries
// its speed as its value, which the shader colors it by.
Object.assign(settings, { display_method: 'CROSS', display_color: 'VELOCITY' });
sync.view();
sync.frameChanged(30);
const [crosses] = drawn('__instances'), points = sync.blender.instances().find((g) => g.shape === 'CROSS').data;
assert.equal(crosses.material.fillMode, Material.LineListDrawMode);
assert(points[3] >= 0, `a value: ${points[3]}`);
Object.assign(settings, { display_method: 'RENDER', display_color: 'MATERIAL' });

// Rendered as an object: thin instances of its mesh, sharing its geometry.
settings.render_type = 'OBJECT';
settings.instance_object = blendData().objects.get('Puff');
sync.view();
play(30);
const [carrier] = drawn('__instances');
assert.equal(carrier.thinInstanceCount, sync.blender.instances().find((g) => g.shape === 'OBJECT').data.length / 16);
assert.equal(carrier.geometry, puff.geometry, "the instanced object's geometry is shared, not copied");
assert.equal(drawn('__instances').length, 1, 'instanced particles draw no shapes');
// Hair is curves: each strand's points and Blender's indirection between drawn segments and strands, drawn by
// Blender's curve shape functions, one vertex per segment vertex of the scene's Hair shape (a strip: two).
Object.assign(settings, { type: 'HAIR', render_type: 'PATH', count: 50, hair_length: 0.5 });
blendData().scenes[0].render.hair_type = 'STRIP';
sync.view();
sync.frameChanged(1);
const [strands] = sync.blender.curves(), [hair] = drawn('__curves');
assert.equal(strands.posRad.length / 4, 50 * (2 ** settings.display_step + 1), 'every strand point');
assert.equal(strands.indirection.length, 50 * (2 ** settings.display_step + 2), "a strip's segment per point, and a restart per strand");
assert.equal(hair.getTotalVertices(), strands.indirection.length * 2);
// Each point's time along its strand (Hair Info's Intercept) runs from 0 at the root to 1 at the tip, and each strand
// has its length.
const pointsPerStrand = strands.time.length / 50;
assert.deepEqual([strands.time[0], strands.time[pointsPerStrand - 1]], [0, 1]);
assert.equal(strands.length.length, 50);
assert(Math.abs(strands.length[0] - settings.hair_length) < 0.05, `a strand's length is its hair length: ${strands.length[0]}`);
assert.equal(hair.material, emitter.material);
// A node material draws curves too: Blender's nodes read the curves' geometry, Hair Info its values, and the Hair BSDFs
// shade as EEVEE's diffuse closure.
const hairMaterial = new NodeMaterial('Hair', scene);
blenderDefaultTree(hairMaterial);
const output = hairMaterial._fragmentOutputNodes[0], surface = output.getInputByName('Surface');
const info = new shaderNodeClasses.ShaderNodeHairInfo(), bsdf = new shaderNodeClasses.ShaderNodeBsdfHairPrincipled();
surface.connectedPoint.disconnectFrom(surface);
info.getOutputByName('Intercept').connectTo(bsdf.getInputByName('Roughness'));
bsdf.getOutputByName('BSDF').connectTo(surface);
hairMaterial.attachedBlocks.push(info, bsdf);
await new Promise((built) => { hairMaterial.onBuildObservable.addOnce(built); hairMaterial.build(); });
assert(CurvesPlugin.draws(hairMaterial));
assert.match(hairMaterial._vertexCompilationState._builtCompilationString, /curves_vertex\(/);
assert.match(hairMaterial._fragmentCompilationState._builtCompilationString, /bl_node_hair_info\(/);
// Particle Edit Mode draws the edit's strands, as line strips restarting per strand, and, in Point select mode, its
// keys: inner ones and tips.
assert.equal(sync.blender.run('object.mode_set', { mode: 'PARTICLE_EDIT' }).status, OPERATOR_FINISHED);
blendData().scenes[0].tool_settings.particle_edit.select_mode = 'POINT';
sync.view();
const edit = sync.blender.particleEdit(), keys = settings.hair_step + 1;
assert.equal(edit.indices.filter((i) => i === 0xffffffff).length, 50, 'a restart after each strand');
assert.equal(edit.tips.length / 4, 50);
assert.equal(edit.inner.length / 4, 50 * (keys - 1));
assert.deepEqual(drawn('__particle edit').map((m) => m.isEnabled()), [true, true, true]);
assert.equal(sync.blender.run('object.mode_set', { mode: 'OBJECT' }).status, OPERATOR_FINISHED);
sync.view();
assert.equal(sync.blender.particleEdit(), null);
assert.deepEqual(drawn('__particle edit').map((m) => m.isEnabled()), [false, false, false]);

// A wind field pushes emitted particles along its direction.
Object.assign(settings, { type: 'EMITTER', render_type: 'HALO', count: 200, frame_end: 1, lifetime: 100, normal_factor: 0 });
settings.effector_weights.gravity = 0;
sync.view();
const meanX = () => { const { data } = sync.blender.instances().find((g) => g.shape === 'DOT'); let x = 0; for (let i = 0; i < data.length; i += 16) x += data[i]; return x / (data.length / 16); };
play(20);
const still = meanX();
assert.equal(sync.run(() => sync.blender.run('object.effector_add', { type: 'WIND', rotation: [0, Math.PI / 2, 0] }), { meshes: [] }).status, OPERATOR_FINISHED);
sync.view();
blendData().objects.get('Wind').field.strength = 5;
sync.view();
play(20);
assert(meanX() > still + 0.5, `the wind blows the particles along +X: ${still} to ${meanX()}`);

// A cache bakes every frame of its range.
assert.equal(sync.blender.run('ptcache.bake_all', { bake: true }).status, OPERATOR_FINISHED);
assert(ob.particle_systems[0].point_cache.is_baked, ob.particle_systems[0].point_cache.info);
sync.blender.run('ptcache.free_bake_all', {});

// A rigid body falls; a frame jumped to is the frame played to. A render steps the simulations of a scene that starts
// after them from their own start (frames.js simulate), each frame evaluated once.
selection.replace([puff]);
sync.flush();
assert.equal(sync.run(() => sync.blender.run('rigidbody.object_add', {}), { meshes: [puff] }).status, OPERATOR_FINISHED);
const height = () => { puff.computeWorldMatrix(true); return puff.getAbsolutePosition().y; };
const { blender } = sync, { exports: x } = blenderModule, [main] = blendData().scenes;
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => first + i);
function caughtUp(frame) {
  const evaluated = [];
  for (let f = blender.simulationsNext(frame); f < frame; f = blender.simulationsNext(frame, f + 1)) { evaluated.push(f); blender.step(f); }
  return evaluated;
}
const show = (frame) => { world.animation.time.configure({ frameCurrent: frame }, { record: false }); sync.frameChanged(frame); };
main.frame_start = 20;
assert.deepEqual(caughtUp(25), range(1, 24));
show(25);
const jumped = height();
play(25);
assert(jumped < -3, `it fell: ${jumped}`);
assert(Math.abs(height() - jumped) < 1e-5, `jumping to frame 25 (${jumped}) is playing to it (${height()})`);
main.frame_start = 1;
const replay = (to) => range(1, to).forEach(show);
// It goes on from the last frame its caches hold, read first where the scene is elsewhere: also after the start frame was
// shown again, which has Blender forget how far they were (PointCache.last_exact).
replay(27);
const played = height();
settings.count = 150;
replay(25);
show(1);
show(27);
assert(Math.abs(height() - played) < 1e-5, `from frame 1 to 27, past what is cached (${height()}), is playing to it (${played})`);
show(1);
assert.deepEqual(caughtUp(30), range(27, 29), 'nothing cached is stepped again');
// With motion blur the start frame is evaluated again after the next one, for its shutter.
Object.assign(main.render, { use_motion_blur: true });
settings.count = 100;
show(1);
x.view_simulate_shutter(blender.C);
assert.equal(main.frame_current, 1);
assert.deepEqual([caughtUp(3), caughtUp(4)], [[2], [3]], 'a simulation goes on after its first shutter');
main.render.use_motion_blur = false;
// Playback of a scene that starts at frame 1001 evaluates nothing more where no simulation can step: ended caches, hair
// without dynamics, a disabled modifier, a hidden object, a world that is off.
const viewed = (frame) => x.view_simulations_next(blender.C, -(2 ** 31), frame, true);
main.frame_end = 1100;
sync.view();
main.frame_start = 1001;
main.rigidbody_world.enabled = false;
settings.type = 'HAIR';
sync.view();
show(1001);
assert.equal(viewed(1010), 1010, 'hair without dynamics');
Object.assign(settings, { type: 'EMITTER', frame_end: 1100, lifetime: 1000 });
sync.view();
show(1001);
assert.equal(viewed(1010), 1002, 'particles step, from the start of the scene');
show(1002);
show(1003);
assert.equal(viewed(1004), 1004, 'and go on from there, though they never were at the start of their cache');
ob.modifiers[0].show_viewport = false;
sync.view();
assert.equal(viewed(1010), 1010, 'a disabled modifier');
ob.modifiers[0].show_viewport = true;
ob.hide_viewport = true;
sync.view();
assert.equal(viewed(1010), 1010, 'a hidden object');
console.log('physics ok');
