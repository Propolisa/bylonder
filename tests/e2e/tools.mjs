// Where the dev tools live: .tools/ of the checkout (scripts/dev-tools.mjs installs them). Importing this points
// Playwright at its Chromium there unless PLAYWRIGHT_BROWSERS_PATH says otherwise.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../.tools/', import.meta.url));
export const TOOLS = { root, playwright: join(root, 'playwright'), blender: join(root, 'blender'), transcrypt: join(root, 'transcrypt') };
process.env.PLAYWRIGHT_BROWSERS_PATH ??= TOOLS.playwright;
// Chromium's GL: on Linux Mesa's llvmpipe through ANGLE (Chromium's default SwiftShader takes seconds a frame over
// Blender's 4D noise); on Windows D3D11 on the discrete GPU (headless Chromium otherwise takes SwiftShader, or the
// integrated GPU of a laptop); elsewhere its own GPU backend.
const GL_BY_PLATFORM = {
  linux: ['--use-gl=angle', '--use-angle=gl-egl'],
  win32: ['--enable-gpu', '--use-angle=d3d11', '--force_high_performance_gpu'],
};
// E2E_ENGINE=webgpu: the app draws with WebGPU (src/render/gpu-engine.js), which headless Chromium offers behind a flag.
// Playwright's Chromium for Windows ships no DXC, so its WebGPU compiles with FXC, which fails shaders DXC compiles;
// E2E_CHROME, the path of an installed Chrome, runs local WebGPU checks on it instead (a fresh temporary profile).
export const E2E_ENGINE = process.env.E2E_ENGINE === 'webgpu' ? 'webgpu' : null;
// E2E_UI=blender: the app opens in Blender Only (src/windowmanager/blender-only.js), as Blender lays it out.
export const E2E_UI = process.env.E2E_UI || null;
export const E2E_CHROME = process.env.E2E_CHROME || undefined;
const FXC = process.platform === 'win32' && !E2E_CHROME ? ['--disable-dawn-features=use_dxc'] : [];
// Always on: an exported page asked for WebGPU makes its own engine whatever the app draws with, and without them
// Chromium's WebGPU fails to start (no DXC) and the page falls back to WebGL 2.
const WEBGPU_ARGS = ['--enable-unsafe-webgpu', ...FXC, ...(process.platform === 'linux' ? ['--enable-features=Vulkan'] : [])];
export const GL_ARGS = [...(GL_BY_PLATFORM[process.platform] ?? []), '--ignore-gpu-blocklist', ...WEBGPU_ARGS];
