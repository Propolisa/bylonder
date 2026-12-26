/* WebAssembly made at run time: a shader group's module, its bytes in the shared memory, which each thread instantiates
 * before it next runs a shader (src/port/side-modules.js), at the same place in every thread's function table. */
#pragma once
#include <atomic>
#include <cstdint>
#include <vector>

namespace llvm {
class Module;
}

/* Writes the functions defined in `m` (wasm-writer.cc) and installs them: the table index of its first one. */
int write_wasm_module(llvm::Module &m);

/* Room for `count` functions in every thread's table. */
int jit_reserve(int count);
/* Has every thread instantiate `bytes` there before it next runs a shader. `data`: the module's constants, from malloc.
 */
void jit_install(const std::vector<uint8_t> &bytes, void *data, int base, int count);
/* Frees the module `function` is one of, which nothing runs any more; none is where it is not one's. */
void jit_remove(void *function);

/* The rounds a function's loops make before they ask osl_loop_rounds (jit.cc) for more, which stops one without an end. */
constexpr int LOOP_ROUNDS = 1 << 12;
/* Before a shader runs: its loops are counted from here. */
void loops_start();
/* What stopped a shader whose render is cancelled. */
extern const char *const CANCELLED;

extern std::atomic<int> jit_generation;
extern constinit thread_local int jit_seen;
void jit_sync();
/* Before a call into such a module: this thread has the ones made since its last. */
inline void jit_ready()
{
  if (jit_generation.load(std::memory_order_acquire) != jit_seen) {
    jit_sync();
  }
}
