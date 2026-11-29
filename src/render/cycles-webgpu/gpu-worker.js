// Cycles' WebGPU device (tools/blender-port/wasm/cycles-webgpu.cc) runs its kernels here: a worker with a WebGPU
// device of its own, so a page busy waiting for Cycles' threads never holds up the GPU. It reads the device's commands
// from their channel in the module's shared memory, in order, and answers each on the channel's words: how many are
// done, the first that failed and why. Device memory is one buffer, the heap; the kernels' WGSL and launch layouts are
// tools/cycles-webgpu's (generated once per Cycles version and shipped).
const WRITTEN = 0, DONE = 1, FAILED = 2, HEAP_MIB = 3, READY = 4, ERROR = 20, RING = 1044, WRAP = 0xffffffff;
// The kernels' first arguments (kernel.cpp's WEBGPU_KERNEL_GLOBALS): KernelData, the heap as data pool, the data
// arrays' offsets, the heap as state pool, the state arrays' offsets, the heap as atomic counters; then the image
// textures' four arrays, by format class, and a nearest and a linear sampler (device/image.h); Cycles' own from 12.
const GLOBALS = ['data', 'heap', 'offsets', 'heap', 'state', 'heap'];
const TEXTURES = 6, SAMPLERS = 10, ARGUMENTS = 12;
// The image texture arrays' formats, by class (cycles-webgpu.cc format_class), with their channels and texel bytes.
const FORMATS = [['rgba8unorm', 4, 4], ['rgba16float', 4, 8], ['r8unorm', 1, 1], ['r16float', 1, 2]];
const ARGS_SIZE = 1 << 20, SLOT = 256;

let memory, channel, kernels, device, heap, heapMiB;
const buffers = {}, pipelines = new Map();
let encoder = null, args = new Uint8Array(ARGS_SIZE), argsUsed = 0, argsBuffer, samplers;
// Each format's texture array: { texture, view, size, layers }.
const atlases = [];

const words = () => new Int32Array(memory.buffer, channel, 5);
const bytes = (at, size) => new Uint8Array(memory.buffer, at, size);
const align = (value, to) => Math.ceil(value / to) * to;

// The worker's WebGPU device, asked for as it starts: a page waiting on Cycles' render holds the adapter's answer, so
// Cycles is offered the device only once it exists.
addEventListener('message', async ({ data }) => {
  ({ memory, channel, kernels } = data);
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return;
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
  Atomics.store(words(), READY, 1);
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
  if (argsUsed) device.queue.writeBuffer(argsBuffer, 0, args, 0, argsUsed);
  device.queue.submit([encoder.finish()]);
  encoder = null;
  argsUsed = 0;
}

const encode = () => (encoder ??= device.createCommandEncoder());

// A buffer of its own for KernelData and the offsets, made again when a larger one is written.
function named(name, size = 0) {
  if (!buffers[name] || buffers[name].size < size) {
    buffers[name]?.destroy();
    buffers[name] = device.createBuffer({ label: name, size: Math.max(align(size, 16), 1 << 16), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }
  return buffers[name];
}

const slotSize = (data) => align(Math.max(data.length, 16), SLOT);

// `data` in the arguments buffer, at a slot of its own (dispatch makes room for its slots first).
function argSlot(data) {
  const at = argsUsed;
  args.set(data, at);
  argsUsed += slotSize(data);
  return at;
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

const hex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

const COMMANDS = {
  init() {
    device.addEventListener('uncapturederror', ({ error }) => fail(Atomics.load(words(), WRITTEN), error.message));
    device.lost.then(({ message }) => fail(Atomics.load(words(), WRITTEN), `device lost: ${message}`));
    heap = device.createBuffer({ label: 'heap', size: heapMiB * 2 ** 20, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    samplers = ['nearest', 'linear'].map((filter) => device.createSampler({ magFilter: filter, minFilter: filter }));
    argsBuffer = device.createBuffer({ label: 'arguments', size: ARGS_SIZE, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    Atomics.store(words(), HEAP_MIB, heapMiB);
  },

  // Each kernel that tools/cycles-webgpu made, compiled; one it has not yet fails when launched.
  async load({ kernels: names }) {
    await Promise.all(names.filter((name) => !pipelines.has(name)).map(async (name) => {
      const [code, layout] = await Promise.all(['wgsl', 'json'].map(async (ext) => {
        const response = await fetch(new URL(`kernel_gpu_${name}.${ext}`, kernels));
        // A dev server answers a missing file with its page.
        return response.ok && !response.headers.get('content-type')?.includes('html') ? response.text() : null;
      }));
      if (!code || !layout) return;
      const module = device.createShaderModule({ label: name, code });
      const pipeline = await device.createComputePipelineAsync({ label: name, layout: 'auto', compute: { module, entryPoint: `kernel_gpu_${name}` } });
      const bindings = new Set([...code.matchAll(/@binding\((\d+)\)/g)].map(([, binding]) => Number(binding)));
      pipelines.set(name, { pipeline, bindings, ...JSON.parse(layout) });
    }));
  },

  write({ to, buffer, from, size }) {
    flush();
    const length = align(size, 4);
    if (buffer) device.queue.writeBuffer(named(buffer, length), 0, memory.buffer, from, length);
    else device.queue.writeBuffer(heap, to, memory.buffer, from, length);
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
    encode().clearBuffer(heap, at, align(size, 4));
  },

  async read({ from, to, size }) {
    flush();
    const length = align(size, 4);
    const staging = device.createBuffer({ size: length, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const copy = device.createCommandEncoder();
    copy.copyBufferToBuffer(heap, from, staging, 0, length);
    device.queue.submit([copy.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    bytes(to, size).set(new Uint8Array(staging.getMappedRange(), 0, size));
    staging.destroy();
  },

  dispatch({ kernel, size, args: values }) {
    const launch = pipelines.get(kernel);
    if (!launch) throw Error(`kernel ${kernel} is not on WebGPU yet`);
    const entries = [];
    const bind = (binding, resource) => launch.bindings.has(binding) && entries.push({ binding, resource });
    GLOBALS.forEach((name, ordinal) => {
      if (ordinal in launch.buffers) bind(launch.buffers[ordinal], { buffer: name === 'heap' ? heap : named(name) });
    });
    // The kernel's scalars, at their offsets in its one uniform block.
    const pods = Object.entries(launch.pods);
    const block = new Uint8Array(align(Math.max(16, ...pods.map(([, [, offset, length]]) => offset + length)), 16));
    const structs = values.map(([kind, value]) => (kind === 'b' ? hex(value) : null));
    for (const [ordinal, binding] of Object.entries(launch.textures ?? {})) bind(binding, atlas(ordinal - TEXTURES).view);
    for (const [ordinal, binding] of Object.entries(launch.samplers ?? {})) bind(binding, samplers[ordinal - SAMPLERS]);
    if (argsUsed + slotSize(block) + structs.reduce((sum, data) => sum + (data ? slotSize(data) : 0), 0) > ARGS_SIZE) flush();
    values.forEach(([kind, value], index) => {
      const ordinal = ARGUMENTS + index;
      if (kind === 'p' && ordinal in launch.buffers) {
        if (value % 256) throw Error(`${kernel}: argument ${index} at ${value} is not 256-byte aligned`);
        bind(launch.buffers[ordinal], { buffer: heap, offset: value });
      } else if (kind === 'b' && ordinal in launch.buffers) {
        bind(launch.buffers[ordinal], { buffer: argsBuffer, offset: argSlot(structs[index]), size: align(structs[index].length, 16) });
      } else if (kind === 'w' && ordinal in launch.pods) {
        new DataView(block.buffer).setUint32(launch.pods[ordinal][1], value, true);
      } else if (kind === 'b' && ordinal in launch.pods) {
        const [, offset, length] = launch.pods[ordinal];
        block.set(structs[index].subarray(0, length), offset);
      }
    });
    if (pods.length) bind(pods[0][1][0], { buffer: argsBuffer, offset: argSlot(block), size: block.length });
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
