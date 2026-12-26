// Compiles the shaders of a folder (*.osl to *.oso, beside their headers) with Open Shading Language's compiler, built for
// wasm32 as the page's is. The folder is /shader to it, so the results are the same wherever it is.
// Usage: node oslc.mjs OSLC_WASM FOLDER
import { readdirSync, readFileSync } from 'node:fs';
import { WASI } from 'node:wasi';

const [, , oslc, folder] = process.argv, module = new WebAssembly.Module(readFileSync(oslc));
for (const shader of readdirSync(folder).filter((name) => name.endsWith('.osl')).sort()) {
  const wasi = new WASI({ version: 'preview1', args: ['oslc', '-q', '-O2', '-I/shader', '-o', `/shader/${shader.replace(/osl$/, 'oso')}`, `/shader/${shader}`], preopens: { '/shader': folder }, returnOnExit: true });
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 65536, shared: true });
  const env = {
    memory,
    guard_call: (run, argument) => instance.exports.__indirect_function_table.get(run)(argument),
    guard_stop: (message) => { const bytes = new Uint8Array(memory.buffer, message).slice(0, 1024); throw Error(`${shader}: ${new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))}`); },
  };
  const instance = new WebAssembly.Instance(module, {
    wasi_snapshot_preview1: wasi.wasiImport, wasi: { 'thread-spawn': () => -6 },
    env: new Proxy({}, { get: (_, name) => env[name] ?? (() => { throw Error(`oslc has no ${name}`); }) }),
  });
  if (wasi.start(instance)) throw Error(`${shader} does not compile`);
}
