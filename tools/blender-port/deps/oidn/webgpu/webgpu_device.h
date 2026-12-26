// SPDX-License-Identifier: Apache-2.0
// Open Image Denoise on the browser's WebGPU: a device as CUDA's and Metal's are, whose engine writes commands to the
// queue of the program that uses it, which a worker runs. The module has no exceptions, so what fails on the GPU is told
// as an asynchronous error.

#pragma once

#include "core/device.h"
#include "webgpu_queue.h"

OIDN_NAMESPACE_BEGIN

  class WebGPUDevice final : public Device
  {
  public:
    explicit WebGPUDevice(const OIDNWebGPUQueue& queue) : queue(queue) {}

    DeviceType getType() const override { return DeviceType::WebGPU; }
    // Images are given by device pointers, weights by host ones: nothing tells them apart, or needs to.
    Storage getPtrStorage(const void*) override { return Storage::Managed; }
    void wait() override;

    const OIDNWebGPUQueue queue;

  private:
    void init() override;
  };

OIDN_NAMESPACE_END
