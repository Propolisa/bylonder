// The headless Chromium of the unit tests that run shaders: on the machine's GPU, or Mesa's llvmpipe on Linux, which the
// fixtures were rendered with. Where there is none (no Playwright or browser, or Chromium draws with its own SwiftShader,
// which takes minutes over a loop of 4D noise and closes the page), the test is skipped, but on CI, which has one, it fails.
import { createRequire } from 'node:module';
import { GL_ARGS } from './e2e/tools.mjs';

// Mesa without LLVM's optimizer: a test draws each shader once, over a few pixels, so compiling is nearly all its time.
const env = { ...process.env, GALLIVM_PERF: 'nopt' };

/** Launches it for `test`, its name. */
export async function gpuBrowser(test) {
  let browser;
  try {
    browser = await createRequire(import.meta.url)('playwright').chromium.launch({ args: GL_ARGS, env });
    const page = await browser.newPage();
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      return gl?.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) ?? 'no WebGL 2';
    });
    await page.close();
    if (/SwiftShader|no WebGL 2/.test(renderer)) throw Error(`Chromium draws with ${renderer}`);
    return browser;
  } catch (error) {
    await browser?.close();
    if (process.env.CI) throw error;
    console.log(`${test}: skipped, ${error.message.split('\n')[0]}`);
    process.exit(0);
  }
}
