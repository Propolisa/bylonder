// tags: behaviors, physics
// Rock Hard Café (examples/rock-hard-cafe), the test of the game code design: on the café's scene, headless and
// seeded, the barista's hand (the pointer, over the counter) slaps the machine's button, which brews a mug onto its
// tray; the hand grabs it from above, is drawn back around the sugar jar and sets it down on the waiting rock. The rock
// shivers, spills it off (Havok), and the mug breaks on the ground into its pieces; the rock takes the stain on its run
// material while the .blend's stays clean, and leaves; the next rock comes up. A swipe knocks a jar off the counter:
// that rock gets angry and in the end leaves angry. WASD walks the barista as the camera shows it; by touch a finger's
// drag moves the hand as a trackpad moves a cursor, and past its reach the barista walks after it, never out of the
// Play Area; and every body the hand can hit sounds as it is hit. The rig's live outputs are written a float at a time,
// and each bone is posed when what its writers wrote is next read, not once per float (runtime/blend-scene.js).
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { Bone, Matrix, Vector3 } from '@babylonjs/core';

register('./fixtures/example-loader.mjs', import.meta.url);
const { run } = await import('./game-test.js');
const { default: Shift } = await import('../examples/rock-hard-cafe/src/systems/shift.js');
const { default: Subtitles } = await import('../examples/rock-hard-cafe/src/systems/subtitles.js');

const game = await run('examples/rock-hard-cafe', { seed: 1 }); // a counter, a machine, a barista, one rock
const scene = game.blend.scene, rock = game.find('Rock'), barista = game.find('Barista');
const at = (name) => scene.getNodeByName(name).getAbsolutePosition().clone();
const palm = () => scene.getMeshByName('Palm').getAbsolutePosition();
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const reachTo = async (to, seconds = 0.8) => { game.point(new Vector3(to.x, 1.12, to.z)); await game.step({ seconds }); };

const machine = game.find('Machine'), button = at('Machine Button');
await game.step({ seconds: 0.5 });
// Bones posed between the end of Babylon's animation and the end of the frame: the controls' placements.
{
  const matrix = Object.getOwnPropertyDescriptor(Bone.prototype, '_matrix'), placed = new Map(), frames = 30;
  let counting = false;
  Object.defineProperty(Bone.prototype, '_matrix', { ...matrix, set(value) { if (counting) placed.set(this, (placed.get(this) ?? 0) + 1); matrix.set.call(this, value); } });
  const began = scene.onAfterAnimationsObservable.add(() => { counting = true; }, undefined, true), ended = scene.onAfterRenderObservable.add(() => { counting = false; });
  await game.step({ seconds: frames / 60 });
  Object.defineProperty(Bone.prototype, '_matrix', matrix);
  began.remove();
  ended.remove();
  const most = Math.max(...placed.values()) / frames;
  assert.ok(placed.size > 10, `the barista's rig places its bones: ${placed.size}`);
  assert.ok(most <= 3, `each bone is placed once for each run of what writes or reads it: ${most.toFixed(2)} times a frame`);
}
const cups = () => [...game.world.instances.values()].filter((i) => i.definition.name === 'Cup').map((i) => i.handlers);
assert.equal(cups().length, 0, 'the machine waits to be asked');
assert.equal(machine.doing, 'idle', 'its button glows ready');
// A slap on the button: the hand brought in front of its face, on the barista's side, then pushed onto it.
await reachTo(button.add(new Vector3(0, 0, -0.25)), 4);
await reachTo(button.add(new Vector3(0, 0, 0.05)), 0.4);
assert.equal(machine.doing, 'grinding', 'a slap on the button starts a brew');
await reachTo(new Vector3(0.3, 0, -0.85), 0.5);
await game.step({ seconds: 9 });
assert.equal(machine.doing, 'done', 'it grinds, pours, steams and rings, done');
assert.equal(cups().length, 1, 'the machine brews a mug onto its tray');
const cup = cups()[0], jar = at('Sugar Jar');
assert.ok(flat(cup.entity.node.getAbsolutePosition(), at('Tray Spot')) < 0.02, 'the cup stands on the tray');

// The hand goes over the cup, the barista stepping after it, and closes on it from above.
await reachTo(cup.top(), 2.5);
assert.ok(flat(palm(), cup.top()) < cup.radius, `the palm is over the cup: ${palm()} and ${cup.top()}`);
game.input.hold('Grab');
await game.step({ seconds: 0.2 });
assert.equal(barista.holding, cup, 'Grab closes the hand on the cup');
// Drawn back toward the barista and round the sugar jar, the cup keeps to the hand and the jar stays put.
for (const to of [new Vector3(0.4, 0, -0.98), new Vector3(-0.05, 0, -0.85)]) await reachTo(to);
assert.ok(flat(cup.entity.node.getAbsolutePosition(), palm()) < 0.08, 'the cup goes where the hand goes');
assert.ok(Vector3.Distance(at('Sugar Jar'), jar) < 0.01, 'routed around, the sugar jar stays where it was');
const { min, max } = rock.entity.node.getHierarchyBoundingVectors(true);
// The near side of the rock's top, which the hand reaches leaning across the counter.
const middle = new Vector3((min.x + max.x) / 2, 0, (min.z + max.z) / 2), toward = barista.entity.node.getAbsolutePosition().subtract(middle);
toward.y = 0;
await reachTo(middle.add(toward.normalize().scale(0.2)), 2);
game.input.hold('Grab', false);
await game.step({ seconds: 0.5 });
assert.equal(barista.holding, null, 'letting go of Grab opens the hand');
assert.ok(cup.served && rock.state.mood === 'admiring', `set down on the rock, the cup is served: ${rock.state.mood}`);
assert.match(game.get(Subtitles).line ?? '', /^[*].+[*]$/, "the rock's noise is subtitled from the Ink story");
assert.ok(game.played.includes('Served') && game.played.some((n) => n.startsWith('Voice ')), `the rock is delighted, in a voice of its own: ${game.played}`);
await game.step({ seconds: 3 });
assert.deepEqual(game.get(Shift).save(), { served: 1, walkouts: 0, angry: 0 });
const shards = () => [...game.world.instances.values()].filter((i) => i.definition.name === 'Impact' && i.entity.name.includes('Mug Shard'));
assert.ok(!cup.entity.visible && shards().length === 12, `the rock spilled the mug off its top, and it broke on the ground into its pieces: ${shards().length}`);
assert.ok(shards().every((i) => i.entity.node.getAbsolutePosition().y < 0.5), 'the pieces lie on the ground');
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
assert.ok(near(rock.material().baseColor, rock.props.stain), 'the rock wears the stain in the run');
assert.ok(!near(rock.authored.material().baseColor, rock.props.stain), 'the .blend keeps a clean rock');
// One customer at a time: the served rock rolls back out of sight, and the next comes up the path to the stand.
const atStand = () => [...game.world.instances.values()].filter((i) => i.definition.name === 'Rock' && ['arriving', 'waiting', 'admiring'].includes(i.state.mood));
for (let t = 0; t < 14; t++) {
  await game.step({ seconds: 1 });
  assert.ok(atStand().length <= 1, `one rock at the stand at a time: ${atStand().map((i) => i.entity.name)}`);
}
assert.equal(rock.state.mood, 'gone', 'the served rock rolled out of sight');
assert.ok(atStand().some((i) => i.state.mood === 'waiting' && i.entity.name !== 'Rock'), 'the next rock waits at the stand');
// WASD walks the barista as the game camera shows it: D toward the screen's right, S down it, W back up.
const screen = (at) => {
  const engine = scene.getEngine();
  return Vector3.Project(at, Matrix.Identity(), scene.getTransformMatrix(), scene.activeCamera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()));
};
const body = () => barista.entity.node.getAbsolutePosition().clone(), onScreen = () => screen(body());
const walk = async (key, seconds = 0.6) => { const from = onScreen(); game.input.key(key); await game.step({ seconds }); game.input.key(key, false); await game.step({ seconds: 0.3 }); return onScreen().subtract(from); };
const right = await walk('KeyD'), down = await walk('KeyS'), up = await walk('KeyW');
assert.ok(right.x > 20 && Math.abs(right.y) < right.x / 2, `D walks toward the screen's right: ${right}`);
assert.ok(down.y > 20 && up.y < -20, `S walks down the screen and W up it: ${down}, ${up}`);
// A straight swipe through the biscotti jar knocks it off the counter: the waiting rock is angered (an angry line, a
// red tint, its patience cut), and in the end leaves angry.
const next = atStand().find((i) => i.state.mood === 'waiting'), biscotti = at('Biscotti Jar');
await walk('KeyA', 0.5);
await reachTo(biscotti.add(new Vector3(0.3, 0, -0.25)), 1.5);
await reachTo(biscotti.add(new Vector3(0, 0, -0.22)), 1);
await reachTo(biscotti.add(new Vector3(0, 0, 0.7)), 1.5);
assert.ok(at('Biscotti Jar').y < 0.8, `the swipe knocked the jar off the counter: ${at('Biscotti Jar')}`);
assert.ok(next.state.angry && next.state.waited >= next.handlers.props.patience * 0.4, 'the waiting rock is angry, its patience cut by 40%');
assert.ok(near(next.entity.material().baseColor, next.handlers.props.rage), 'it turns red');
assert.ok(game.played.includes('Angry'), `it says so, angrily: ${game.played}`);
await game.step({ seconds: next.handlers.props.patience });
assert.deepEqual(game.get(Shift).save(), { served: 1, walkouts: 1, angry: 1 }, 'it leaves angry');
// By touch, from the middle of the counter: a short drag moves the hand by as much over the counter, the barista stays.
await reachTo(new Vector3(0.3, 0, -0.85), 3);
const start = palm().clone(), stood = body(), over = (dx) => screen(new Vector3(start.x + dx, 1.12, start.z));
for (let i = 1; i <= 5; i++) barista.drag(over(-0.04 * (i - 1)), over(-0.04 * i));
await game.step({ seconds: 1 });
assert.ok(Math.abs(palm().x - (start.x - 0.2)) < 0.06, `the hand moved with the finger: ${start.x.toFixed(2)} to ${palm().x.toFixed(2)}`);
assert.ok(Vector3.Distance(body(), stood) < 0.15, 'within reach the barista stays');
// Dragged far past reach and let go: he walks after it, and stops at the Play Area's edge.
barista.drag(over(-0.2), over(-6));
await game.step({ seconds: 6 });
assert.ok(stood.x - body().x > 0.5, `past its reach the barista walks after the hand: ${stood.x.toFixed(2)} to ${body().x.toFixed(2)}`);
const area = scene.getTransformNodeByName('Play Area'), local = Vector3.TransformCoordinates(palm(), area.computeWorldMatrix(true).clone().invert());
assert.ok(Math.abs(local.x) <= 1.05 && Math.abs(local.z) <= 1.05, 'the hand stays in the Play Area');
// Everything the hand can hit sounds as it is hit: every body but the palm has an Impact, with a material.
const sounding = new Set([...game.world.instances.values()].filter((i) => i.definition.name === 'Impact').map((i) => i.entity.node));
const silent = scene.getPhysicsEngine().getBodies().map((b) => b.transformNode).filter((n) => n.name !== 'Palm' && !sounding.has(n)).map((n) => n.name);
assert.deepEqual(silent, [], 'no hittable body without a sound');
assert.deepEqual(game.errors, []);
// Stop: the run goes, then its scene, Havok asked nothing after it is gone.
game.dispose();
scene.dispose();
console.log('Rock Hard Café: a slap brews a mug, the hand routes it round a jar onto the rock, which spills it (it breaks) and leaves stained; a knocked-off jar angers the next; the .blend stays clean; a drag moves the hand like a trackpad');
process.exit(0);
