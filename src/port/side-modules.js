// Side modules: WebAssembly dynamic linking (dylink.0), as Cycles, Open Image Denoise and Open Shading Language are built
// (tools/blender-port/blender_build.py link_side): a position-independent module loaded into the Blender module's memory
// and function table, importing what it does not define from the module's exports, and giving what the module lacks to it
// and to the other side modules, whichever loads first (Cycles names Open Shading Language's functions, which come when a
// scene uses them). The page loads one (loadSideModule) and every thread's instance loads it too (syncSideModules), at the
// same memory and table places, as a pointer means the same in all of them.
// wasm/threads.cc keeps the list in the module's memory, where the threads read it: [instances that loaded one, then per
// module its bytes, their size, memory base, table base, thread-local blocks, one block's size, blocks taken].
import { importedMemory, messageAt, missing, provided } from './wasm.js';

const FIELDS = 7;

function memoryInfo(module) {
  const [section] = WebAssembly.Module.customSections(module, 'dylink.0');
  if (!section) throw Error('not a side module: no dylink.0 section');
  const bytes = new Uint8Array(section);
  let at = 0;
  const uleb = () => { let value = 0, shift = 0, byte; do { byte = bytes[at++]; value += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80); return value; };
  while (at < bytes.length) {
    const type = bytes[at++], end = uleb() + at;
    if (type === 1) return { memorySize: uleb(), memoryAlign: 2 ** uleb(), tableSize: uleb() };
    at = end;
  }
  throw Error('side module without its memory info');
}

const aligned = (pointer, alignment) => (pointer + alignment - 1) & -alignment;

// Memory for a side module's data or thread-locals, zeroed as a module's own starts: its .bss is not in its segments.
function zeroed(main, size, alignment) {
  const pointer = aligned(main.malloc(size + alignment) >>> 0, alignment) >>> 0;
  new Uint8Array(main.memory.buffer, pointer >>> 0, size).fill(0);
  return pointer;
}

// A function another side module gives: one that loads after the module that names it, or that a busy thread has not loaded
// yet. Without one it throws when called.
const late = (main, name) => (...args) => {
  if (!provided[name]) syncSideModules(main);
  return (provided[name] ?? missing[name])(...args);
};

// Whether a trap came inside the module's allocator, whose lock it then holds: an exported function's name is its index, as
// the engines' stacks name it.
const allocating = (main, { stack = '' }) => ['malloc', 'free', 'calloc', 'realloc', 'aligned_alloc', 'posix_memalign'].some((name) => main[name] && stack.includes(`wasm-function[${main[name].name}]`));
// What a user's shader can stop runs under a try (tools/blender-port/deps/osl/guard.h): guard_stop ends the guard_call
// around it, as a trap and an overflow of the stack do, which gives the message. Not a thread's stop the page waited for
// (wasm.js), nor a trap that would leave the others waiting for memory for good: that ends the thread.
const guards = (main) => ({
  guard_stop(message) { throw Error(messageAt(main.memory, message)); },
  guard_call(run, argument, message, size) {
    const stack = main.__stack_pointer.value;
    try {
      main.__indirect_function_table.get(run)(argument);
    } catch (error) {
      if (error.thread || allocating(main, error)) throw error;
      main.__stack_pointer.value = stack;
      const text = new TextEncoder().encode(error instanceof RangeError ? 'it is nested too deeply' : error.message).subarray(0, size - 1);
      new Uint8Array(main.memory.buffer, message >>> 0, text.length + 1).set([...text, 0]);
    }
  },
});

// The modules written at run time (a shader's, tools/blender-port/deps/osl/jit.cc) in this thread's instance: of `count`
// records at `modules`, [bytes, their size, table base, functions, serial], those with another serial than this thread has
// are instantiated, calling the functions of `runtime` (the side module's exports), their own, exported by number, put in
// the table, and those with none dropped.
const written = new WeakMap(), WRITTEN_FIELDS = 5;
const bytesAt = (main, pointer, size) => new Uint8Array(main.memory.buffer, pointer >>> 0, size).slice();
function syncWritten(main, runtime, modules, count) {
  const { __indirect_function_table: table, __stack_pointer, memory } = main;
  if (!written.has(main)) written.set(main, { have: new Map(), env: { ...runtime, memory, __stack_pointer, __indirect_function_table: table } });
  const { have, env } = written.get(main), records = new Int32Array(memory.buffer, modules >>> 0, count * WRITTEN_FIELDS).slice();
  const changed = [];
  for (let i = 0; i < count; i++) {
    const [bytes, size, base, functions, serial] = records.subarray(i * WRITTEN_FIELDS), old = have.get(i);
    if (serial === (old?.serial ?? 0)) continue;
    // Dropped before any is instantiated, which may be in the place of an old one.
    if (old) for (let at = 0; at < old.functions; at++) table.set(old.base + at, null);
    have.delete(i);
    if (serial) changed.push([i, bytes, size, { base, functions, serial }]);
  }
  for (const [i, bytes, size, place] of changed) {
    const end = place.base + place.functions;
    if (table.length < end) table.grow(end - table.length);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytesAt(main, bytes, size)), { env });
    for (let at = 0; at < place.functions; at++) table.set(place.base + at, exports[at]);
    have.set(i, place);
  }
}

// The side modules in an instance of the Blender module, by its exports: [{ exports, memoryBase, resolve }].
const linked = new WeakMap();

// A side module's imports in one instance of the Blender module (`main`, its exports), and finish(instance), which starts
// the instance made from them. The first instance (the page's) applies its data relocations and runs its constructors;
// each other one gives it thread-locals of its own (`tls`, from the page: a thread may look for side modules while it
// waits for the allocator's lock).
function linking(module, main, { memoryBase, tableBase }, first, tls) {
  const info = memoryInfo(module), table = main.__indirect_function_table;
  const gotFunctions = WebAssembly.Module.imports(module).filter((i) => i.module === 'GOT.func').map((i) => i.name);
  const end = tableBase + info.tableSize + gotFunctions.length;
  if (table.length < end) table.grow(end - table.length);
  // Each address and function index it asks for (its GOT), from the module's exports, its own once instantiated, or another
  // side module's.
  const got = { mem: {}, func: {} };
  const entry = (kind, name) => (got[kind][name] ??= new WebAssembly.Global({ value: 'i32', mutable: true }, 0));
  const slot = (name) => tableBase + info.tableSize + gotFunctions.indexOf(name);
  const resolve = (exports, base) => {
    for (const [name, global] of Object.entries(got.mem)) if (!global.value && exports[name] instanceof WebAssembly.Global) global.value = exports[name].value + base;
    for (const [name, global] of Object.entries(got.func)) {
      if (global.value || typeof exports[name] !== 'function') continue;
      table.set(slot(name), exports[name]);
      global.value = slot(name);
    }
  };
  const fixed = {
    memory: main.memory, __indirect_function_table: table, __stack_pointer: main.__stack_pointer,
    __memory_base: new WebAssembly.Global({ value: 'i32' }, memoryBase), __table_base: new WebAssembly.Global({ value: 'i32' }, tableBase),
    ...guards(main), jit_sync: (modules, count) => syncWritten(main, own.exports, modules, count),
    jit_valid: (bytes, size) => WebAssembly.validate(bytesAt(main, bytes, size)),
  };
  const own = { memoryBase, resolve };
  // A function of a side module that is there is called without JavaScript between.
  const given = (name) => [main, ...(linked.get(main) ?? []).map(({ exports }) => exports)].find((exports) => typeof exports[name] === 'function')?.[name];
  const imports = {
    env: new Proxy({}, { get: (_, name) => fixed[name] ?? given(name) ?? late(main, name) }),
    'GOT.mem': new Proxy({}, { get: (_, name) => entry('mem', name) }),
    'GOT.func': new Proxy({}, { get: (_, name) => entry('func', name) }),
  };
  const finish = (instance) => {
    own.exports = instance.exports;
    const others = linked.get(main) ?? [];
    linked.set(main, [...others, own]);
    resolve(main, 0);
    for (const { exports, memoryBase: base } of [own, ...others]) resolve(exports, base);
    for (const other of others) other.resolve(instance.exports, memoryBase);
    for (const [name, value] of Object.entries(instance.exports)) if (typeof value === 'function' && !main[name]) provided[name] = value;
    if (first) {
      instance.exports.__wasm_apply_data_relocs?.();
      instance.exports.__wasm_call_ctors?.();
    } else if (instance.exports.__tls_size?.value) {
      instance.exports.__wasm_init_tls(tls);
    }
    return instance;
  };
  return { imports, finish };
}

const list = (main) => new Int32Array(main.memory.buffer, main.side_modules_list() >>> 0, 1 + FIELDS * 8);

// The place of a side module in the module's memory and table, and what makes the page's instance of it there (linking).
function placed(main, module) {
  const info = memoryInfo(module), memoryBase = zeroed(main, info.memorySize, info.memoryAlign);
  const functions = info.tableSize + WebAssembly.Module.imports(module).filter((i) => i.module === 'GOT.func').length;
  const place = { memoryBase, tableBase: main.side_table_reserve(functions, main.__indirect_function_table.length) };
  return { place, ...linking(module, main, place, true) };
}

// Gives the threads (`workers`) a side module the page's instance has, through the module's memory; its bytes stay there
// until every worker has them. Whether they all do.
function shared(main, bytes, workers, { memoryBase, tableBase }, { __tls_size: size, __tls_align: align }) {
  if (!workers) return () => true;
  const copy = main.malloc(bytes.byteLength) >>> 0;
  new Uint8Array(main.memory.buffer, copy >>> 0, bytes.byteLength).set(new Uint8Array(bytes));
  const generation = new Int32Array(main.memory.buffer, main.side_modules_generation() >>> 0, 1);
  const at = 1 + FIELDS * Atomics.load(generation, 0), stride = aligned(size?.value ?? 0, align?.value ?? 1);
  const blocks = stride ? zeroed(main, stride * workers, align.value) : 0;
  list(main).set([copy, bytes.byteLength, memoryBase, tableBase, blocks, stride, 0], at);
  const loaded = Atomics.add(generation, 0, 1) + 1, all = () => Atomics.load(list(main), 0) >= workers * loaded;
  const free = () => (all() ? main.free(copy) : setTimeout(free, 500));
  free();
  return all;
}

export function compileSideModule(bytes) {
  // It imports the module's memory as that is: not shared where the page is not isolated.
  importedMemory(bytes);
  return WebAssembly.compile(bytes);
}

// The side module at `bytes` loaded into the page's instance (main: its exports) and every thread's (`workers`, the pool's
// instances besides the page's) at its next wait or start. Resolved once they all have it, or after `wait` ms: a worker
// busy with a long thread loads it later. Its instance's exports.
export async function loadSideModule(main, bytes, workers = 0, wait = 2000) {
  // Instantiated asynchronously: a page's thread may not instantiate a module over 8 MB synchronously (Chrome).
  const module = await compileSideModule(bytes), { place, imports, finish } = placed(main, module);
  const { exports } = finish(await WebAssembly.instantiate(module, imports)), all = shared(main, bytes, workers, place, exports);
  for (const until = performance.now() + wait; !all() && performance.now() < until;) await new Promise((done) => setTimeout(done, 20));
  return exports;
}
// One under 8 MB loaded before it returns, for a call that cannot wait; a thread has it by its first call of it (late).
// `module`: it compiled before (compileSideModule), which takes the most of it.
export function loadSideModuleNow(main, bytes, workers = 0, module = null) {
  if (!module) importedMemory(bytes);
  module ??= new WebAssembly.Module(bytes);
  const { place, imports, finish } = placed(main, module);
  const { exports } = finish(new WebAssembly.Instance(module, imports));
  shared(main, bytes, workers, place, exports);
  return exports;
}

// A thread's instance (main: its exports) loads the side modules the page loaded since it last looked; `loaded` counts
// what it has, per instance.
const loadedBy = new WeakMap();
export function syncSideModules(main) {
  if (!main.side_modules_generation) return;
  const generation = Atomics.load(new Int32Array(main.memory.buffer, main.side_modules_generation() >>> 0, 1), 0);
  for (let index = loadedBy.get(main) ?? 0; index < generation; index++) {
    const at = 1 + FIELDS * index;
    const [bytes, size, memoryBase, tableBase, blocks, stride] = list(main).slice(at, at + FIELDS);
    const tls = (blocks >>> 0) + stride * Atomics.add(list(main), at + 6, 1);
    const module = new WebAssembly.Module(new Uint8Array(main.memory.buffer, bytes >>> 0, size).slice());
    // Synchronously: a thread loads side modules inside a wait.
    const { imports, finish } = linking(module, main, { memoryBase: memoryBase >>> 0, tableBase }, false, tls);
    finish(new WebAssembly.Instance(module, imports));
    loadedBy.set(main, index + 1);
    Atomics.add(list(main), 0, 1);
  }
}
