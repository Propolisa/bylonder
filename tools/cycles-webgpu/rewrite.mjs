// Cycles' kernel sources for the WebGPU device: in some files __KERNEL_WEBGPU__ takes another backend's branches, as
// OpenCL C++ shares that backend's language traits; elsewhere it takes Cycles' generic branches. Only preprocessor
// lines change.
//   Metal's in the math files: native vectors with built-in geometry and math functions.
//   CUDA's in half.h: half as 16 bits converted by __half2float and __float2half (compat.h).
export const FOLLOWS = [
  [/^util\/math_.*\.h$/, '__KERNEL_METAL__'],
  [/^util\/half\.h$/, '__KERNEL_CUDA__'],
];

// What WebGPU must reach otherwise, as it cannot keep a pointer in memory:
//   the integrator state's arrays of arrays (volume stack, shadow hits), found from offsets (device/globals.h);
//   closures' pointers into the closure storage (a microfacet's Fresnel, a hair's extra data), kept as offsets from
//   themselves (ccl_relative_ptr, device/compat.h).
export const SUBSTITUTIONS = [
  [/^kernel\/integrator\/state_util\.h$/, /kernel_integrator_state\.parent_struct\[index\]\.name/g,
    'WEBGPU_STATE_ARRAY_POINTER(parent_struct, index, name)'],
  [/^kernel\/(closure\/.*|integrator\/mnee)\.h$/, /^(\s+)ccl_private (\w+) \*(\w+);/gm, '$1ccl_relative_ptr<$2> $3;'],
  // 8- and 16-bit and boolean integrator state as 32-bit (the host lays it out alike): WGSL stores no narrower
  // integers, and its words keep every state array a coalesced array of 32-bit values.
  [/^kernel\/integrator\/(shadow_)?state_template\.h$/, /KERNEL_STRUCT_MEMBER\((\w+), (?:uint8_t|uint16_t|bool),/g, 'KERNEL_STRUCT_MEMBER($1, uint32_t,'],
  // State that GPUs keep in half precision kept in floats, as on the CPU: WGSL has no 16-bit storage.
  [/^util\/types_gpu_compressed\.h$/, /#ifdef __KERNEL_GPU__/g, '#if defined(__KERNEL_GPU__) && !defined(__KERNEL_WEBGPU__)'],
  // The kernels' context class opened and closed around Cycles' kernel functions, as Metal's and oneAPI's are.
  [/^kernel\/device\/gpu\/kernel\.h$/, /#elif defined\(__KERNEL_ONEAPI__\)\n#  include "kernel\/device\/oneapi\/context_(begin|end)\.h"\n/g,
    '$&#elif defined(__KERNEL_WEBGPU__)\n#  include "kernel/device/webgpu/context_$1.h"\n'],
  // Workgroup arrays CUDA sizes at launch, sized here: a warp of one gives each thread an entry.
  [/^kernel\/device\/gpu\/parallel_active_index\.h$/, /extern ccl_gpu_shared int warp_offset\[\];/g,
    'static ccl_gpu_shared int warp_offset[GPU_PARALLEL_ACTIVE_INDEX_DEFAULT_BLOCK_SIZE + 1];'],
  [/^kernel\/device\/gpu\/parallel_sorted_index\.h$/, /extern ccl_gpu_shared int (\w+)\[\];/g, 'static ccl_gpu_shared int $1[WEBGPU_SORT_SHARED_SIZE];'],
  // The queued kernel, 32-bit here (as all narrow state is), read as such by the sorting kernels.
  [/^kernel\/device\/gpu\/(kernel|parallel_sorted_index)\.h$/, /ushort \*d_queued_kernel/g, 'uint *d_queued_kernel'],
  [/^kernel\/device\/gpu\/kernel\.h$/, /\(ccl_global ushort \*\)/g, '(ccl_global uint *)'],
  // Workgroups of 256 invocations, WebGPU's guaranteed maximum.
  [/^kernel\/device\/gpu\/block_sizes\.h$/, /#ifdef __HIP__/, `#if defined(__KERNEL_WEBGPU__)
#  define GPU_PARALLEL_ACTIVE_INDEX_DEFAULT_BLOCK_SIZE 256
#  define GPU_PARALLEL_PREFIX_SUM_DEFAULT_BLOCK_SIZE 256
#  define GPU_PARALLEL_SORTED_INDEX_DEFAULT_BLOCK_SIZE 256
#elif defined(__HIP__)`],
  [/^kernel\/device\/gpu\/block_sizes\.h$/, /#define GPU_PARALLEL_SORT_BLOCK_SIZE 1024/, '#ifdef __KERNEL_WEBGPU__\n#  define GPU_PARALLEL_SORT_BLOCK_SIZE 256\n#else\n#  define GPU_PARALLEL_SORT_BLOCK_SIZE 1024\n#endif'],
  // A tile's access state in a word of its own, which kernels write with no race on its neighbours; the device widens
  // the host's bytes on copy.
  [/^kernel\/data_arrays\.h$/, /KERNEL_DATA_ARRAY_WRITABLE\(uint8_t, image_texture_tile_access_state\)/, '#ifdef __KERNEL_WEBGPU__\nKERNEL_DATA_ARRAY_WRITABLE(uint, image_texture_tile_access_state)\n#else\nKERNEL_DATA_ARRAY_WRITABLE(uint8_t, image_texture_tile_access_state)\n#endif'],
  // The scene's node types alone, when the tool compiles for one (transpile.mjs CYCLES_SVM_USAGE): the others' cases
  // fold away, as Metal's specialization leaves out the nodes a scene does not use.
  // Static: svm.h is read inside the kernels' context class (context_begin.h).
  [/^kernel\/svm\/svm\.h$/, /#ifdef __KERNEL_USE_DATA_CONSTANTS__\n#  define SVM_CASE\(node\)/, `#if defined(__KERNEL_WEBGPU__) && defined(WEBGPU_SVM_NODES)
static constexpr uint webgpu_svm_nodes[] = {WEBGPU_SVM_NODES};
static constexpr bool webgpu_svm_uses(const uint node)
{
  for (const uint used : webgpu_svm_nodes) {
    if (used == node) {
      return true;
    }
  }
  return false;
}
#  define SVM_CASE(node) \\
    case node: \\
      if (!webgpu_svm_uses(node)) \\
        break;
#elif defined(__KERNEL_USE_DATA_CONSTANTS__)
#  define SVM_CASE(node)`],
  // Half pixels written as two whole words: WGSL buffers hold no 16-bit values.
  [/^kernel\/device\/gpu\/kernel\.h$/, /  ccl_global half4 \*out = \(\(ccl_global half4 \*\)rgba\) \+ rgba_offset \+ y \* rgba_stride \+ x;\n  \*out = half_pixel;/, `#  ifdef __KERNEL_WEBGPU__
  ccl_global uint *out = ((ccl_global uint *)rgba) + (rgba_offset + y * rgba_stride + x) * 2;
  out[0] = uint(half_pixel.x) | (uint(half_pixel.y) << 16);
  out[1] = uint(half_pixel.z) | (uint(half_pixel.w) << 16);
#  else
  ccl_global half4 *out = ((ccl_global half4 *)rgba) + rgba_offset + y * rgba_stride + x;
  *out = half_pixel;
#  endif`],
  // An image's info, chosen in branches that leave it unset on some: a copy, so no pointer is left whose buffer LLVM
  // cannot tell.
  [/^kernel\/device\/gpu\/image\.h$/, /const ccl_global KernelImageInfo \*info;/g, 'KernelImageInfo info_copy;\n  const KernelImageInfo *info = &info_copy;'],
  [/^kernel\/device\/gpu\/image\.h$/, /info = &(kernel_data_fetch\([^;]*\));/g, 'info_copy = $1;'],
];

const DIRECTIVE = /^(\s*#\s*)(ifdef|ifndef|if|elif)\b(.*)$/;

/** The backend whose branches WebGPU takes in the source at `name` (relative to Cycles' src), or null. */
export const followed = (name) => FOLLOWS.find(([pattern]) => pattern.test(name))?.[1] ?? null;

/** The source at `name` for WebGPU: its followed backend's branches widened, and its substitutions made. */
export function rewriteFile(name, text) {
  const substituted = SUBSTITUTIONS.reduce((result, [file, pattern, replacement]) => (file.test(name) ? result.replace(pattern, replacement) : result), text);
  return rewriteSource(substituted, followed(name));
}

/** A source's text with `backend`'s conditions widened to WebGPU. */
export function rewriteSource(text, backend) {
  if (!backend) return text;
  const both = `(defined(${backend}) || defined(__KERNEL_WEBGPU__))`;
  const test = new RegExp(`defined\\s*\\(\\s*${backend}\\s*\\)|defined\\s+${backend}\\b`, 'g');
  return text.split('\n').map((line) => {
    const match = DIRECTIVE.exec(line);
    if (!match || !line.includes(backend)) return line;
    const [, hash, word, rest] = match;
    if (word === 'ifdef') return `${hash}if ${both}${rest.replace(` ${backend}`, '')}`;
    if (word === 'ifndef') return `${hash}if !${both}${rest.replace(` ${backend}`, '')}`;
    return `${hash}${word}${rest.replace(test, both)}`;
  }).join('\n');
}
