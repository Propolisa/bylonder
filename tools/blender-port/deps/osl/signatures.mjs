// Checks that each runtime function Open Shading Language declares to its code generator (builtindecl.h: a name and a
// letter per type) has the WebAssembly signature the generator calls it with: a module importing them all is instantiated
// with osl.wasm's, which fails at the first that differs or is missing.
// Usage: node signatures.mjs OSL_WASM < DECLARATIONS   ("name letters" a line, the result's first)
import { readFileSync } from 'node:fs';

const TYPES = { i: 0x7f, f: 0x7d, L: 0x7e }, POINTER = 0x7f, VOID = 'x';
const declared = readFileSync(0, 'utf8').trim().split('\n').map((line) => line.split(' '));
const uleb = (n) => { const out = []; do { out.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return out; };
const vector = (items) => [...uleb(items.length), ...items.flat()];
const name = (text) => [...uleb(text.length), ...Buffer.from(text)];
const section = (id, items) => { const body = vector(items); return [id, ...uleb(body.length), ...body]; };
const type = ([result, ...parameters]) => [0x60, ...vector(parameters.map((letter) => [TYPES[letter] ?? POINTER])), ...vector(result === VOID ? [] : [[TYPES[result] ?? POINTER]])];
const importing = (list) => new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, ...section(1, list.map(([, letters]) => type(letters))),
  ...section(2, list.map(([fn], i) => [...name('env'), ...name(fn), 0, ...uleb(i)]))]));

// osl.wasm alone, nothing of it run: its data at 0 of a memory of its own.
const osl = new WebAssembly.Module(readFileSync(process.argv[2])), imports = {};
const given = {
  memory: new WebAssembly.Memory({ initial: 1024, maximum: 65536, shared: true }), __indirect_function_table: new WebAssembly.Table({ initial: 65536, element: 'anyfunc' }),
  __memory_base: new WebAssembly.Global({ value: 'i32' }, 0), __table_base: new WebAssembly.Global({ value: 'i32' }, 0),
};
for (const { module, name, kind } of WebAssembly.Module.imports(osl)) {
  (imports[module] ??= {})[name] = given[name] ?? (kind === 'function' ? () => 0 : new WebAssembly.Global({ value: 'i32', mutable: true }, 0));
}
const { exports } = new WebAssembly.Instance(osl, imports), wrong = [];
for (const one of declared) {
  try { new WebAssembly.Instance(importing([one]), { env: exports }); } catch (error) { wrong.push(`${one.join(' ')}: ${error.message}`); }
}
if (wrong.length || !declared.length) throw Error(`${wrong.length} of ${declared.length} runtime functions of Open Shading Language are not as declared:\n${wrong.join('\n')}`);
console.error(`${declared.length} runtime functions of Open Shading Language are as its generator calls them`);
