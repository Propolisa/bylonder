/* SPDX-License-Identifier: Apache-2.0
 * Opens the WebGPU kernel context class, as kernel/device/metal/context_begin.h opens Metal's: Cycles' kernel
 * functions become its methods, reaching the launch's buffers through `launch` (device/globals.h). */

class WebGPUKernelContext {
 public:
  KernelParamsWebGPU launch;

#include "kernel/device/webgpu/image.h"
