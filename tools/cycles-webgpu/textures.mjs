// The kernels' image textures (device/image.h): each kernel takes the four format arrays and the nearest and the
// linear sampler as arguments right after its five buffers (ordinals 5 to 10), as OpenCL images and samplers, which
// clspv turns into WebGPU's; device/image.h's placeholder reads become OpenCL's read_imagef of them. Run once
// everything that reads an image is inlined into its kernel.

const IMAGE = 'target("spirv.Image", void, 1, 0, 1, 0, 0, 0, 0)';
const SAMPLER = 'target("spirv.Sampler")';
const READ = '_Z11read_imagef20ocl_image2d_array_ro11ocl_samplerDv4_f';
const BUFFERS = 5;
const TEXTURES = [0, 1, 2, 3].map((format) => `${IMAGE} %"texture.${format}"`);
const SAMPLERS = ['nearest', 'linear'].map((filter) => `${SAMPLER} %"sampler.${filter}"`);
const PLACEHOLDER = /^(\s*%[\w.]+ = )(?:tail )?call [^@\n]*@webgpu_texture_read_(\d)_(nearest|linear)\(<4 x float> (?:noundef )?([^)]+)\)[^\n]*$/gm;

/** The IR text with the kernels' textures and samplers as arguments and the placeholder reads as reads of them. */
export function bindTextures(text) {
  const kernels = text.replace(/^(define [^@\n]*@(kernel_gpu_\w+)\()(.*)(\)[^()\n]*\{\n)([\s\S]*?\n)\}$/gm, (whole, head, name, params, tail, body) => {
    const list = params.split(', ');
    list.splice(BUFFERS, 0, ...TEXTURES, ...SAMPLERS);
    const reads = body.replace(PLACEHOLDER, (line, result, format, filter, coordinate) =>
      `${result}call <4 x float> @${READ}(${IMAGE} %"texture.${format}", ${SAMPLER} %"sampler.${filter}", <4 x float> ${coordinate})`);
    return `${head}${list.join(', ')}${tail}${reads}}`;
  });
  if (/@webgpu_texture_read_\d_\w+\(/.test(kernels.replace(/^declare [^\n]*$/gm, ''))) throw Error('textures: an image read outside a kernel');
  return kernels.replace(/^declare [^\n]*@webgpu_texture_read_[^\n]*\n?/gm, '') + `\ndeclare <4 x float> @${READ}(${IMAGE}, ${SAMPLER}, <4 x float>)\n`;
}
