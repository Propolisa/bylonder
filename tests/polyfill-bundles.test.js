// The page's bundles of the app's modules (scripts/modifiers-polyfill.mjs BUNDLES), committed beside their sources: each
// is what the script makes of them now, so none drifts from the modules it ships.
import assert from 'node:assert/strict';
import { BUNDLES, current } from '../scripts/modifiers-polyfill.mjs';

for (const name of Object.keys(BUNDLES)) assert.ok(await current(name), `${name} is out of date: run node scripts/modifiers-polyfill.mjs`);
console.log(`Polyfill bundles: ${Object.keys(BUNDLES).length} current`);
