/* wasi-libc has setjmp for the sources built with WebAssembly's exceptions (manifest.json: -wasm-enable-sjlj, those that
 * read images; ../setjmp.cc). Elsewhere FreeType alone jumps, when a font's tables fail validation (ft_validator_error; its
 * rasterizer's jumps are patched out, patches/deps/freetype-wasi.patch): setjmp returns 0 and a jump ends the program, as
 * a throw does in the module. */
#pragma once

#ifdef __wasm_exception_handling__
#  include_next <setjmp.h>
#else
#  include <stdlib.h>

typedef int jmp_buf[1];
#  define setjmp(env) 0
static inline void longjmp(jmp_buf env, int value) { (void)env; (void)value; abort(); }
#endif
