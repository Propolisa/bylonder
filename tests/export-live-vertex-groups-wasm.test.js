// Live Modifiers: a modifier limited to a vertex group deforms in the page as in the app (Koi Pond's Tail Swing, a
// Simple Deform on the Tail group): the page's mesh carries the object's vertex groups and attributes. A setting's
// control carries the UI range Blender's RNA gives it, and of two settings in one DNA field (Tail Swing's `angle` and
// `factor`) the animated one is the page's control.
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { openExample } from './open-example.js';
import { writePackage } from './export-package.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { blendData } from '../src/python/bpy_rna.js';

const { world, sync } = openExample('vertex-and-weight-paint');
sync.view();
const files = await exportModule(world, { live: true });
const { entities, properties } = JSON.parse(files['scene.ir.json']), modifier = entities['OB:Kohaku/modifier/Tail Swing'];
assert.deepEqual(modifier.inputs.mesh.vertex_groups?.map((g) => g.name), ['Tail'], 'the base mesh carries the vertex group');
const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
await blend.settled();
const owner = 'objects["Kohaku"].modifiers["Tail Swing"]', path = `${owner}.angle`;
assert.ok(path in properties && !(`${owner}.factor` in properties), 'the animated angle is a control, its twin factor is not');
const limit = properties['objects["Showa"].modifiers["Tail Swing"].limits[1]'];
assert.deepEqual([limit.soft_min, limit.soft_max], [0, 1], "a limit's control spans Blender's 0 to 1");
const fish = world.objects.find((n) => n.name === 'Kohaku');
blend.set(path, 0.6);
blendData().path_resolve(owner).angle = 0.6;
sync.view();
await Promise.all([blend.settled(), world.modifiers.settled?.()]);
const app = Array.from(fish.getVerticesData('position')), page = Array.from(blend.scene.getMeshById(fish.id).getVerticesData('position'));
assert.equal(page.length, app.length, 'vertex count');
const off = Math.max(...page.map((v, i) => Math.abs(v - app[i])));
assert.ok(off < 1e-4, `positions off by ${off}`);
blend.dispose();
written.remove();
console.log('Live modifiers: a modifier on a vertex group deforms in the page as in the app; a setting keeps its RNA range, and an animated one the control of its DNA field');
process.exit(0);
