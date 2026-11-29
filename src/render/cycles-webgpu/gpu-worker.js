// Cycles' WebGPU device (tools/blender-port/wasm/cycles-webgpu.cc) runs its kernels here: a worker with a WebGPU
// device of its own, so a page busy waiting for Cycles' threads never holds up the GPU. It reads the device's commands
// from their channel in the module's shared memory, in order, and answers each on the channel's words: how many are
// done, the first that failed and why. The kernels' WGSL and launch layouts are tools/cycles-webgpu's (generated once
// per Cycles version and shipped).
const WRITTEN = 0, DONE = 1, FAILED = 2, HEAP_MIB = 3, READY = 4, ERROR = 20, RING = 1044, WRAP = 0xffffffff;
// Device memory is two buffers: the heap, and the memory the kernels change atomically (counters, queues, the render
// buffers), whose device pointers have bit 31 set (cycles-webgpu.cc ATOMICS); a kernel takes a pointer as a word offset.
const ATOMICS = 2 ** 31, ATOMICS_MIB = 256;
// The image texture arrays' formats, by class (cycles-webgpu.cc format_class), with their channels and texel bytes.
const FORMATS = [['rgba8unorm', 4, 4], ['rgba16float', 4, 8], ['r8unorm', 1, 1], ['r16float', 1, 2]];
const ARGS_SIZE = 1 << 20, SLOT = 256;

let memory, channel, kernels, device, heap, atomics, heapMiB;
const buffers = {}, pipelines = new Map();
let encoder = null, uniforms, structs, samplers;
// Each format's texture array: { texture, view, size, layers }.
const atlases = [];

const words = () => new Int32Array(memory.buffer, channel, 5);
const bytes = (at, size) => new Uint8Array(memory.buffer, at, size);
const align = (value, to) => Math.ceil(value / to) * to;

// The worker's WebGPU device, asked for as it starts: a page waiting on Cycles' render holds the adapter's answer.
// The page lists the device at once (device.js); commands queued meanwhile, a first render's, wait for it. Without
// an adapter the device is withdrawn and its commands fail with why, so a render on it says so.
let unavailable = null;
addEventListener('message', async ({ data }) => {
  ({ memory, channel, kernels } = data);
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
    heapMiB = Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize, 2 ** 31) / 2 ** 20);
    compileShipped();
  } catch (error) {
    unavailable = error.message ?? String(error);
    Atomics.store(words(), READY, 0);
    postMessage({ unavailable });
  }
  serve();
});

async function serve() {
  for (let read = 0, at = 0; ;) {
    const state = words();
    if (Atomics.load(state, WRITTEN) === read) {
      const wait = Atomics.waitAsync(state, WRITTEN, read);
      if (wait.async) await wait.value;
      continue;
    }
    let size = new Uint32Array(memory.buffer, channel + RING + at, 1)[0];
    if (size === WRAP) {
      at = 0;
      size = new Uint32Array(memory.buffer, channel + RING, 1)[0];
    }
    const command = JSON.parse(new TextDecoder().decode(bytes(channel + RING + at + 4, size).slice()));
    at += align(4 + size, 4);
    read++;
    try {
      if (unavailable) throw Error(unavailable);
      await COMMANDS[command.op](command);
    } catch (error) {
      fail(read, error.message ?? String(error));
    }
    Atomics.store(words(), DONE, read);
    Atomics.notify(words(), DONE);
  }
}

function fail(seq, message) {
  const state = words();
  if (Atomics.load(state, FAILED)) return;
  const text = new TextEncoder().encode(message).subarray(0, 1023);
  bytes(channel + ERROR, 1024).fill(0).set(text);
  Atomics.store(state, FAILED, seq || 1);
}

// The commands queued so far, after the arguments they read.
function flush() {
  if (!encoder) return;
  for (const slots of [uniforms, structs]) slots.write();
  device.queue.submit([encoder.finish()]);
  encoder = null;
}

const encode = () => (encoder ??= device.createCommandEncoder());

// The buffer a device pointer is in, and its byte offset there.
const located = (pointer) => (pointer >= ATOMICS ? [atomics, pointer - ATOMICS] : [heap, pointer]);

// A buffer of its own for KernelData and the offsets, made again when a larger one is written.
function named(name, size = 0) {
  if (!buffers[name] || buffers[name].size < size) {
    buffers[name]?.destroy();
    buffers[name] = device.createBuffer({ label: name, size: Math.max(align(size, 16), 1 << 16), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }
  return buffers[name];
}

const slotSize = (data) => align(Math.max(data.length, 16), SLOT);

// Kernel arguments of one kind (uniform blocks, or structs read as storage: WebGPU binds a buffer one way per pass),
// each at a slot of its own in a buffer written before the commands that read them.
function argumentSlots(label, usage) {
  const data = new Uint8Array(ARGS_SIZE), buffer = device.createBuffer({ label, size: ARGS_SIZE, usage: usage | GPUBufferUsage.COPY_DST });
  let used = 0;
  return {
    buffer,
    fits: (sizes) => used + sizes.reduce((sum, size) => sum + slotSize({ length: size }), 0) <= ARGS_SIZE,
    slot(bytes) {
      const at = used;
      data.set(bytes, at);
      used += slotSize(bytes);
      return at;
    },
    write() {
      if (used) device.queue.writeBuffer(buffer, 0, data, 0, used);
      used = 0;
    },
  };
}

// Cycles' image data types (util/types_image.h) as the values their texture array holds: bytes as they are, floats and
// 16-bit integers as half floats (integers scaled to [0, 1], as CUDA's textures read them), halves as they are.
const [FLOAT4, , HALF4, FLOAT, , HALF, USHORT4, USHORT] = [0, 1, 2, 3, 4, 5, 6, 7];
function texels(dataType, from, count) {
  if (dataType === FLOAT4 || dataType === FLOAT) return halves(new Float32Array(memory.buffer, from, count));
  if (dataType === USHORT4 || dataType === USHORT) return halves(Float32Array.from(new Uint16Array(memory.buffer, from, count), (v) => v / 65535));
  if (dataType === HALF4 || dataType === HALF) return new Uint16Array(memory.buffer, from, count).slice();
  return new Uint8Array(memory.buffer, from, count).slice();
}
const halves = (values) => {
  const half = new Float16Array(values.length);
  half.set(values);
  return new Uint16Array(half.buffer);
};

// An image's texels with a one texel gutter of its edge texels around it.
function withGutter(values, width, height, channels) {
  const rowLength = (width + 2) * channels, out = new values.constructor(rowLength * (height + 2));
  for (let y = 0; y < height + 2; y++) {
    const from = Math.min(Math.max(y - 1, 0), height - 1) * width * channels, row = values.subarray(from, from + width * channels);
    const at = y * rowLength;
    out.set(row, at + channels);
    out.set(row.subarray(0, channels), at);
    out.set(row.subarray(row.length - channels), at + rowLength - channels);
  }
  return out;
}

// The format's texture array with at least `layers` pages of `size`, made again larger with the pages it had.
function atlas(format, size = 1, layers = 1) {
  const old = atlases[format];
  if (old && old.size >= size && old.layers >= layers) return old;
  const made = { size: Math.max(size, old?.size ?? 1), layers: Math.max(layers, (old?.layers ?? 0) * 2, 1) };
  made.texture = device.createTexture({
    label: `images ${FORMATS[format][0]}`, format: FORMATS[format][0], size: [made.size, made.size, made.layers],
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
  });
  made.view = made.texture.createView({ dimension: '2d-array' });
  if (old) {
    flush();
    const copy = device.createCommandEncoder();
    copy.copyTextureToTexture({ texture: old.texture }, { texture: made.texture }, [old.size, old.size, old.layers]);
    device.queue.submit([copy.finish()]);
    old.texture.destroy();
  }
  return (atlases[format] = made);
}

// A big kernel's pipeline is compiled alone, the others after it: compiled together, the GPU process lost its device.
const BIG = 1 << 20;
let compilingBig = Promise.resolve();
const compilingSmall = new Set();
function alone(big, make) {
  if (big) {
    const made = Promise.all([compilingBig, ...compilingSmall]).then(make);
    compilingBig = made.catch(() => {});
    return made;
  }
  const made = compilingBig.then(make);
  const settled = made.catch(() => {}).finally(() => compilingSmall.delete(settled));
  compilingSmall.add(settled);
  return made;
}

// A kernel that tools/cycles-webgpu made, compiled once into `pipelines`; one it has not made fails when launched.
const compiling = new Map();
const compile = (name) => {
  if (!compiling.has(name)) compiling.set(name, (async () => {
    const [code, layout] = await Promise.all(['wgsl', 'json'].map(async (ext) => {
      const response = await fetch(new URL(`kernel_gpu_${name}.${ext}`, kernels));
      // A dev server answers a missing file with its page.
      return response.ok && !response.headers.get('content-type')?.includes('html') ? response.text() : null;
    }));
    if (!code || !layout) return;
    const module = device.createShaderModule({ label: name, code });
    const pipeline = await alone(code.length > BIG, () => device.createComputePipelineAsync({ label: name, layout: 'auto', compute: { module, entryPoint: `kernel_gpu_${name}` } }));
    const bindings = new Set([...code.matchAll(/@binding\((\d+)\)/g)].map(([, binding]) => Number(binding)));
    pipelines.set(name, { pipeline, bindings, ...JSON.parse(layout) });
  })());
  return compiling.get(name);
};
// Every shipped kernel (the folder's index.json, in the order a first render dispatches them), compiled as soon as the
// device exists: compiling is the slow part of a first render. The first render's own kernels go first, the rest after.
const FIRST = 16;
const compileShipped = () => fetch(new URL('index.json', kernels))
  .then((response) => (response.ok && !response.headers.get('content-type')?.includes('html') ? response.json() : []))
  .then(async (names) => {
    await Promise.all(names.slice(0, FIRST).map(compile));
    await Promise.all(names.slice(FIRST).map(compile));
  }, () => {});

const hex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

const COMMANDS = {
  init() {
    device.addEventListener('uncapturederror', ({ error }) => fail(Atomics.load(words(), WRITTEN), error.message));
    device.lost.then(({ message }) => fail(Atomics.load(words(), WRITTEN), `device lost: ${message}`));
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    heap = device.createBuffer({ label: 'heap', size: heapMiB * 2 ** 20, usage });
    atomics = device.createBuffer({ label: 'atomics', size: ATOMICS_MIB * 2 ** 20, usage });
    samplers = ['nearest', 'linear'].map((filter) => device.createSampler({ magFilter: filter, minFilter: filter }));
    uniforms = argumentSlots('uniform arguments', GPUBufferUsage.UNIFORM);
    structs = argumentSlots('struct arguments', GPUBufferUsage.STORAGE);
    Atomics.store(words(), HEAP_MIB, heapMiB);
  },

  // The kernels Cycles asks for, compiling while it goes on: a launch waits only for its own kernel.
  load({ kernels: names }) {
    names.forEach(compile);
  },

  write({ to, buffer, from, size }) {
    flush();
    const length = align(size, 4);
    if (buffer) device.queue.writeBuffer(named(buffer, length), 0, memory.buffer, from, length);
    else device.queue.writeBuffer(...located(to), memory.buffer, from, length);
  },

  // An image's texels into its page, from the host's memory, before the device goes on.
  texture({ format, page, size, x, y, width, height, data_type: dataType, from }) {
    flush();
    const [, channels, bytes] = FORMATS[format];
    const data = withGutter(texels(dataType, from, width * height * channels), width, height, channels);
    device.queue.writeTexture({ texture: atlas(format, size, page + 1).texture, origin: [x - 1, y - 1, page] }, data,
      { bytesPerRow: (width + 2) * bytes, rowsPerImage: height + 2 }, [width + 2, height + 2, 1]);
  },

  zero({ at, size }) {
    encode().clearBuffer(...located(at), align(size, 4));
  },

  async read({ from, to, size }) {
    flush();
    const length = align(size, 4);
    const staging = device.createBuffer({ size: length, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const copy = device.createCommandEncoder();
    copy.copyBufferToBuffer(...located(from), staging, 0, length);
    device.queue.submit([copy.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    bytes(to, size).set(new Uint8Array(staging.getMappedRange(), 0, size));
    staging.destroy();
  },

  // A kernel on `size` work items with Cycles' arguments in order (cycles-webgpu.cc enqueue), bound as its launch
  // layout says (tools/cycles-webgpu): the buffers once each, pointers as word offsets and scalars in its uniform block,
  // structs in the uniform block or a slot of the arguments buffer of their own.
  async dispatch({ kernel, size, args: values }) {
    await compile(kernel);
    const launch = pipelines.get(kernel);
    if (!launch) throw Error(`kernel ${kernel} is not on WebGPU yet`);
    const entries = [];
    const bind = (binding, resource) => binding != null && launch.bindings.has(binding) && entries.push({ binding, resource });
    bind(launch.kernelData, { buffer: named('data') });
    bind(launch.heap, { buffer: heap });
    bind(launch.offsets, { buffer: named('offsets') });
    bind(launch.atomics, { buffer: atomics });
    bind(launch.stateOffsets, { buffer: named('state') });
    launch.textures?.forEach((binding, format) => bind(binding, atlas(format).view));
    launch.samplers?.forEach((binding, filter) => bind(binding, samplers[filter]));
    const block = new Uint8Array(align(Math.max(16, ...launch.args.map(({ uniformOffset, kind }, i) =>
      uniformOffset == null ? 0 : uniformOffset + (kind === 'struct' ? hex(values[i][1]).length : 4))), 16));
    const view = new DataView(block.buffer), bytes = values.map(([kind, value]) => (kind === 'b' ? hex(value) : null));
    if (!uniforms.fits([block.length]) || !structs.fits(bytes.filter(Boolean).map((data) => data.length))) flush();
    launch.args.forEach(({ name, kind, uniformOffset, binding }, index) => {
      const [type, value] = values[index];
      if (kind === 'heap' || kind === 'atomics') {
        if ((value >= ATOMICS) !== (kind === 'atomics')) throw Error(`${kernel}: ${name} is not in the ${kind} buffer`);
        view.setUint32(uniformOffset, (value % ATOMICS) / 4, true);
      } else if (type === 'b' && uniformOffset == null) {
        bind(binding, { buffer: structs.buffer, offset: structs.slot(bytes[index]), size: align(bytes[index].length, 16) });
      } else if (type === 'b') {
        block.set(bytes[index], uniformOffset);
      } else {
        view.setUint32(uniformOffset, value, true);
      }
    });
    bind(launch.uniform, { buffer: uniforms.buffer, offset: uniforms.slot(block), size: block.length });
    const pass = encode().beginComputePass({ label: kernel });
    pass.setPipeline(launch.pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: launch.pipeline.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(Math.ceil(size / launch.workgroupSize[0]));
    pass.end();
  },

  async sync() {
    flush();
    await device.queue.onSubmittedWorkDone();
  },
};
