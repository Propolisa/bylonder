// Batch 1 of the examples whose exported packages must load alone (export-side-effects.js).
import assert from 'node:assert/strict';
import { failingExamples } from './export-side-effects.js';

const { examples, failures } = await failingExamples(0);
assert.deepEqual(failures, [], 'every example package loads alone');
console.log(`Export side effects 1: ${examples.length} examples' packages load alone`);
process.exit(0);
