/* setjmp and longjmp for the sources built with -wasm-enable-sjlj (manifest.json): image readers whose libraries (libjpeg,
 * libpng) jump back from a damaged file. The jump is wasi-libc's (libsetjmp.a), a WebAssembly exception. What clang 18
 * calls around it, wasi-libc has only as later versions name it.
 * port-override: a function's setjmp calls, each with a number of its own, in a table the function keeps; a jump looks its
 * buffer's number up in it, and goes on to the caller's where it is not there. */

#include <atomic>
#include <cstdint>
#include <cstdlib>

extern "C" {

struct Call {
  uintptr_t id;
  uint32_t label;
};

static thread_local uint32_t table_size;

uint32_t getTempRet0()
{
  return table_size;
}

/* The table holds `size` calls and an empty one that ends it; its size now is getTempRet0's. */
Call *saveSetjmp(uintptr_t *env, uint32_t label, Call *table, uint32_t size)
{
  static std::atomic<uintptr_t> ids;
  uint32_t i = 0;
  while (i < size && table[i].id) {
    i++;
  }
  if (i == size) {
    size *= 2;
    table = static_cast<Call *>(realloc(table, sizeof(Call) * (size + 1)));
  }
  *env = ++ids;
  table[i] = {*env, label};
  table[i + 1].id = 0;
  table_size = size;
  return table;
}

uint32_t testSetjmp(uintptr_t id, const Call *table, uint32_t size)
{
  for (uint32_t i = 0; i < size && table[i].id; i++) {
    if (table[i].id == id) {
      return table[i].label;
    }
  }
  return 0;
}
}
