// SPDX-License-Identifier: Apache-2.0

#pragma once

#include "OpenImageDenoise/oidn.h"
#include <stddef.h>

// The queue of the program that uses the device (wasm/cycles-webgpu.cc). Device pointers are its own: a buffer in the
// upper two bits, an offset in it below. Those into the tensors' buffer are offsets alone.
struct OIDNWebGPUQueue
{
  void* user;
  // Adds a command: the members of a JSON object, as gpu-worker.js takes them.
  void (*send)(void* user, const char* command);
  // Waits for all commands so far; false once the GPU has stopped.
  bool (*finish)(void* user);
  // Makes the tensors' buffer anew, with `byteSize` bytes, or frees it with 0; false where there is no memory for it.
  bool (*reserve)(void* user, size_t byteSize);
  // Memory for the weights, never null, and host memory copied into it at once.
  void* (*alloc)(void* user, size_t byteSize);
  void (*free)(void* user, void* ptr);
  void (*write)(void* user, void* to, const void* from, size_t byteSize);
  // The most bytes a buffer can have.
  size_t maxByteSize;
};

OIDN_API OIDNDevice oidnNewWebGPUDevice(const OIDNWebGPUQueue* queue);
