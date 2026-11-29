/* Included first in Embree's sources: what Emscripten's SSE headers take from Emscripten's libc that wasi-libc does not
 * have. */
#pragma once
#include <stdlib.h>
#define isnanf(x) __builtin_isnan(x)
static inline void *memalign(size_t align, size_t size)
{
  return aligned_alloc(align, (size + align - 1) / align * align);
}
