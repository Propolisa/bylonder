// Cycles' WebGPU device (tools/blender-port/wasm/cycles-webgpu.cc) runs its kernels here: a worker with a WebGPU
// device of its own, so a page busy waiting for Cycles' threads never holds up the GPU. It reads the commands of Cycles'
// devices (a render's, a 3D View's) from their channel in the module's shared memory and runs each device's in order,
// apart from the others', and counts on the channel's words how many are done. Each has its memory and constants here
// (Memory), and all share the kernels, put together (link.js) for the shader nodes a scene has from the library
// tools/blender-port/cycles-webgpu made for this version of Cycles. Open Image Denoise's WebGPU device
// (tools/blender-port/deps/oidn/webgpu) sends its kernels and convolutions (conv.js) the same way.
import { blockOf, convolution, groupsOf, rangesOf, VARIANTS, variantOf } from './conv.js';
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
// What is written to device memory goes by pieces of this size, a few at a time in the browser's hands; no more than
// INLINE bytes go with the launches, in order, and so take no submission of their own.
const PIECE = 1 << 24, PIECES = 4, INLINE = 1 << 12;
// The least a buffer that values are read back through holds.
const STAGING = 1 << 16;
// A submission takes the GPU about `part` ms, and a launch that takes longer is submitted in parts, of LEAST items at
// least: the page's own drawing gets its turn between them, and none holds the GPU for as long as its driver allows. It
// has LAUNCHES at most, so that the GPU works on them while the next are written. The GPU has `ahead` ms of work at most,
// from Cycles' devices at work alike: what a moved 3D View's next image waits for, beside another's denoise too. A render
// alone, whose picture nobody moves, may hold it longer. Of a launch that only the device knows the size of, the parts that
// are likely empty are BEYOND times as large.
// A software GPU, for which each submission is a good deal of work itself, gets larger ones.
const VIEW = { part: 8, ahead: 40 }, RENDER = { part: 16, ahead: 100 }, SOFTWARE = { part: 50, ahead: 200 }, LEAST = 1 << 8, LAUNCHES = 32, BEYOND = 4;
// Work is timed over TIMED ms at least, as the browser tells of its end late, and by a few ms more or less.
const TIMED = 16, PASSES = 8;
// How often a wait looks whether Cycles still wants what it is for, in ms.
const LOOK = 5;

let memory, channel, device, heapMiB, software, halves, launches, layout, encoder = null;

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
      requiredFeatures: ['shader-f16'].filter((feature) => adapter.features.has(feature)),
      requiredLimits: {
        maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
        maxBufferSize: limits.maxBufferSize,
        maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
      },
    });
    software = /swiftshader|llvmpipe|software/i.test(`${adapter.info?.architecture} ${adapter.info?.description}`) || adapter.info?.isFallbackAdapter;
    halves = device.features.has('shader-f16');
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
    convolutions.clear();
    waiting = none();
    sent = [];
    encoder = null;
    open();
  });
  launches = argumentSlots();
  groupsPipeline();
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

// The launches encoded and not submitted yet, and the time in ms the GPU may take for them; the submissions whose
// kernels' paces are still to be judged, some still on the GPU, and when it last was done with one.
const none = () => ({ launches: [], ms: 0 });
let waiting = none(), sent = [], idle = 0;
const onGPU = () => sent.filter(({ done }) => !done), timeOf = (submissions) => submissions.reduce((sum, { ms }) => sum + ms, 0);
// The least time from a submission to the word of its end with the GPU idle: the browser's part of it, or more.
let trip = Infinity;
// The items a millisecond each kernel runs, and the launches (LAUNCH) of none: guessed at first, a scan of the paths'
// states and one on pixels faster than a kernel on paths. A convolution's are its multiplications.
const LAUNCH = 'launch', pace = new Map();
const GUESSES = [[/^launch$/, 1 << 5], [/_array$|_reset$|^prefix_sum$/, 1 << 20], [/^conv_/, 1 << 27], [/^(oidn|filter|film)_/, 1 << 16], [/./, 1 << 11]];
const paceOf = (kernel) => pace.get(kernel) ?? GUESSES.find(([name]) => name.test(kernel))[1];
// The most a kernel's counted launches had of the items they could have, of those judged last.
let share = new Map();

// The commands queued so far, after the arguments they read.
function flush() {
  if (!encoder) return;
  launches.write();
  device.queue.submit([encoder.finish()]);
  encoder = null;
  const one = { ...waiting, at: performance.now(), done: false, most: 0, least: 0 };
  waiting = none();
  const ended = () => {
    const now = performance.now(), alone = one.at > idle;
    if (alone) trip = Math.min(trip * 1.05, now - one.at);
    // What the GPU took at most, and at least.
    one.most = now - Math.max(one.at, idle);
    one.least = alone ? one.most - trip : one.most;
    one.done = true;
    idle = now;
  };
  one.end = device.queue.onSubmittedWorkDone().then(ended, ended);
  sent.push(one);
}

// The paces told by the submissions done, each launch's items as they were read back (none known: NaN), over TIMED ms or
// what there is: a kernel is off by as much of what the work was off as it had of it.
function judge() {
  const unknown = sent.findIndex(({ done, launches }) => !done || launches.some(({ count }) => count && count.items === undefined));
  const works = [], shares = new Map();
  const add = (work, { items, most, least }) => {
    for (const [kernel, count] of items) work.items.set(kernel, (work.items.get(kernel) ?? 0) + count);
    work.most += most;
    work.least += least;
  };
  for (const { launches, most, least } of sent.splice(0, unknown < 0 ? sent.length : unknown)) {
    if (!(works.at(-1)?.most < TIMED)) works.push({ items: new Map(), most: 0, least: 0 });
    add(works.at(-1), { items: [[LAUNCH, launches.length]], most, least });
    for (const { kernel, from, items, count } of launches) {
      add(works.at(-1), { items: [[kernel, count ? Math.min(Math.max(count.items - from, 0), items) : items]], most: 0, least: 0 });
      if (count?.items >= 0) shares.set(kernel, Math.max(shares.get(kernel) ?? 0, count.items / count.size));
    }
  }
  share = new Map([...share, ...shares]);
  // What is left goes with the work before.
  if (works.length > 1 && works.at(-1).most < TIMED) add(works.at(-2), works.pop());
  // Several times over, as each piece of work tells its kernels apart from those of the others.
  for (let pass = 0; pass < PASSES; pass++) for (const { items, most, least } of works) {
    const times = [...items].map(([kernel, count]) => [kernel, count / paceOf(kernel)]);
    const expected = times.reduce((sum, [, ms]) => sum + ms, 0), faster = expected > most ? expected / most : expected < least && most >= TIMED ? expected / least : 1;
    if (expected && most && faster !== 1) for (const [kernel, ms] of times) pace.set(kernel, paceOf(kernel) * faster ** (Math.min(most / TIMED, 1) * ms / expected));
  }
}

const encode = () => (encoder ??= device.createCommandEncoder());

// Launch arguments, each launch's at a slot of its own, and other small data, written before the commands that read them.
function argumentSlots() {
  const data = new Uint8Array(ARGS_SIZE), buffer = device.createBuffer({ label: 'arguments', size: ARGS_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  let used = 0;
  return {
    buffer,
    // What waits is submitted first when fewer than `slots` are left.
    room(slots) { if (used + slots * SLOT > ARGS_SIZE) flush(); },
    // The offset of a slot given `block`, or of the slots it takes.
    add(block) {
      this.room(Math.ceil(block.length / SLOT));
      const at = used;
      data.set(block, at);
      used = align(at + block.length, SLOT);
      return at;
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
  // The scene's kernels found so far (pipelineFor).
  made = new Map();
  // The buffers read back through: those with what the next sync gives Cycles, and those free.
  staged = [];
  spare = [];
  // Where in the module's memory Cycles says whether the samples it renders are still wanted, or 0.
  unwanted = 0;
  #bindGroup = null;
  // The denoiser's tensors, which its kernels take in the heap's place.
  tensors = null;
  #tensorGroup = null;

  constructor({ constants }, view) {
    this.view = view;
    this.params = device.createBuffer({ label: 'constants', size: constants.size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.params, constants.at, new Int32Array(constants.words));
    SPACES.forEach((_, space) => this.reserve(space, 1));
    this.counted = countedLaunches();
  }

  // The buffer a device pointer is in, and its byte offset there.
  located(pointer) { return [this.buffers[SPACES[Math.floor(pointer / SPACE)]], pointer % SPACE]; }

  // A buffer grown to hold `size` bytes, with what it had, by half at least: both are there while it is copied.
  reserve(space, size) {
    const label = SPACES[space], old = this.buffers[label];
    if (old?.size >= size) return;
    const grown = Math.min(heapMiB * 2 ** 20, align(Math.max(size, (old?.size ?? 2 ** 22) * 1.5), 2 ** 20));
    this.buffers[label] = device.createBuffer({ label, size: grown, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.#bindGroup = this.#tensorGroup = null;
    if (!old) return;
    encode().copyBufferToBuffer(old, 0, this.buffers[label], 0, old.size);
    flush();
    old.destroy();
  }

  // A place for `length` bytes in a buffer read back through: { buffer, used, reads }.
  staging(length) {
    const last = this.staged.at(-1);
    if (last && last.used + length <= last.buffer.size) return last;
    const free = this.spare.findIndex(({ size }) => size >= length);
    // One of an image outgrown makes way for the larger.
    if (free < 0) this.spare = this.spare.filter((buffer) => buffer.size === STAGING || void buffer.destroy());
    const buffer = free >= 0 ? this.spare.splice(free, 1)[0] : device.createBuffer({ label: 'staging', size: Math.max(length, STAGING), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.staged.push({ buffer, used: 0, reads: [] });
    return this.staged.at(-1);
  }
  // `size` bytes from `offset` of `buffer` as they are between the launches before and after, given to `give` as the next
  // sync has them.
  read(buffer, offset, size, give) {
    const length = align(size, 4), place = this.staging(length);
    encode().copyBufferToBuffer(buffer, offset, place.buffer, place.used, length);
    place.reads.push({ at: place.used, size, give });
    place.used += length;
  }
  // What was to be read is not wanted any more: `give` gets nothing.
  drop() {
    for (const { buffer, reads } of this.staged.splice(0)) {
      for (const { give } of reads) give(null);
      buffer.destroy();
    }
  }

  // A buffer of `size` bytes for the tensors in place of the one there is, none for 0: whether there was memory for it. One
  // over the limit is an error of another kind, which would stop every device.
  async makeTensors(size) {
    this.tensors?.destroy();
    this.tensors = this.#tensorGroup = null;
    if (!size) return true;
    if (size > device.limits.maxBufferSize) return false;
    device.pushErrorScope('out-of-memory');
    const made = device.createBuffer({ label: 'tensors', size: align(size, 4), usage: GPUBufferUsage.STORAGE });
    if (await device.popErrorScope()) return false;
    this.tensors = made;
    return true;
  }

  get bindGroup() { return (this.#bindGroup ??= this.#group(this.buffers.heap)); }
  get tensorGroup() { return (this.#tensorGroup ??= this.#group(this.tensors)); }
  #group(heap) {
    const { atomics, images, scene } = this.buffers;
    return device.createBindGroup({ layout, entries: [
      { binding: 0, resource: { buffer: this.params } }, { binding: 1, resource: { buffer: launches.buffer, size: SLOT } },
      ...[heap, atomics, images, scene].map((buffer, i) => ({ binding: 2 + i, resource: { buffer } })),
    ] });
  }

  destroy() {
    this.tensors?.destroy();
    for (const buffer of [this.params, ...this.counted.buffers, ...Object.values(this.buffers), ...this.spare]) buffer.destroy();
    this.drop();
  }
}

const bufferAt = (binding, type, more) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type, ...more } }), SLOTS = { hasDynamicOffset: true, minBindingSize: SLOT };
// One layout for all kernels (link.js BINDINGS), so one bind group serves every launch.
function bindings() {
  layout = device.createBindGroupLayout({ entries: [bufferAt(0, 'uniform'), bufferAt(1, 'uniform', SLOTS), bufferAt(2, 'storage'), bufferAt(3, 'storage'), bufferAt(4, 'read-only-storage'), bufferAt(5, 'read-only-storage')] });
}

// The convolutions' pipelines and their layouts, by variant (conv.js).
const convolutions = new Map();
function convolutionFor(variant) {
  const made = convolutions.get(variant);
  if (made) return made;
  const bound = device.createBindGroupLayout({ entries: [
    bufferAt(0, 'uniform', SLOTS), bufferAt(1, 'storage'), ...(variant === 'concat' ? [bufferAt(2, 'storage')] : []), bufferAt(3, 'storage'), bufferAt(4, 'read-only-storage'), bufferAt(5, 'read-only-storage'),
  ] });
  const one = { bound, ...compiled(`conv_${variant}`, bound, convolution(variant, halves)) };
  convolutions.set(variant, one);
  return one;
}

// Launches of as many work items as a counter on the device says, which only it knows: idle ones would still clear a
// kernel's private memory. The workgroups of a part of such a launch, of `size` items from `first` on.
const GROUPS = `
struct Part { first: u32, size: u32, threads: u32 }
@group(0) @binding(0) var<uniform> P: Part;
@group(0) @binding(1) var<storage, read> count: i32;
@group(0) @binding(2) var<storage, read_write> groups: array<u32, 3>;
@compute @workgroup_size(1) fn main() {
  let items = min(max(count - i32(P.first), 0), i32(P.size));
  groups = array(select(0u, (u32(items) - 1u) / P.threads + 1u, items > 0), 1u, 1u);
}`;
let groups = null;
function groupsPipeline() {
  const bound = device.createBindGroupLayout({ entries: [bufferAt(0, 'uniform', SLOTS), bufferAt(1, 'read-only-storage'), bufferAt(2, 'storage')] });
  const module = device.createShaderModule({ label: 'groups', code: GROUPS });
  groups = { bound, pipeline: device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [bound] }), compute: { module } }) };
}
// Those of one of Cycles' devices: the count its launch goes by, and the workgroups of its part.
function countedLaunches() {
  const buffer = (label, size, usage) => device.createBuffer({ label, size, usage: usage | GPUBufferUsage.STORAGE });
  const count = buffer('count', 4, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST), indirect = buffer('groups', 12, GPUBufferUsage.INDIRECT), { bound, pipeline } = groups;
  const bindGroup = device.createBindGroup({ layout: bound, entries: [{ buffer: launches.buffer, size: SLOT }, { buffer: count }, { buffer: indirect }].map((resource, binding) => ({ binding, resource })) });
  return {
    buffers: [count, indirect], count, indirect,
    // The counter as it is by now, kept while the launch's parts take from it.
    take(from, offset) { encode().copyBufferToBuffer(from, offset, count, 0, 4); },
    // The workgroups of a part, whose arguments' slot is given the count at `place`.
    part(place, ...part) {
      const slot = launches.add(new Uint8Array(Uint32Array.from(part).buffer));
      encode().copyBufferToBuffer(count, 0, launches.buffer, place, 4);
      const pass = encode().beginComputePass({ label: 'groups' });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup, [slot]);
      pass.dispatchWorkgroups(1);
      pass.end();
    },
  };
}

// What a render's samples run, compiled together once the scene is known, before their first launch: the kernels every
// render starts with, the shading, and those Cycles asks for only where the scene's features need them.
const FIRST = [...['reset', 'init_from_camera', 'intersect_closest', 'queued_paths_array', 'queued_shadow_paths_array', 'sorted_paths_array', 'intersect_shadow',
  'compact_paths_array', 'compact_states', 'compact_shadow_paths_array', 'compact_shadow_states', 'terminated_paths_array', 'terminated_shadow_paths_array',
  'shade_background', 'shade_surface', 'shade_shadow', 'shade_light_nee', 'shade_light_forward', 'shade_surface_raytrace', 'intersect_subsurface',
  'intersect_volume_stack', 'shade_volume', 'intersect_mnee', 'intersect_dedicated_light', 'shade_dedicated_light',
].map((name) => `integrator_${name}`), 'prefix_sum', 'film_convert_combined_half_rgba'];

// What a render uses and a 3D View may not, in a few words of a kernel: always in, so a render takes the view's.
const ALWAYS = ['DENOISING', 'film_pass_adaptive_aux_buffer'];
// What the scene's shaders use, as KernelData says (sources.mjs USES), and how many closures: its word max_closures.
const MAX_CLOSURES = 1;
// The denoiser's, compiled before it has a picture to denoise; but for those of pictures denoised in tiles.
const DENOISER = ['filter_guiding_preprocess', 'film_convert_float3', 'filter_color_postprocess', 'oidn_autoexposure_downsample', 'oidn_autoexposure_reduce',
  'oidn_autoexposure_reduce_final', 'oidn_input_process_4', 'oidn_input_process_8', 'oidn_input_process_12', 'oidn_output_process'];
let library, compiling = 0;
const pipelines = new Map();
// The pipeline of `code`, which counts among those the page says are compiled (device.js) until it is.
function compiled(label, bound, code) {
  const module = device.createShaderModule({ label, code });
  const one = { compiled: false, pipeline: device.createComputePipelineAsync({
    label, layout: device.createPipelineLayout({ bindGroupLayouts: [bound] }), compute: { module, entryPoint: 'main' },
  }) };
  postMessage({ compiling: ++compiling });
  one.pipeline.then(() => { one.compiled = true; }, () => {}).then(() => postMessage({ compiling: --compiling }));
  return one;
}
// `kernel` compiled for the scene's nodes, and whether its launches run whole (its work items look at each other): one
// compiled for more of them serves too, so an edit that adds no node type compiles nothing.
async function pipelineFor(kernel, { nodes, closures }) {
  const kernels = await library, { parts, tested } = kernels;
  const part = parts.get(`kernel_${kernel}`);
  if (!part) throw Error(`kernel ${kernel} is not on WebGPU`);
  const needed = new Set([...nodes].filter((node) => tested.get(kernel).has(node)));
  const made = pipelines.get(kernel) ?? pipelines.set(kernel, []).get(kernel);
  const found = made.find((one) => one.closures >= closures && [...needed].every((node) => one.nodes.has(node)));
  if (found) return found;
  const code = link(kernels, kernel, needed, closures), whole = /\b(group|local)_id\b/.test(code);
  const one = Object.assign(compiled(kernel, layout, code), { nodes: needed, closures, whole, args: part.args, threads: part.threads });
  made.push(one);
  one.pipeline.catch(() => made.splice(made.indexOf(one), 1));
  return one;
}

// Whether Cycles wants no more of what a device was given: it failed, its session ends (cycles-webgpu.cc cancel), or its
// samples are to start again, as a 3D View's do that is moved: the page's thread waits until they have ended.
const unwanted = (on, target) => Atomics.load(words(), FAILED + on) || Atomics.load(words(), CANCELLED + on) || target.unwanted && bytes(target.unwanted, 1)[0];
// Whether `promise` came to its end, with what it was for still wanted.
async function awaited(promise, on, target) {
  let pending = true;
  const ended = promise.finally(() => { pending = false; });
  while (pending) {
    if (unwanted(on, target)) return void ended.catch(() => {});
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, LOOK))]);
  }
  return !unwanted(on, target);
}

// `size` items of a kernel's work, in parts that each take the GPU its share of time, submitted once what it has to do
// before leaves room for them. `partOf(items)` is about so many as a launch can have, and `encode(from, part, items)` writes
// one. Of a counted launch (`count`), whose size only the device knows, twice as many as last time are likely; the parts
// after those are larger, as they mostly find nothing to do.
async function inParts({ on, kernel, size, count = null }, target, partOf, encode) {
  const limits = software ? SOFTWARE : [...devices.values()].some((each) => each.view) ? VIEW : RENDER, rate = paceOf(kernel);
  const likely = count ? Math.min((share.get(kernel) ?? 1) * 2, 1) * size : size;
  const own = () => onGPU().filter(({ launches }) => launches.some((each) => each.on === on));
  const ahead = () => limits.ahead / new Set(onGPU().flatMap(({ launches }) => launches.map((each) => each.on))).size;
  for (let from = 0, part; from < size; from += part) {
    const beyond = from >= likely ? BEYOND : 1;
    part = partOf(rate * limits.part * beyond);
    const items = Math.min(part, size - from), ms = items / rate / beyond + 1 / paceOf(LAUNCH);
    if (waiting.launches.length === LAUNCHES || waiting.launches.length && waiting.ms + ms > limits.part) flush();
    while (own().length && timeOf(own()) + waiting.ms + ms > ahead()) {
      flush();
      if (!await awaited(own()[0].end, on, target)) return;
    }
    waiting.launches.push({ on, kernel, from, items, count });
    waiting.ms += ms;
    encode(from, part, items);
  }
}

const hex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

const COMMANDS = {
  async init({ on, view, layout: paramsLayout, params: size }) {
    const made = await library, { constants } = made;
    if (constants.layout !== paramsLayout || constants.at !== size) throw Error("Cycles' WebGPU kernels are of another version than Cycles");
    devices.set(on, new Memory(made, view));
    Atomics.store(words(), HEAP_MIB, heapMiB);
    Atomics.store(words(), PATHS, software ? 1 << 14 : 1 << 19);
  },
  free({ on }, target) {
    flush();
    devices.delete(on);
    target?.destroy();
  },

  reserve({ space, size }, target) { target.reserve(space, size); },

  // Whether the samples from here on are still wanted is said at `flag`; 0 for what always is.
  watch({ flag }, target) { target.unwanted = flag; },

  // The kernels Cycles asks for: compiled once the scene's shaders are known.
  load({ kernels }, target) {
    Object.assign(target, { kernels, ahead: false });
  },

  // A member of the launch's constants.
  async params({ at, from, size }, target) {
    flush();
    const data = bytes(from, align(size, 4)).slice();
    device.queue.writeBuffer(target.params, at, data);
    if (at !== 0) return;
    const values = new Int32Array(data.buffer);
    const nodes = new Set([...ALWAYS, ...(await library).uses.filter(({ at: member, mask }) => values[member / 4] & mask).map(({ name }) => name)]);
    // By steps, so few edits need other kernels.
    const closures = [8, 16, 32, 64].find((count) => count >= values[MAX_CLOSURES]) ?? 64;
    target.ahead &&= closures <= target.closures && nodes.isSubsetOf(target.nodes);
    Object.assign(target, { nodes, closures, made: new Map() });
  },

  async write({ to, from, size }, target) {
    const [buffer, at] = target.located(to), length = align(size, 4);
    if (encoder && length <= INLINE) {
      const place = launches.add(bytes(from, length));
      return encode().copyBufferToBuffer(launches.buffer, place, buffer, at, length);
    }
    flush();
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

  read({ from, to, size }, target) { target.read(...target.located(from), size, (read) => read && bytes(to, size).set(read)); },

  // A kernel on `size` work items with Cycles' arguments in order (cycles-webgpu.cc enqueue), as the library lays them
  // out: pointers as word offsets, scalars as their bits, structs as their bytes. With `count`, `size` is the most it can
  // be, and the counter it points to, as the launches before leave it, the last argument, which ends the kernel's work.
  // With `tensors`, what else would be in the heap is in the denoiser's tensors.
  async dispatch({ on, kernel, size, count: counter, args: values, tensors }, target) {
    if (unwanted(on, target) || tensors && !target.tensors) return;
    // The scene is on the device now: what its samples run is compiled at once, the rest when it is launched.
    if (!target.ahead) for (const first of FIRST) if (target.kernels.includes(first)) pipelineFor(first, target).catch(() => {});
    target.ahead = true;
    const one = target.made.get(kernel) ?? await pipelineFor(kernel, target), { args, threads, whole } = one;
    target.made.set(kernel, one);
    if (!one.compiled && !await awaited(one.pipeline, on, target)) return;
    const pipeline = await one.pipeline;
    const block = new Uint8Array(SLOT), view = new DataView(block.buffer);
    args.forEach(({ name, at, kind }, index) => {
      const [type, value] = values[index];
      if (type === 'b') block.set(hex(value), at);
      else if (!SPACES.includes(kind)) view.setUint32(at, value, true);
      else {
        if (value && SPACES[Math.floor(value / SPACE)] !== kind) throw Error(`${kernel}: ${name} is not in the ${kind} buffer`);
        view.setUint32(at, (value % SPACE) / 4, true);
      }
    });
    const { counted } = target, count = counter ? { size } : null;
    if (count) {
      counted.take(...target.located(counter));
      target.read(counted.count, 0, 4, (read) => { count.items = read ? new Int32Array(read.slice().buffer)[0] : NaN; });
    }
    const partOf = (items) => (whole ? size : Math.min(align(Math.max(items, LEAST), threads), 65535 * threads));
    await inParts({ on, kernel, size, count }, target, partOf, (from, part, items) => {
      view.setUint32(FROM, from, true);
      // Room for both slots, or a submission between them would write over the first.
      launches.room(2);
      const at = launches.add(block);
      if (count) counted.part(at + args.at(-1).at, from, part, threads);
      const pass = encode().beginComputePass({ label: kernel });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, tensors ? target.tensorGroup : target.bindGroup, [at]);
      if (count) pass.dispatchWorkgroupsIndirect(counted.indirect, 0);
      else pass.dispatchWorkgroups(Math.ceil(items / threads));
      pass.end();
    });
  },

  // What the denoiser runs is compiled while the picture is still made.
  denoiser(_, target) {
    for (const kernel of DENOISER) pipelineFor(kernel, target).catch(() => {});
    VARIANTS.forEach(convolutionFor);
  },

  // The buffer of the denoiser's tensors, as Memory makeTensors has it, and whether there was memory for it, said at `made`.
  async tensors({ size, made }, target) {
    flush();
    bytes(made, 1)[0] = Number(await target.makeTensors(size));
  },

  // A convolution of the denoiser's (conv.js), as many rows of its workgroups at a time as the GPU has time for.
  async conv({ on, ...conv }, target) {
    if (unwanted(on, target) || !target.tensors) return;
    const variant = variantOf(conv), one = convolutionFor(variant);
    if (!one.compiled && !await awaited(one.pipeline, on, target)) return;
    const pipeline = await one.pipeline, { across, rows, deep, work } = groupsOf(conv, halves);
    const { tensors, buffers: { heap } } = target, ranges = rangesOf(conv).map((range, i) => ({ binding: i + 1, resource: { buffer: i < 3 ? tensors : heap, ...range } }));
    const group = device.createBindGroup({ layout: one.bound, entries: [{ binding: 0, resource: { buffer: launches.buffer, size: SLOT } }, ...ranges.filter(({ resource }) => resource.size)] });
    const partOf = (multiplied) => Math.max(Math.floor(multiplied / work), 1) * work;
    await inParts({ on, kernel: `conv_${variant}`, size: rows * work }, target, partOf, (from, part, items) => {
      const at = launches.add(blockOf(conv, from / work)), pass = encode().beginComputePass({ label: `conv_${variant}` });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group, [at]);
      pass.dispatchWorkgroups(across, items / work, deep);
      pass.end();
    });
  },

  // All done, and what was read before given to Cycles; at once where it wants nothing more.
  async sync({ on }, target) {
    flush();
    const { staged } = target, ends = [...sent.map(({ end }) => end), ...staged.map(({ buffer, used }) => buffer.mapAsync(GPUMapMode.READ, 0, used))];
    if (!await awaited(Promise.all(ends), on, target)) return target.drop();
    target.staged = [];
    for (const { buffer, used, reads } of staged) {
      const mapped = buffer.getMappedRange(0, used);
      for (const { at, size, give } of reads) give(new Uint8Array(mapped, at, size));
      buffer.unmap();
      target.spare.push(buffer);
    }
    target.spare.sort((a, b) => a.size - b.size);
    judge();
  },
};
