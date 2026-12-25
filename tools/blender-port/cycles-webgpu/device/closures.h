/* SPDX-License-Identifier: Apache-2.0
 * The parts of Cycles' BSDFs a scene's materials may do without, each a bit the WebGPU device sets as Cycles compiles
 * the shaders (wasm/cycles-webgpu.cc) and a constant the page leaves the part out by (sources.mjs). In KernelData they
 * take a padding word, so its layout is Cycles' own. */
#pragma once

#define WEBGPU_CLOSURE_BITS image.pad1
/* And the kinds of lights a scene has, each a bit by its LightType, mesh lights the last. */
#define WEBGPU_LIGHT_BITS image.pad2
#define WEBGPU_CLOSURES(X) \
  X(PRINCIPLED) \
  X(DIFFUSE_NODE) \
  X(GLOSSY_NODE) \
  X(REFRACTION_NODE) \
  X(GLASS_NODE) \
  X(CONDUCTOR_NODE) \
  X(SHEEN) \
  X(COAT) \
  X(METALLIC) \
  X(TRANSMISSION) \
  X(SUBSURFACE_LOBE) \
  X(THIN_WALL) \
  X(THIN_FILM) \
  X(F82) \
  X(CONDUCTOR) \
  X(SCHLICK) \
  X(GGX) \
  X(BECKMANN) \
  X(SHIRLEY) \
  X(OREN_NAYAR) \
  X(TRANSLUCENT) \
  X(VELVET) \
  X(TOON) \
  X(HAIR_CURVE) \
  X(HAIR_PRINCIPLED) \
  X(BSSRDF_NODE) \
  X(PORTAL)

enum WebGPUClosure {
#define WEBGPU_CLOSURE_NAME(name) WEBGPU_CLOSURE_##name,
  WEBGPU_CLOSURES(WEBGPU_CLOSURE_NAME)
#undef WEBGPU_CLOSURE_NAME
};
