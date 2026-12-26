// SPDX-License-Identifier: Apache-2.0

#pragma once

#include "core/concat_conv.h"
#include "core/engine.h"
#include "webgpu_device.h"

OIDN_NAMESPACE_BEGIN

  class WebGPUEngine final : public Engine
  {
  public:
    explicit WebGPUEngine(WebGPUDevice* device) : device(device) {}
    ~WebGPUEngine();

    Device* getDevice() const override { return device; }

    // The scratch heap, the only heap there is, is the tensors' buffer. It goes with the engine.
    bool hasRoom(size_t byteSize) override;
    void* usmAlloc(size_t byteSize, Storage storage) override;
    void usmFree(void* ptr, Storage storage) override {}
    void usmCopy(void* dstPtr, const void* srcPtr, size_t byteSize) override;
    // Each tensor is bound on its own, from where WebGPU lets a binding start.
    SizeAndAlignment getBufferByteSizeAndAlignment(size_t byteSize, Storage) override { return {byteSize, bindingAlignment}; }
    // A buffer that is in no heap is a tensor of weights.
    using Engine::newBuffer;
    Ref<Buffer> newBuffer(size_t byteSize, Storage storage) override;

    bool isConvSupported(Fusion fusion) const override { return fusion != Fusion::UpsampleSrc0; }
    bool isConcatConvSupported(Fusion fusion) const override { return fusion == Fusion::UpsampleSrc0; }
    Ref<Conv> newConv(const ConvDesc& desc) override;
    Ref<ConcatConv> newConcatConv(const ConcatConvDesc& desc) override;
    Ref<Pool> newPool(const PoolDesc& desc) override;
    Ref<Upsample> newUpsample(const UpsampleDesc& desc) override;
    Ref<Autoexposure> newAutoexposure(const ImageDesc& srcDesc) override;
    Ref<InputProcess> newInputProcess(const InputProcessDesc& desc) override;
    Ref<OutputProcess> newOutputProcess(const OutputProcessDesc& desc) override;
    Ref<ImageCopy> newImageCopy() override;

    void submitHostFunc(std::function<void()>&& f, const Ref<CancellationToken>& ct) override;
    void wait() override { device->wait(); }

    // Launches count their items in one dimension (cycles-webgpu/device/oidn.h) and need no subgroups: this is one that
    // OIDN takes for any number of channels.
    int getSubgroupSize() const override { return 48; }
    template<int N, typename Kernel>
    void submitKernel(WorkDim<N>, const Kernel& kernel) { launch(kernel, 0); }
    template<int N, typename Kernel>
    void submitKernel(WorkDim<N> numGroups, WorkDim<N>, const Kernel& kernel) { launch(kernel, numGroups.getLinearSize()); }

    // src1 is null but for a concatenation, whose src0 is upsampled.
    void submitConv(const Tensor& src0, const Tensor* src1, const Tensor& weight, const Tensor& bias, const Tensor& dst,
                    Fusion fusion);

  private:
    static constexpr size_t bindingAlignment = 256;

    template<typename Kernel> void launch(const Kernel& kernel, size_t numGroups);
    void dispatch(const std::string& name, size_t numItems, std::initializer_list<const void*> pointers,
                  const void* kernel, size_t byteSize);
    bool reserve(size_t byteSize);

    WebGPUDevice* device;
    size_t reserved = 0; // bytes of scratch memory
  };

OIDN_NAMESPACE_END
