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
