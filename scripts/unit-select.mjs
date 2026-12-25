// The unit tests a change needs (node scripts/gates.mjs): changed tests, those whose imports reach a changed file,
// those whose source names it (fixtures, examples) and those that read files as documents (READERS); null for all.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { reachable } from './import-graph.mjs';

// Changes every unit test may depend on without importing them: the module, the test runner, the app's packages.
const ALL_UNITS = /^(tools\/blender-port\/|src\/bmesh\/.*\.(wasm|zip)$|scripts\/(run-tests|test-batch|test-process)\.mjs$|package(-lock)?\.json$)/;
const reach = new Map(); // what each test's imports reach, read once per process
const reachOf = (test) => reach.get(test) ?? reach.set(test, [...reachable([test])].map((m) => m.replaceAll('\\', '/'))).get(test);
const blenderDerived = (file) => existsSync(file) && /blender-port:/.test(readFileSync(file, 'utf8'));
// The changes a test reads that no import of it reaches: licensing and code derived from Blender's; the feature pages and
// the files they name, one of which may be gone; the exported pages' demos.
const READERS = {
  'tests/licenses.test.js': (file) => /^(REUSE\.toml$|LICENSES\/|LICENSE)/.test(file) || blenderDerived(file),
  'tests/feature-docs.test.js': (file) => file.startsWith('docs/features/') || !existsSync(file),
  'tests/demo-files.test.js': (file) => file.startsWith('docs/demos/'),
};

export function selectUnits(files) {
  if (files.some((f) => ALL_UNITS.test(f))) return null;
  const changed = new Set(files);
  const named = files.map((f) => f.replace(/^(examples|tests\/fixtures)\/([^/]+).*/, '$1/$2'));
  return readdirSync('tests').filter((f) => f.endsWith('.test.js')).map((f) => `tests/${f}`).filter((test) =>
    changed.has(test) || named.some((n) => readFileSync(test, 'utf8').includes(n))
    || reachOf(test).some((m) => changed.has(m)) || (READERS[test] && files.some(READERS[test])));
}
