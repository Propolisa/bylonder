// The convolution of Open Image Denoise's networks on WebGPU, for its WebGPU device (tools/blender-port/deps/oidn/webgpu),
// which has OIDN's other kernels from the library: OIDN leaves it to each GPU's own code (CUTLASS on CUDA,
// MPSGraph on Metal). It is of 3 x 3 pixels, with the upsampling and concatenation before it and the pooling after it that
// OIDN's graph has.
//
// Tensors are rows of pixels of vec4 halves (OIDN's hwc), weights blocks of 4 x 4 (OIhw4i4o). A workgroup makes a region of
// pixels of OUTS output vectors, INS input vectors at a time: those of the region and of a pixel around it are read into
// workgroup memory once for the filter's nine places, then for each place its weights, by which each invocation multiplies
// them for four pixels of one output vector. Without shader-f16 halves are unpacked to floats.

/** The region of a workgroup, in 2 x 2 pixels, and the vectors it takes and makes at a time: 64 invocations, and less than
 *  the 16 KB of workgroup memory every GPU has. */
const shapeOf = (variant, f16) => (variant === 'single' ? { quadsX: 8, quadsY: 8, ins: f16 ? 4 : 2, outs: 1 } : { quadsX: 4, quadsY: f16 ? 4 : 2, ins: 8, outs: f16 ? 4 : 8 });

/** What a convolution's pipeline is made for: a `single` output vector, the `concat` of an upsampled tensor and another
 *  before it, or `pool`ing after it. OIDN's networks have these. */
export const variantOf = ({ in1, out, pool }) => (out === 1 ? 'single' : in1 ? 'concat' : pool ? 'pool' : 'plain');
export const VARIANTS = ['single', 'concat', 'pool', 'plain'];

/** The uniform block for the rows of regions from `first` on, in the order of the shader's struct. */
export const blockOf = ({ height, width, in0, in1, out }, first) => new Uint8Array(Uint32Array.of(height, width, in0, in1, out, first).buffer);

/** The tensors' bytes, in the order of their bindings: src0, src1, dst, weight, bias. */
export function rangesOf({ height, width, in0, in1, out, pool, ...at }) {
  const bytes = (scale, vectors) => height * width * vectors * 8 / scale;
  return [[at.src0, bytes(in1 ? 4 : 1, in0)], [at.src1, bytes(1, in1)], [at.dst, bytes(pool ? 4 : 1, out)], [at.weight, (in0 + in1) * out * 9 * 4 * 8], [at.bias, out * 8]]
    .map(([offset, size]) => ({ offset, size }));
}

/** Workgroups across, in rows and for all output vectors, and the multiplications of a row of them. */
export function groupsOf(conv, f16) {
  const { quadsX, quadsY, outs } = shapeOf(variantOf(conv), f16), { height, width, in0, in1, out } = conv;
  const across = Math.ceil(width / quadsX / 2), rows = Math.ceil(height / quadsY / 2), deep = Math.ceil(out / outs);
  return { across, rows, deep, work: across * deep * quadsX * quadsY * 4 * outs * 4 * (in0 + in1) * 4 * 9 };
}

/** The WGSL of a variant, whose ReLU every convolution of OIDN's has. It has no `alias`: Firefox's compiler makes HLSL that
 *  defines the zero value of an alias and of its type twice. */
export function convolution(variant, f16) {
  const { quadsX, quadsY, ins, outs } = shapeOf(variant, f16), concat = variant === 'concat';
  const vector = f16 ? 'vec4h' : 'vec4f', stored = f16 ? 'vec4h' : 'vec2u';
  const read = (place) => (f16 ? place : `unpack(${place})`), written = (value) => (f16 ? `vec4h(${value})` : `pack(${value})`);
  const pixels = [0, 1, 2, 3], corners = ['0', '1', 'WIDE', 'WIDE + 1'];
  return `${f16 ? 'enable f16;\n' : ''}struct Conv { height: u32, width: u32, in0: u32, in1: u32, out: u32, first: u32 }
@group(0) @binding(0) var<uniform> c: Conv;
@group(0) @binding(1) var<storage, read_write> src0: array<${stored}>;
${concat ? `@group(0) @binding(2) var<storage, read_write> src1: array<${stored}>;\n` : ''}@group(0) @binding(3) var<storage, read_write> dst: array<${stored}>;
@group(0) @binding(4) var<storage, read> weight: array<${stored}>;
@group(0) @binding(5) var<storage, read> bias: array<${stored}>;
const QUADS_X = ${quadsX}u;
const QUADS_Y = ${quadsY}u;
const INS = ${ins}u;
const OUTS = ${outs}u;
const THREADS = OUTS * QUADS_X * QUADS_Y;
const WIDE = QUADS_X * 2 + 2;
const PIXELS = WIDE * (QUADS_Y * 2 + 2) * INS;
const WEIGHTS = INS * 4 * OUTS;
var<workgroup> pixels: array<${vector}, PIXELS>;
var<workgroup> weights: array<${vector}, WEIGHTS>;
${f16 ? '' : `fn unpack(v: vec2u) -> vec4f { return vec4f(unpack2x16float(v.x), unpack2x16float(v.y)); }
fn pack(v: vec4f) -> vec2u { return vec2u(pack2x16float(v.xy), pack2x16float(v.zw)); }
`}fn input(x: u32, y: u32, i: u32) -> ${vector} {
  if (x >= c.width || y >= c.height || i >= c.in0 + c.in1) { return ${vector}(); }
${concat ? `  if (i >= c.in0) { return ${read('src1[(y * c.width + x) * c.in1 + i - c.in0]')}; }
  return ${read('src0[((y >> 1) * (c.width >> 1) + (x >> 1)) * c.in0 + i]')};` : `  return ${read('src0[(y * c.width + x) * c.in0 + i]')};`}
}
@compute @workgroup_size(THREADS) fn main(@builtin(local_invocation_index) id: u32, @builtin(workgroup_id) group: vec3u) {
  let region = vec2u(group.x, group.y + c.first) * vec2u(QUADS_X, QUADS_Y) * 2;
  let quad = vec2u(id / OUTS % QUADS_X, id / OUTS / QUADS_X) * 2;
  let o = group.z * OUTS + id % OUTS;
  let blocks = c.in0 + c.in1;
  var sum = array<vec4f, 4>();
  if (o < c.out) { let b = vec4f(${read('bias[o]')}); sum = array(b, b, b, b); }
  for (var first = 0u; first < blocks; first += INS) {
    for (var at = id; at < PIXELS; at += THREADS) {
      // Left of and above the picture wraps to beyond it.
      pixels[at] = input(region.x + at / INS % WIDE - 1, region.y + at / (INS * WIDE) - 1, first + at % INS);
    }
    for (var place = 0u; place < 9; place++) {
      for (var at = id; at < WEIGHTS; at += THREADS) {
        let i = first + at / (OUTS * 4);
        let to = group.z * OUTS + at % OUTS;
        var value = ${vector}();
        if (i < blocks && to < c.out) { value = ${read('weight[((to * blocks + i) * 9 + place) * 4 + at / OUTS % 4]')}; }
        weights[at] = value;
      }
      workgroupBarrier();
      let corner = (quad.y + place / 3) * WIDE + quad.x + place % 3;
      var part = array<${vector}, 4>();
      for (var i = 0u; i < INS; i++) {
        let w = i * OUTS * 4 + id % OUTS;
${pixels.map((k) => `        let w${k} = weights[w + ${k} * OUTS];`).join('\n')}
${pixels.map((k) => `        let v${k} = pixels[(corner + ${corners[k]}) * INS + i];
        part[${k}] += w0 * v${k}.x + w1 * v${k}.y + w2 * v${k}.z + w3 * v${k}.w;`).join('\n')}
      }
${pixels.map((k) => `      sum[${k}] += vec4f(part[${k}]);`).join('\n')}
      workgroupBarrier();
    }
  }
  if (o >= c.out) { return; }
${variant === 'pool' ? `  let to = region + quad;
  if (to.x < c.width && to.y < c.height) {
    let most = max(max(max(sum[0], sum[1]), max(sum[2], sum[3])), vec4f());
    dst[((to.y >> 1) * (c.width >> 1) + (to.x >> 1)) * c.out + o] = ${written('most')};
  }` : `  for (var pixel = 0u; pixel < 4; pixel++) {
    let to = region + quad + vec2u(pixel % 2, pixel / 2);
    if (to.x < c.width && to.y < c.height) { dst[(to.y * c.width + to.x) * c.out + o] = ${written('max(sum[pixel], vec4f())')}; }
  }`}
}
`;
}
