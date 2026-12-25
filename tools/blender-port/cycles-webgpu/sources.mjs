// Cycles' kernel sources for the WebGPU device: in some files __KERNEL_WEBGPU__ takes another backend's branches, as
// OpenCL C++ shares that backend's language traits; elsewhere it takes Cycles' generic branches. Only preprocessor
// lines change.
//   Metal's in the math files: native vectors with built-in geometry and math functions.
//   CUDA's in half.h: half as 16 bits converted by __half2float and __float2half (compat.h).
export const FOLLOWS = [
  [/^util\/math_.*\.h$/, '__KERNEL_METAL__'],
  [/^util\/half\.h$/, '__KERNEL_CUDA__'],
];

// What WebGPU must have otherwise. Each says why.
export const SUBSTITUTIONS = [
  // 8- and 16-bit and boolean integrator state as 32-bit (the host lays it out alike): WGSL stores no narrower
  // integers, and its words keep every state array a coalesced array of 32-bit values.
  [/^kernel\/integrator\/(shadow_)?state_template\.h$/, /KERNEL_STRUCT_MEMBER\((\w+), (?:uint8_t|uint16_t|bool),/g, 'KERNEL_STRUCT_MEMBER($1, uint32_t,'],
  // Workgroup arrays CUDA sizes at launch, sized here: a warp of one gives each thread an entry.
  [/^kernel\/device\/gpu\/parallel_active_index\.h$/, /extern ccl_gpu_shared int warp_offset\[\];/g,
    'static ccl_gpu_shared int warp_offset[GPU_PARALLEL_ACTIVE_INDEX_DEFAULT_BLOCK_SIZE + 1];'],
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
  // Node types a scene does not use leave the interpreter, as in Metal's specialized kernels: each case tests a constant
  // of its own, which the page sets as it puts a scene's kernel together.
  [/^kernel\/svm\/svm\.h$/, /#ifdef __KERNEL_USE_DATA_CONSTANTS__\n/, '#if defined(__KERNEL_USE_DATA_CONSTANTS__) || defined(__KERNEL_WEBGPU__)\n'],
  // An area light only where none of the others is: said, so that it too is left out of a scene without one.
  [/^kernel\/light\/light\.h$/, /else \{\n    \/\* area light \*\//, 'else if (type == LIGHT_AREA) {\n    /* area light */'],
  // What only motion or a panorama has, in the way it is told apart there: a triangle is a still one without motion.
  [/^kernel\/(integrator\/shade_surface|svm\/tex_coord|svm\/bevel)\.h$/, /if \(sd->type == PRIMITIVE_TRIANGLE\) \{/g, 'if (!webgpu_uses_bvh_have_motion || sd->type == PRIMITIVE_TRIANGLE) {'],
  [/^kernel\/geom\/shader_data\.h$/, /if \(sd->type == PRIMITIVE_TRIANGLE\) \{(?=\n\s+\/\* static triangle)/, 'if (!webgpu_uses_bvh_have_motion || sd->type == PRIMITIVE_TRIANGLE) {'],
  [/^kernel\/(camera\/camera|geom\/primitive)\.h$/, /else if \(kernel_data\.cam\.type != CAMERA_PANORAMA\) \{/g, 'else if (!webgpu_uses_PANORAMA || kernel_data.cam.type != CAMERA_PANORAMA) {'],
  // Half pixels written as two whole words: WGSL buffers hold no 16-bit values.
  [/^kernel\/device\/gpu\/kernel\.h$/, /  ccl_global half4 \*out = \(\(ccl_global half4 \*\)rgba\) \+ rgba_offset \+ y \* rgba_stride \+ x;\n  \*out = half_pixel;/, `#  ifdef __KERNEL_WEBGPU__
  ccl_global uint *out = ((ccl_global uint *)rgba) + (rgba_offset + y * rgba_stride + x) * 2;
  out[0] = uint(half_pixel.x) | (uint(half_pixel.y) << 16);
  out[1] = uint(half_pixel.z) | (uint(half_pixel.w) << 16);
#  else
  ccl_global half4 *out = ((ccl_global half4 *)rgba) + rgba_offset + y * rgba_stride + x;
  *out = half_pixel;
#  endif`],
];

// The parts of the BSDFs (device/closures.h), by the closure types and the tests that need them: a case of an unused one
// ends its switch, a weight or a Fresnel of one is never taken.
const CASES = [
  // The BSDFs' own switches.
  [/^kernel\/closure\/bsdf\.h$/, {
    SHEEN: /SHEEN_ID/, OREN_NAYAR: /OREN_NAYAR_ID/, TRANSLUCENT: /TRANSLUCENT_ID/, THIN_WALL: /THIN_GLASS/, GGX: /MICROFACET_GGX/, BECKMANN: /BECKMANN/,
    SHIRLEY: /SHIRLEY/, VELVET: /VELVET/, TOON: /TOON/, HAIR_CURVE: /HAIR_(REFLECTION|TRANSMISSION)/, HAIR_PRINCIPLED: /HAIR_(CHIANG|HUANG)/,
  }],
  // The shader nodes that make them.
  [/^kernel\/svm\/closure\.h$/, {
    PRINCIPLED: /PRINCIPLED_ID/, DIFFUSE_NODE: /DIFFUSE_ID/, TRANSLUCENT: /TRANSLUCENT_ID/, CONDUCTOR_NODE: /CONDUCTOR/, PORTAL: /PORTAL/, GLASS_NODE: /GLASS/,
    REFRACTION_NODE: /REFRACTION/, GLOSSY_NODE: /MICROFACET_GGX_ID/, VELVET: /VELVET/, SHEEN: /SHEEN/, TOON: /TOON/, HAIR_CURVE: /HAIR_(REFLECTION|TRANSMISSION)/,
    HAIR_PRINCIPLED: /HAIR_(CHIANG|HUANG)/, BSSRDF_NODE: /BSSRDF/,
  }],
];
const TESTS = [
  [/^kernel\/svm\/closure\.h$/, [
    [/\bif \(sheen_weight > /g, 'SHEEN'], [/\bif \(coat_weight > /g, 'COAT'], [/\bif \(metallic > /g, 'METALLIC'], [/\bif \(transmission_weight > /g, 'TRANSMISSION'],
    [/\bif \(subsurface_weight > /g, 'SUBSURFACE_LOBE'], [/\bif \(thin_wall\)/g, 'THIN_WALL'],
  ]],
  [/^kernel\/light\/light\.h$/, [[/\bif \(prim >= 0\) \{(?=\n\s+\/\* Mesh light)/g, 'LIGHT_MESH']]],
  [/^kernel\/closure\/bsdf_microfacet\.h$/, [
    [/\bif \(fresnel->thin_film\.thickness > /g, 'THIN_FILM'], [/\bif \(bsdf->fresnel_type == MicrofacetFresnel::CONDUCTOR/g, 'CONDUCTOR'],
    [/\bif \(bsdf->fresnel_type == MicrofacetFresnel::F82_TINT/g, 'F82'], [/\bif \(bsdf->fresnel_type == MicrofacetFresnel::GENERALIZED_SCHLICK/g, 'SCHLICK'],
  ]],
];
// Tests that hold only in a scene that uses something, wherever the kernels make them.
const HOLDS = [
  [/\b[\w>.-]*type & PRIMITIVE_CURVE\w*/g, 'bvh_have_curves'], [/\b[\w>.-]*type & PRIMITIVE_POINT\w*/g, 'bvh_have_points'], [/\b[\w>.-]*type & PRIMITIVE_MOTION\w*/g, 'bvh_have_motion'],
  [/\b[\w>.-]*flag & SD_OBJECT_MOTION\b/g, 'bvh_have_motion'], [/\b[\w>.-]*flag & SD_HAS_VOLUME\b/g, 'VOLUME'], [/\b[\w>.-]*flag & SD_RAY_PORTAL\b/g, 'NODE_PORTAL'],
  [/\b[\w>.-]*type == CLOSURE_BSDF_RAY_PORTAL_ID\b/g, 'NODE_PORTAL'], [/\bCLOSURE_IS_(?:BSSRDF|RAY_PORTAL)\([\w>.-]+\)(?! \\)/g, (test) => (/BSSRDF/.test(test) ? 'SUBSURFACE' : 'NODE_PORTAL')],
  [/\b(?:\w+(?:->|\.))?(?<!->|\.)type == LIGHT_(?:SUN|BACKGROUND|SPOT|POINT|AREA)\b/g, (test) => /LIGHT_\w+/.exec(test)[0]],
  [/\b[\w>.-]*type == PRIMITIVE_MOTION_TRIANGLE\b/g, 'bvh_have_motion'], [/\b(?:kernel_data\.cam\.|cam->)num_motion_steps(?=\))/g, 'cam_num_motion_steps'],
  [/\bkernel_data\.cam\.type == CAMERA_PANORAMA\b/g, 'PANORAMA'], [/\bflag & PASS_ANY\b/g, 'film_pass_flag'],
];
function holds(name, text) {
  if (!/^kernel\/(bake|bvh|camera|closure|film|geom|integrator|light|svm)\//.test(name)) return text;
  const tested = (all, use) => (matched.add(use), `(webgpu_uses_${use} ? (${all}) : 0)`);
  return text.split('\n').map((line) => (/^\s*#\s*define/.test(line) ? line
    : HOLDS.reduce((result, [test, use]) => replaced(result, test, (all) => tested(all, typeof use === 'string' ? use : use(all))), line))).join('\n');
}

function closureUses(name, text) {
  for (const [file, uses] of CASES) if (file.test(name)) {
    // Not the switch that steps over a node's data (svm_node_closure_bsdf_skip), which every node takes.
    const from = Math.max(0, text.indexOf('ccl_device_noinline'));
    text = text.slice(0, from) + text.slice(from).replace(/((?:[ ]+case CLOSURE_BS\w+:\n?)+)( ?\{?)/g, (all, cases, brace) => {
      const found = Object.keys(uses).filter((key) => uses[key].test(cases)), used = found.map((key) => `webgpu_uses_${key}`);
      for (const key of found) matched.add(uses[key]);
      return used.length ? `${cases.trimEnd()}${brace}\n      if (!(${used.join(' || ')})) {\n        break;\n      }\n` : all;
    });
  }
  for (const [file, tests] of TESTS) if (file.test(name)) for (const [test, use] of tests) text = replaced(text, test, (all) => all.replace('if (', `if (webgpu_uses_${use} && `));
  return text;
}

// What a scene may do without, besides node types: members of KernelData that turn a part of the kernels on, and features
// (KERNEL_FEATURE_*). Each test of one also tests a constant of its own (uses.h), so the page leaves the part out of the
// kernels of a scene without it; where it is in, KernelData still decides, so kernels made for more serve for less.
export const USES = {
  members: ['bvh.have_motion', 'bvh.have_curves', 'bvh.have_points', 'integrator.use_light_tree', 'integrator.has_shadow_catcher',
    'cam.num_motion_steps', 'integrator.train_guiding', 'integrator.use_guiding', 'film.light_pass_flag', 'film.pass_flag', 'film.cryptomatte_passes', 'film.pass_adaptive_aux_buffer'],
  features: ['PATH_GUIDING', 'LIGHT_PASSES', 'LIGHT_LINKING', 'SHADOW_LINKING', 'VOLUME', 'LIGHT_TREE', 'NODE_PORTAL', 'SUBSURFACE', 'MNEE', 'AO_ADDITIVE', 'AO', 'AO_PASS', 'DENOISING'],
};
const memberUse = (member) => member.replace('.', '_');
const MEMBER = new RegExp(`kernel_data\\.(${USES.members.join('|').replaceAll('.', '\\.')})\\b`, 'g');
const FEATURE = new RegExp(`kernel_data\\.kernel_features & KERNEL_FEATURE_(${USES.features.join('|')})\\b`, 'g');
const usesText = (text) => text.replace(MEMBER, (all, member) => (matched.add(memberUse(member)), `(webgpu_uses_${memberUse(member)} ? ${all} : 0)`))
  .replace(FEATURE, (all, feature) => (matched.add(feature), `(webgpu_uses_${feature} ? ${all} : 0u)`));

/** kernel/device/webgpu/uses.h: the constants, and where KernelData says whether the scene uses each (a mask of a word). */
export const usesHeader = (closures) => `/* Made by tools/blender-port/cycles-webgpu/sources.mjs (USES). */
#pragma once
#include "kernel/device/webgpu/closures.h"
${usesNames(closures).map((name) => `extern "C" const int webgpu_uses_${name};`).join('\n')}
#define WEBGPU_USES_TABLE \\
${[...USES.members.map((member) => `  offsetof(KernelData, ${member}), ~0u`), ...USES.features.map((feature) => `  offsetof(KernelData, kernel_features), uint(KERNEL_FEATURE_${feature})`),
  ...closures.map((_, i) => `  offsetof(KernelData, WEBGPU_CLOSURE_BITS), 1u << ${i}`),
  ...LIGHTS.map((_, i) => `  offsetof(KernelData, WEBGPU_LIGHT_BITS), 1u << ${i}`), '  offsetof(KernelData, cam.type), uint(CAMERA_PANORAMA)'].join(', \\\n')}
`;
export const usesNames = (closures) => [...USES.members.map(memberUse), ...USES.features, ...closures, ...LIGHTS, 'PANORAMA'];
// Set by the device from the scene's lights (wasm/cycles-webgpu.cc), as the closures are.
const LIGHTS = ['LIGHT_POINT', 'LIGHT_SUN', 'LIGHT_BACKGROUND', 'LIGHT_AREA', 'LIGHT_SPOT', 'LIGHT_MESH'];
/** The names in closures.h. */
export const closureNames = (text) => [...text.matchAll(/^ {2}X\((\w+)\)/gm)].map(([, name]) => name);

// Files of Cycles' with our own in their place (device/overrides, each saying why): the same results, written for GPUs
// that compile the kernels in the browser; each with the hash (SHA-256, its first 16 digits) of the file it was written
// from, which build.mjs holds Cycles' to.
export const OVERRIDES = {
  'kernel/util/lookup_table.h': ['overrides/lookup_table.h', 'dafa88cd989268fe'],
  'kernel/device/gpu/image.h': ['overrides/image.h', 'afb73ba3d5d40d16'],
  'kernel/svm/fractal_noise.h': ['overrides/fractal_noise.h', '430f0ed87be7db13'],
  'kernel/svm/noisetex.h': ['overrides/noisetex.h', '966308bf72ea56dd'],
};

// The rules above that changed something so far.
const matched = new Set();
/** The rules that found nothing in the sources rewritten: Cycles' have changed, and what they say must be looked at. */
export const unmatched = () => [...SUBSTITUTIONS.map(([, pattern]) => pattern), ...CASES.flatMap(([, uses]) => Object.values(uses)), ...TESTS.flatMap(([, tests]) => tests.map(([test]) => test)),
  ...HOLDS.map(([test]) => test), ...USES.members.map(memberUse), ...USES.features].filter((rule) => !matched.has(rule)).map(String);
function replaced(text, pattern, replacement) {
  const result = text.replace(pattern, replacement);
  if (result !== text) matched.add(pattern);
  return result;
}

const DIRECTIVE = /^(\s*#\s*)(ifdef|ifndef|if|elif)\b(.*)$/;

/** The backend whose branches WebGPU takes in the source at `name` (relative to Cycles' src), or null. */
export const followed = (name) => FOLLOWS.find(([pattern]) => pattern.test(name))?.[1] ?? null;

/** The source at `name` for WebGPU: its followed backend's branches widened, and its substitutions made. */
export function rewriteFile(name, text) {
  const substituted = SUBSTITUTIONS.reduce((result, [file, pattern, replacement]) => (file.test(name) ? replaced(result, pattern, replacement) : result), text);
  return usesText(holds(name, closureUses(name, rewriteSource(substituted, followed(name)))));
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
