// SPDX-License-Identifier: Apache-2.0

#include "webgpu_engine.h"
#include "devices/gpu/gpu_autoexposure.h"
#include "devices/gpu/gpu_image_copy.h"
#include "devices/gpu/gpu_input_process.h"
#include "devices/gpu/gpu_output_process.h"

OIDN_NAMESPACE_BEGIN

  // -----------------------------------------------------------------------------------------------
  // Memory
  // -----------------------------------------------------------------------------------------------

  namespace
  {
    class WeightBuffer final : public USMBuffer
    {
    public:
      WeightBuffer(WebGPUDevice* device, Engine* engine, size_t byteSize)
        : USMBuffer(engine, device->queue.alloc(device->queue.user, byteSize), byteSize, Storage::Device), device(device) {}
      ~WeightBuffer() { device->queue.free(device->queue.user, getPtr()); }

    private:
      WebGPUDevice* device;
    };
  }

  Ref<Buffer> WebGPUEngine::newBuffer(size_t byteSize, Storage)
  {
    return makeRef<WeightBuffer>(device, this, byteSize);
  }

  // The scratch memory starts at the second place a binding can: no pointer into it is null.
  bool WebGPUEngine::reserve(size_t byteSize)
  {
    if (byteSize == reserved)
      return true;
    const size_t bufferByteSize = byteSize ? bindingAlignment + byteSize : 0;
    if (bufferByteSize > device->queue.maxByteSize)
      return false;
    const bool made = device->queue.reserve(device->queue.user, bufferByteSize);
    reserved = made ? byteSize : 0;
    return made;
  }

  // Where there is not, the buffer has its size before again, for the filters whose tensors are in it.
  bool WebGPUEngine::hasRoom(size_t byteSize)
  {
    const size_t before = reserved;
    if (byteSize <= before || reserve(byteSize))
      return true;
    reserve(before);
    return false;
  }

  void* WebGPUEngine::usmAlloc(size_t byteSize, Storage)
  {
    if (reserve(byteSize))
      return reinterpret_cast<void*>(bindingAlignment);
    device->setAsyncError(Error::OutOfMemory, "out of memory");
    return nullptr;
  }

  WebGPUEngine::~WebGPUEngine()
  {
    reserve(0);
  }

  void WebGPUEngine::usmCopy(void* dstPtr, const void* srcPtr, size_t byteSize)
  {
    device->queue.write(device->queue.user, dstPtr, srcPtr, byteSize);
  }

  // -----------------------------------------------------------------------------------------------
  // Convolution: the worker's own (src/render/cycles-webgpu/conv.js), with upsampling before and pooling after it
  // -----------------------------------------------------------------------------------------------

  namespace
  {
    class WebGPUConv final : public Conv
    {
    public:
      WebGPUConv(WebGPUEngine* engine, const ConvDesc& desc) : Conv(desc), engine(engine) {}
      Engine* getEngine() const override { return engine; }
      void submitKernels(const Ref<CancellationToken>&) override
      {
        engine->submitConv(*src, nullptr, *weight, *bias, *dst, fusion);
      }

    private:
      WebGPUEngine* engine;
    };

    class WebGPUConcatConv final : public ConcatConv
    {
    public:
      WebGPUConcatConv(WebGPUEngine* engine, const ConcatConvDesc& desc) : ConcatConv(desc), engine(engine) {}
      Engine* getEngine() const override { return engine; }
      void submitKernels(const Ref<CancellationToken>&) override
      {
        engine->submitConv(*src0, src1.get(), *weight, *bias, *dst, fusion);
      }

    private:
      WebGPUEngine* engine;
    };

    // The shader ends in the ReLU that all of OIDN's convolutions have.
    void check(Activation activation)
    {
      if (activation != Activation::ReLU)
        throw std::invalid_argument("unsupported convolution activation");
    }

    std::string member(const char* key, size_t value) { return ",\"" + std::string(key) + "\":" + std::to_string(value); }
    size_t address(const void* ptr) { return reinterpret_cast<uintptr_t>(ptr); }
  }

  Ref<Conv> WebGPUEngine::newConv(const ConvDesc& desc)
  {
    check(desc.activation);
    return makeRef<WebGPUConv>(this, desc);
  }

  Ref<ConcatConv> WebGPUEngine::newConcatConv(const ConcatConvDesc& desc)
  {
    check(desc.activation);
    return makeRef<WebGPUConcatConv>(this, desc);
  }

  Ref<Pool> WebGPUEngine::newPool(const PoolDesc&) { throw std::logic_error("pooling is part of the convolution"); }
  Ref<Upsample> WebGPUEngine::newUpsample(const UpsampleDesc&) { throw std::logic_error("upsampling is part of the convolution"); }

  void WebGPUEngine::submitConv(const Tensor& src0, const Tensor* src1, const Tensor& weight, const Tensor& bias,
                                const Tensor& dst, Fusion fusion)
  {
    const int upsample = fusion == Fusion::UpsampleSrc0 ? 2 : 1;
    const std::string command =
      "\"op\":\"conv\"" + member("src0", address(src0.getPtr())) + member("src1", src1 ? address(src1->getPtr()) : 0) +
      member("dst", address(dst.getPtr())) + member("weight", address(weight.getPtr())) + member("bias", address(bias.getPtr())) +
      member("height", src0.getH() * upsample) + member("width", src0.getW() * upsample) +
      member("in0", src0.getPaddedC() / 4) + member("in1", src1 ? src1->getPaddedC() / 4 : 0) + member("out", dst.getPaddedC() / 4) +
      member("pool", fusion == Fusion::PoolDst);
    device->queue.send(device->queue.user, command.c_str());
  }

  // -----------------------------------------------------------------------------------------------
  // OIDN's own kernels, by their names in cycles-webgpu/device/oidn.h, which take the pointers in them beside them
  // -----------------------------------------------------------------------------------------------

  void WebGPUEngine::dispatch(const std::string& name, size_t numItems, std::initializer_list<const void*> pointers,
                              const void* kernel, size_t byteSize)
  {
    std::string command = "\"op\":\"dispatch\",\"kernel\":\"oidn_" + name + "\"" + member("size", numItems) +
                          member("count", 0) + member("tensors", 1) + ",\"args\":[";
    for (const void* ptr : pointers)
      command += "[\"p\"," + std::to_string(address(ptr)) + "],";
    command += "[\"b\",\"";
    for (size_t i = 0; i < byteSize; ++i)
    {
      const uint8_t byte = static_cast<const uint8_t*>(kernel)[i];
      command += {"0123456789abcdef"[byte >> 4], "0123456789abcdef"[byte & 15]};
    }
    device->queue.send(device->queue.user, (command + "\"]]").c_str());
  }

  #define OIDN_LAUNCH_INPUT_PROCESS(C) \
    template<> void WebGPUEngine::launch(const GPUInputProcessKernel<half, TensorLayout::hwc, C>& k, size_t) \
    { \
      dispatch("input_process_" #C, size_t(k.dst.H) * k.dst.W, \
               {k.input.ptr, k.albedo.ptr, k.normal.ptr, k.dst.ptr, k.transferFunc.inputScalePtr}, &k, sizeof(k)); \
    }
  OIDN_LAUNCH_INPUT_PROCESS(4)
  OIDN_LAUNCH_INPUT_PROCESS(8)
  OIDN_LAUNCH_INPUT_PROCESS(12)

  template<> void WebGPUEngine::launch(const GPUOutputProcessKernel<half, TensorLayout::hwc>& k, size_t)
  {
    // In tiles it goes into the tensors' buffer first.
    const bool tiled = address(k.dst.ptr) < bindingAlignment + reserved;
    dispatch(tiled ? "output_process_tiled" : "output_process", size_t(k.tile.H) * k.tile.W,
             {k.src.ptr, k.dst.ptr, k.transferFunc.inputScalePtr}, &k, sizeof(k));
  }

  template<> void WebGPUEngine::launch(const GPUImageCopyKernel& k, size_t)
  {
    dispatch("image_copy", size_t(k.dst.H) * k.dst.W, {k.src.ptr, k.dst.ptr}, &k, sizeof(k));
  }

  // Workgroups of 256 invocations, the most every GPU has
  constexpr int autoexposureGroupSize = 256;

  template<> void WebGPUEngine::launch(const GPUAutoexposureDownsampleKernel<AutoexposureParams::maxBinSize>& k, size_t numGroups)
  {
    dispatch("autoexposure_downsample", numGroups * autoexposureGroupSize, {k.src.ptr, k.bins}, &k, sizeof(k));
  }

  template<> void WebGPUEngine::launch(const GPUAutoexposureReduceKernel<autoexposureGroupSize>& k, size_t numGroups)
  {
    dispatch("autoexposure_reduce", numGroups * autoexposureGroupSize, {k.bins, k.sums, k.counts}, &k, sizeof(k));
  }

  template<> void WebGPUEngine::launch(const GPUAutoexposureReduceFinalKernel<autoexposureGroupSize>& k, size_t numGroups)
  {
    dispatch("autoexposure_reduce_final", numGroups * autoexposureGroupSize, {k.sums, k.counts, k.result}, &k, sizeof(k));
  }

  Ref<Autoexposure> WebGPUEngine::newAutoexposure(const ImageDesc& srcDesc)
  {
    return makeRef<GPUAutoexposure<WebGPUEngine, autoexposureGroupSize>>(this, srcDesc);
  }

  Ref<InputProcess> WebGPUEngine::newInputProcess(const InputProcessDesc& desc)
  {
    return makeRef<GPUInputProcess<WebGPUEngine, half, TensorLayout::hwc, 4>>(this, desc);
  }

  Ref<OutputProcess> WebGPUEngine::newOutputProcess(const OutputProcessDesc& desc)
  {
    return makeRef<GPUOutputProcess<WebGPUEngine, half, TensorLayout::hwc>>(this, desc);
  }

  Ref<ImageCopy> WebGPUEngine::newImageCopy()
  {
    return makeRef<GPUImageCopy<WebGPUEngine>>(this);
  }

  // Only progress comes here: it tells what is submitted, as nothing waits for the GPU but wait().
  void WebGPUEngine::submitHostFunc(std::function<void()>&& f, const Ref<CancellationToken>& ct)
  {
    if (ct && ct->isCancelled())
      device->setAsyncError(Error::Cancelled, "execution was cancelled");
    else
      f();
  }

  // -----------------------------------------------------------------------------------------------
  // Device
  // -----------------------------------------------------------------------------------------------

  void WebGPUDevice::init()
  {
    tensorDataType = weightDataType = DataType::Float16;
    tensorLayout = TensorLayout::hwc;
    weightLayout = TensorLayout::OIhw4i4o;
    tensorBlockC = 4;
    subdevices.emplace_back(new Subdevice(std::unique_ptr<Engine>(new WebGPUEngine(this))));
  }

  void WebGPUDevice::wait()
  {
    if (!queue.finish(queue.user))
      setAsyncError(Error::Unknown, "the browser's GPU stopped");
  }

OIDN_NAMESPACE_END

OIDN_API __attribute__((visibility("default"))) OIDNDevice oidnNewWebGPUDevice(const OIDNWebGPUQueue* queue)
{
  OIDN_NAMESPACE_USING
  return reinterpret_cast<OIDNDevice>(makeRef<WebGPUDevice>(*queue).detach());
}
