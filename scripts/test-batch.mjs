// Runs unit tests one after another in this process, so what they import, Babylon and Blender's module, starts once for
// all of them: `node scripts/test-batch.mjs [--module] tests/<file>...`, started by scripts/run-tests.mjs on the tests
// whose first line is `// Shares a process`. As in a process of its own, a test ends once nothing it started is left to
// run (timers, file reads) and its exit handlers have run. Sends each that passed with its seconds and output; the first
// that fails ends the process.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let output = '';
const write = process.stdout.write.bind(process.stdout);
for (const stream of [process.stdout, process.stderr]) stream.write = (text) => { output += text; return true; };
process.on('exit', () => write(output));

// A test ending its process ends itself alone.
const ENDED = Symbol('ended'), exit = process.exit;
process.exit = (code = process.exitCode) => { throw code ? new Error(`the test ended its process with ${code}`) : ENDED; };

const [first, ...rest] = process.argv.slice(2), withModule = first === '--module', tests = withModule ? rest : [first, ...rest];
let begin = () => {};
if (withModule) {
  const { newBlenderMain } = await import('../src/bmesh/bmesh-wasm.js'), { setContextPointer } = await import('../src/python/bpy_rna.js');
  begin = () => setContextPointer(newBlenderMain().C);
}
// What keeps the process alive: timers, file reads.
const pending = () => process.getActiveResourcesInfo().length;
for (const test of tests) {
  begin();
  process.argv.splice(1, Infinity, resolve(test));
  output = '';
  const start = performance.now(), held = pending(), handlers = process.listeners('exit');
  const ended = await import(pathToFileURL(test)).then(() => false, (error) => { if (error !== ENDED) throw error; return true; });
  if (process.listenerCount('uncaughtException') + process.listenerCount('unhandledRejection')) {
    console.log(`${test} handles uncaught errors, as node:test's test() does, so those of the tests after it would not show: it needs a process of its own`);
    exit(1);
  }
  await new Promise(setImmediate);
  while (!ended && pending() > held) await new Promise((done) => setTimeout(done, 5));
  for (const handler of process.listeners('exit').filter((h) => !handlers.includes(h))) {
    process.off('exit', handler);
    handler.call(process, process.exitCode ?? 0);
  }
  if (process.exitCode) throw new Error(`${test} set the exit code ${process.exitCode}`);
  await new Promise((sent) => process.send({ test, seconds: (performance.now() - start) / 1000, output }, sent));
}
output = '';
exit();
