// Converts effects' GLSL stages to WGSL off the main thread (glsl-to-wgsl.js). { init: { glslang, twgsl } } (the
// compilers' script and wasm URLs), then { id, source, stage } answered with { id, wgsl } or { id, error }.
import { glslToWGSL } from './glsl-to-wgsl.js';

let compilers, log = null;
// glslang writes its errors to the console.warn it bound as it loaded: routed into the log of the stage converting.
const warn = console.warn;
console.warn = (...line) => (log ? log.push(line.join(' ')) : warn(...line));

// Babylon's compiler builds are scripts that define a global loader; run as such, outside this module's strict scope.
async function load({ js, wasm }, name) {
  (0, eval)(await (await fetch(js)).text());
  return self[name](wasm);
}

// An error line of glslang's log with the line of the source it names ("ERROR: 0:235: ...").
const withSource = (line, source) => {
  const at = /^ERROR: \d+:(\d+):/.exec(line)?.[1];
  return at ? `${line}  [${source.split(String.fromCharCode(10))[at - 1]?.trim()}]` : line;
};

async function convert(source, stage) {
  // glslang's log is the error.
  const ready = await compilers;
  log = [];
  try { return glslToWGSL(ready, source, stage); }
  catch (error) { throw Error([...log.map((line) => withSource(line, source)), error?.message ?? error].join(String.fromCharCode(10))); }
  finally { log = null; }
}

self.onmessage = async ({ data }) => {
  if (data.init) {
    compilers = Promise.all([load(data.init.glslang, 'glslang'), load(data.init.twgsl, 'twgsl')]).then(([glslang, twgsl]) => ({ glslang, twgsl }));
    return;
  }
  try { self.postMessage({ id: data.id, wgsl: await convert(data.source, data.stage) }); }
  catch (error) { self.postMessage({ id: data.id, error: String(error?.message ?? error) }); }
};
