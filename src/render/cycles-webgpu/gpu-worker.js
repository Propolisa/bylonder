// Cycles' WebGPU device (tools/blender-port/wasm/cycles-webgpu.cc) runs its kernels here: a worker with a WebGPU
// device of its own, so a page busy waiting for Cycles' threads never holds up the GPU. It reads the commands of Cycles'
// devices (a render's, a 3D View's) from their channel in the module's shared memory and runs each device's in order,
// apart from the others', and counts on the channel's words how many are done. Each has its memory and constants here
// (Memory), and all share the kernels, put together (link.js) for the shader nodes a scene has from the library
// tools/blender-port/cycles-webgpu made for this version of Cycles.
import { FROM, link, openLibrary } from './link.js';

// The channel's words (cycles-webgpu.cc Channel), those from DONE on one for each device, its error and its ring.
const MAX_DEVICES = 8, WRITTEN = 0, TAKEN = 1, HEAP_MIB = 2, PATHS = 3, READY = 4, DONE = 7, FAILED = DONE + MAX_DEVICES, CANCELLED = FAILED + MAX_DEVICES;
const ERROR = 124, RING = 1148, WRAP = 0xffffffff;
// Device memory is four buffers (cycles-webgpu.cc Space), which a device pointer's upper bits name: what kernels write,
// the scene they read, what they change atomically, and the images' pixels. A kernel takes a pointer as a word offset in
// its buffer.
const SPACES = ['heap', 'scene', 'atomics', 'images'], SPACE = 2 ** 30;
// Each launch's arguments have a slot of the arguments buffer, bound with a dynamic offset.
const ARGS_SIZE = 1 << 20, SLOT = 256;
// What is written to device memory goes by pieces of this size, a few at a time in the browser's hands.
const PIECE = 1 << 24, PIECES = 4;
// A launch runs in parts of about PART_MS of the GPU's time, each submitted apart: the page's own drawing gets its turn
// between them, and none holds the GPU for as long as its driver allows. Parts of a kernel not timed yet are PART items.
const PART_MS = 8, PART = 1 << 14, TIMED = 1 << 12;

let memory, channel, device, heapMiB, software, launches, layout, encoder = null;

const words = () => new Int32Array(memory.buffer, channel >>> 0, CANCELLED + MAX_DEVICES);
const bytes = (at, size) => new Uint8Array(memory.buffer, at >>> 0, size);
const align = (value, to) => Math.ceil(value / to) * to;

// Why there is no WebGPU device: the commands of a render that still asks for it fail with it.
let unavailable = 'the browser has no WebGPU device yet';
addEventListener('message', async ({ data }) => {
  ({ memory, channel } = data);
  library = fetch(data.kernels).then((response) => (response.ok ? response.json() : Promise.reject(Error('Cycles\' WebGPU kernels are not here')))).then(openLibrary);
  library.catch(() => {});
  serve();
  await open();
});

// The browser's WebGPU device, asked for as the worker starts and again when it is lost (a driver's reset); Cycles lists
// its own while there is one.
async function open() {
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw Error('the browser offers no WebGPU adapter');
    const { limits } = adapter;
    device = await adapter.requestDevice({
      label: 'Cycles',
      requiredLimits: {
        maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
        maxBufferSize: limits.maxBufferSize,
        maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
      },
    });
    software = /swiftshader|llvmpipe|software/i.test(`${adapter.info?.architecture} ${adapter.info?.description}`) || adapter.info?.isFallbackAdapter;
    heapMiB = Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize, SPACE) / 2 ** 20);
    await library;
  } catch (error) {
    unavailable = error.message ?? String(error);
    return postMessage({ unavailable });
  }
  const failAll = (message) => { for (const number of devices.keys()) fail(number, message); };
  device.addEventListener('uncapturederror', ({ error }) => failAll(error instanceof GPUOutOfMemoryError ? 'the GPU has not enough memory for the scene' : error.message));
  device.lost.then(({ message }) => {
    unavailable = `the browser's GPU was lost: ${message}`;
    Atomics.store(words(), READY, 0);
    failAll(unavailable);
    pipelines.clear();
    encoder = null;
    open();
  });
  launches = argumentSlots();
  bindings();
  unavailable = null;
  Atomics.store(words(), READY, 1);
  postMessage({ ready: true });
}

// Each command goes to its device's queue as it is read: what one device waits for, a kernel's compile, holds up no other.
async function serve() {
  const queues = Array(MAX_DEVICES).fill(Promise.resolve());
  for (let read = 0, at = 0; ;) {
    const state = words();
    if (Atomics.load(state, WRITTEN) === read) {
      const wait = Atomics.waitAsync(state, WRITTEN, read);
      if (wait.async) await wait.value;
      continue;
    }
    let size = new Uint32Array(memory.buffer, (channel + RING + at) >>> 0, 1)[0];
    if (size === WRAP) {
      at = 0;
      size = new Uint32Array(memory.buffer, (channel + RING) >>> 0, 1)[0];
    }
    const command = JSON.parse(new TextDecoder().decode(bytes(channel + RING + at + 4, size).slice()));
    at += align(4 + size, 4);
    Atomics.store(state, TAKEN, ++read);
    Atomics.notify(state, TAKEN);
    queues[command.on] = queues[command.on].then(() => run(command));
    await null;
  }
}

async function run(command) {
  const { on, op } = command;
  try {
    if (op === 'init') for (const flag of [FAILED, CANCELLED]) Atomics.store(words(), flag + on, 0);
    if (unavailable && op !== 'free') throw Error(unavailable);
    // Nothing more runs on a device that failed: Cycles stops its render once it sees so.
    if (op === 'free' || !Atomics.load(words(), FAILED + on)) await COMMANDS[op](command, devices.get(on));
  } catch (error) {
    fail(on, error.message ?? String(error));
  }
  Atomics.add(words(), DONE + on, 1);
  Atomics.notify(words(), DONE + on);
}

// Cycles reports it (cycles-webgpu.cc check).
function fail(on, message) {
  bytes(channel + ERROR, 1024).fill(0).set(new TextEncoder().encode(message).subarray(0, 1023));
  Atomics.store(words(), FAILED + on, 1);
}

// The submissions to the GPU, and how many of them it is known to have done, as a read's end shows; the launch it was
// given alone, and when; the items a millisecond each kernel was last timed at so.
let submitted = 0, ended = 0, alone = null;
const pace = new Map();
function settle(until) {
  ended = Math.max(ended, until);
  if (ended < submitted) return;
  if (alone) pace.set(alone.kernel, alone.size / (performance.now() - alone.at));
  alone = null;
}
// The commands queued so far, after the arguments they read; the number of submissions with them.
function flush() {
  if (!encoder) return submitted;
  launches.write();
  device.queue.submit([encoder.finish()]);
  encoder = null;
  return ++submitted;
}

const encode = () => (encoder ??= device.createCommandEncoder());

// Launch arguments, each launch's at a slot of its own, written before the commands that read them.
function argumentSlots() {
  const data = new Uint8Array(ARGS_SIZE), buffer = device.createBuffer({ label: 'arguments', size: ARGS_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  let used = 0;
  return {
    buffer,
    // The offset of a slot given `block`; what waits is submitted first when all are taken.
    add(block) {
      if (used + SLOT > ARGS_SIZE) flush();
      data.set(block, used);
      used += SLOT;
      return used - SLOT;
    },
    write() {
      if (used) device.queue.writeBuffer(buffer, 0, data, 0, used);
      used = 0;
    },
  };
}

const devices = new Map();
/** The memory and constants of one of Cycles' devices, and what its scene's kernels are put together for. */
class Memory {
  buffers = {};
  nodes = new Set();
  closures = 64;
  kernels = [];
  // Whether the scene uses what its kernels were not compiled for ahead.
  ahead = false;
  #bindGroup = null;

  constructor({ constants }) {
    this.params = device.createBuffer({ label: 'constants', size: constants.size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.params, constants.at, new Int32Array(constants.words));
    SPACES.forEach((_, space) => this.reserve(space, 1));
  }

  // The buffer a device pointer is in, and its byte offset there.
  located(pointer) { return [this.buffers[SPACES[Math.floor(pointer / SPACE)]], pointer % SPACE]; }

  // A buffer grown to hold `size` bytes, with what it had, by half at least: both are there while it is copied.
  reserve(space, size) {
    const label = SPACES[space], old = this.buffers[label];
    if (old?.size >= size) return;
    const grown = Math.min(heapMiB * 2 ** 20, align(Math.max(size, (old?.size ?? 2 ** 22) * 1.5), 2 ** 20));
    this.buffers[label] = device.createBuffer({ label, size: grown, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.#bindGroup = null;
    if (!old) return;
    encode().copyBufferToBuffer(old, 0, this.buffers[label], 0, old.size);
    flush();
    old.destroy();
  }

  get bindGroup() {
    return (this.#bindGroup ??= device.createBindGroup({ layout, entries: [
      { binding: 0, resource: { buffer: this.params } }, { binding: 1, resource: { buffer: launches.buffer, size: SLOT } },
      ...['heap', 'atomics', 'images', 'scene'].map((space, i) => ({ binding: 2 + i, resource: { buffer: this.buffers[space] } })),
    ] }));
  }

  destroy() {
    for (const buffer of [this.params, ...Object.values(this.buffers)]) buffer.destroy();
  }
}

// One layout for all kernels (link.js BINDINGS), so one bind group serves every launch.
function bindings() {
  const at = (binding, entry) => ({ binding, visibility: GPUShaderStage.COMPUTE, ...entry });
  layout = device.createBindGroupLayout({ entries: [
    at(0, { buffer: { type: 'uniform' } }), at(1, { buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SLOT } }),
    ...['storage', 'storage', 'read-only-storage', 'read-only-storage'].map((type, i) => at(2 + i, { buffer: { type } })),
  ] });
}

// What a render's samples run, compiled together once the scene is known, before their first launch: the kernels every
// render starts with, the shading, and those Cycles asks for only where the scene's features need them.
const FIRST = [...['reset', 'init_from_camera', 'intersect_closest', 'queued_paths_array', 'queued_shadow_paths_array', 'sorted_paths_array', 'intersect_shadow',
  'compact_paths_array', 'compact_states', 'compact_shadow_paths_array', 'compact_shadow_states', 'terminated_paths_array', 'terminated_shadow_paths_array',
  'shade_background', 'shade_surface', 'shade_shadow', 'shade_light_nee', 'shade_light_forward', 'shade_surface_raytrace', 'intersect_subsurface',
  'intersect_volume_stack', 'shade_volume', 'intersect_mnee', 'intersect_dedicated_light', 'shade_dedicated_light',
].map((name) => `integrator_${name}`), 'prefix_sum', 'film_convert_combined_half_rgba'];

// What the scene's shaders use, as KernelData says (sources.mjs USES), and how many closures: its word max_closures.
const MAX_CLOSURES = 1;
let library, compiling = 0;
const pipelines = new Map();
// `kernel` compiled for the scene's nodes, and whether its launches run whole (its work items look at each other): one
// compiled for more of them serves too, so an edit that adds no node type compiles nothing.
async function pipelineFor(kernel, { nodes, closures }) {
  const kernels = await library, { parts, tested } = kernels;
  if (!parts.has(`kernel_${kernel}`)) throw Error(`kernel ${kernel} is not on WebGPU`);
  const needed = new Set([...nodes].filter((node) => tested.get(kernel).has(node)));
  const made = pipelines.get(kernel) ?? pipelines.set(kernel, []).get(kernel);
  const found = made.find((one) => one.closures >= closures && [...needed].every((node) => one.nodes.has(node)));
  if (found) return found;
  const code = link(kernels, kernel, needed, closures), whole = /\b(group|local)_id\b/.test(code), module = device.createShaderModule({ label: kernel, code });
  const pipeline = device.createComputePipelineAsync({
    label: kernel, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: 'main' },
  });
  const one = { nodes: needed, closures, whole, pipeline, compiled: false };
  made.push(one);
  postMessage({ compiling: ++compiling });
  pipeline.then(() => { one.compiled = true; }, () => made.splice(made.indexOf(one), 1)).then(() => postMessage({ compiling: --compiling }));
  return one;
}

// Resolved when Cycles ends the device's session (cycles-webgpu.cc cancel).
async function cancelled(on) { await Atomics.waitAsync(words(), CANCELLED + on, 0).value; }

const hex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

const COMMANDS = {
  async init({ on, layout: paramsLayout, params: size }) {
    const made = await library, { constants } = made;
    if (constants.layout !== paramsLayout || constants.at !== size) throw Error("Cycles' WebGPU kernels are of another version than Cycles");
    devices.set(on, new Memory(made));
    Atomics.store(words(), HEAP_MIB, heapMiB);
    Atomics.store(words(), PATHS, software ? 1 << 14 : 1 << 18);
  },
  free({ on }, target) {
    flush();
    devices.delete(on);
    target?.destroy();
  },

  reserve({ space, size }, target) { target.reserve(space, size); },

  // The kernels Cycles asks for: compiled once the scene's shaders are known.
  load({ kernels }, target) {
    target.kernels = kernels;
    target.ahead = false;
  },

  // A member of the launch's constants.
  async params({ at, from, size }, target) {
    flush();
    const data = bytes(from, align(size, 4)).slice();
    device.queue.writeBuffer(target.params, at, data);
    if (at !== 0) return;
    const values = new Int32Array(data.buffer);
    const nodes = new Set((await library).uses.filter(({ at: member, mask }) => values[member / 4] & mask).map(({ name }) => name));
    // By steps, so few edits need other kernels.
    const closures = [8, 16, 32, 64].find((count) => count >= values[MAX_CLOSURES]) ?? 64;
    target.ahead &&= closures <= target.closures && nodes.isSubsetOf(target.nodes);
    Object.assign(target, { nodes, closures });
  },

  async write({ to, from, size }, target) {
    flush();
    const [buffer, at] = target.located(to), length = align(size, 4);
    for (let done = 0; done < length; done += PIECE) {
      device.queue.writeBuffer(buffer, at + done, bytes(from + done, Math.min(PIECE, length - done)).slice());
      if ((done / PIECE + 1) % PIECES) continue;
      device.queue.submit([]);
      await device.queue.onSubmittedWorkDone();
    }
  },

  zero({ at, size }, target) {
    encode().clearBuffer(...target.located(at), align(size, 4));
  },

  async read({ from, to, size }, target) {
    const length = align(size, 4);
    const staging = device.createBuffer({ size: length, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    encode().copyBufferToBuffer(...target.located(from), staging, 0, length);
    const until = flush();
    await staging.mapAsync(GPUMapMode.READ);
    settle(until);
    bytes(to, size).set(new Uint8Array(staging.getMappedRange(), 0, size));
    staging.destroy();
  },

  // A kernel on `size` work items with Cycles' arguments in order (cycles-webgpu.cc enqueue), as the library lays them
  // out: pointers as word offsets, scalars as their bits, structs as their bytes.
  async dispatch({ on, kernel, size, args: values }, target) {
    if (Atomics.load(words(), CANCELLED + on)) return;
    // The scene is on the device now: what its samples run is compiled at once, the rest when it is launched.
    if (!target.ahead) for (const first of FIRST) if (target.kernels.includes(first)) pipelineFor(first, target).catch(() => {});
    target.ahead = true;
    const { pipeline: compiling, compiled, whole } = await pipelineFor(kernel, target);
    const pipeline = await (compiled ? compiling : Promise.race([compiling, cancelled(on)]));
    if (!pipeline) return;
    const { args, threads } = (await library).parts.get(`kernel_${kernel}`), block = new Uint8Array(SLOT), view = new DataView(block.buffer);
    args.forEach(({ name, at, kind }, index) => {
      const [type, value] = values[index];
      if (type === 'b') block.set(hex(value), at);
      else if (!SPACES.includes(kind)) view.setUint32(at, value, true);
      else {
        if (value && SPACES[Math.floor(value / SPACE)] !== kind) throw Error(`${kernel}: ${name} is not in the ${kind} buffer`);
        view.setUint32(at, (value % SPACE) / 4, true);
      }
    });
    alone = ended === submitted && !encoder && size >= TIMED ? { kernel, size, at: performance.now() } : null;
    const part = whole ? size : align(Math.min(Math.max((pace.get(kernel) ?? 0) * PART_MS, PART), 65535 * threads - threads), threads);
    for (let from = 0; from < size; from += part) {
      if (from) flush();
      view.setUint32(FROM, from, true);
      const at = launches.add(block), pass = encode().beginComputePass({ label: kernel });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, target.bindGroup, [at]);
      pass.dispatchWorkgroups(Math.ceil(Math.min(part, size - from) / threads));
      pass.end();
    }
  },

  async sync() {
    const until = flush();
    if (ended >= until) return;
    await device.queue.onSubmittedWorkDone();
    settle(until);
  },
};
