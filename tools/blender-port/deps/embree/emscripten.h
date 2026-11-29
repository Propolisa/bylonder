/* What Embree's WebAssembly paths take from Emscripten (sysinfo.cpp's processor count), on WASI. */
#pragma once
#include <unistd.h>
#define MAIN_THREAD_EM_ASM_INT(...) ((int)sysconf(_SC_NPROCESSORS_ONLN))
