// Previews' cache and invalidation (editors/render/preview-cache.js): an ID draws once per change of what it shows,
// an unchanged one never again, a slot not shown waits, and a panel's preview draws before an icon's.
import assert from 'node:assert/strict';
import { Observable } from '@babylonjs/core';
import { createPreviewCache, DEBOUNCE_MS } from '../src/editors/render/preview-cache.js';

const engine = { onEndFrameObservable: new Observable() };
const frames = (n = 1) => { for (let i = 0; i < n; i++) engine.onEndFrameObservable.notifyObservers(engine); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => { await wait(DEBOUNCE_MS + 20); frames(4); await wait(0); frames(4); };

// IDs by address: what each shows (its content), and the draws made, in order.
const content = new Map([[1, 'red'], [2, 'blue']]), drawn = [];
const cache = createPreviewCache({
  engine, revoke: () => {},
  kindOf: ([, address]) => (content.has(address) ? 'MATERIAL' : null),
  contentKey: ({ pointer: [, address] }) => content.get(address),
  // A job draws in one step, its image named by what it drew.
  startJob: (slot, done) => ({ step: () => { drawn.push(`${slot.record.pointer[1]}:${slot.icon ? 'icon' : 'panel'}`); done(`${content.get(slot.record.pointer[1])}-${slot.width}`); } }),
});
const red = { pointer: [0, 1, 1], width: 64, height: 64 }, blue = { pointer: [0, 2, 2], width: 64, height: 64 };
let notified = 0;
cache.subscribe(() => notified++);

assert.equal(cache.request(red), null, 'nothing to show before the first draw');
await settle();
assert.equal(cache.request(red), 'red-64', 'drawn once its key is known');
assert.deepEqual(drawn, ['1:panel']);
assert.equal(notified, 1, 'subscribers told of the new image');

await settle();
cache.changed([2]);
await settle();
cache.request(red);
await settle();
assert.deepEqual(drawn, ['1:panel'], 'an unchanged ID, asked for again, never draws again');

content.set(1, 'green');
cache.changed([1]);
cache.changed([1]);
cache.request(red);
await settle();
cache.request(red);
await settle();
assert.equal(cache.request(red), 'green-64', 'an edit shows');
assert.deepEqual(drawn, ['1:panel', '1:panel'], 'updates within the debounce draw once');

content.set(1, 'red');
cache.changed([1]);
cache.request(red);
await settle();
assert.equal(cache.request(red), 'red-64', 'going back to what was drawn before takes the cached image');
assert.equal(drawn.length, 2, 'without drawing');

// A panel and an icon asked for in the same frame: the panel's first.
cache.request({ ...blue, icon: true, width: 16, height: 16 });
cache.request(blue);
await wait(DEBOUNCE_MS + 20);
frames(4);
assert.deepEqual(drawn.slice(2), ['2:panel', '2:icon'], 'a panel draws before an icon');

// A slot asked for long ago is not shown: it waits until it is asked for again.
content.set(2, 'navy');
cache.changed([2]);
await wait(1100);
frames(4);
assert.equal(drawn.length, 4, 'a slot not shown waits');
cache.request(blue);
frames(2);
assert.equal(drawn.at(-1), '2:panel', 'and draws once shown again');

assert.equal(cache.request({ pointer: [0, 9, 9], width: 8, height: 8 }), null, 'an ID without previews has none');
cache.dispose();
console.log('preview cache: draws once per change, never again unchanged, shown slots first');
