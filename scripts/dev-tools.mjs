// Installs the dev tools into .tools/ of the checkout (git-ignored; deleting it removes them all, nothing else on the
// machine changes): Playwright's Chromium (.tools/playwright), the reference Blender (.tools/blender) and the Transcrypt
// that compiles Blender's Python into src/bl_py (.tools/transcrypt, tools/blender-ui/tree.py). ffmpeg comes with the dev
// dependencies in node_modules.
// usage: npm run tools
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../tests/e2e/tools.mjs';

const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: TOOLS.playwright };
execFileSync(process.execPath, [fileURLToPath(new URL('../node_modules/playwright/cli.js', import.meta.url)), 'install', 'chromium'], { env, stdio: 'inherit' });
execFileSync(process.execPath, [fileURLToPath(new URL('../tools/blender-reference/install.mjs', import.meta.url))], { stdio: 'inherit' });
// Transcrypt at the version src/bl_py was compiled with (its runtime names it), in a virtual environment on a pinned
// standalone CPython (python-build-standalone, in .tools/python), so every machine compiles the tree alike.
const TRANSCRYPT = '3.9.5', PYTHON = '3.12.7', PYTHON_BUILD = '20241016';
const PLATFORMS = { win32: 'pc-windows-msvc', linux: 'unknown-linux-gnu', darwin: 'apple-darwin' };
const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64', windows = process.platform === 'win32';
const archive = `cpython-${PYTHON}%2B${PYTHON_BUILD}-${arch}-${PLATFORMS[process.platform]}-install_only.tar.gz`;
const python = join(TOOLS.root, 'python', 'python', windows ? 'python.exe' : 'bin/python3');
mkdirSync(join(TOOLS.root, 'python'), { recursive: true });
execFileSync('curl', ['-sfL', '-o', join(TOOLS.root, 'python.tar.gz'), `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_BUILD}/${archive}`], { stdio: 'inherit' });
execFileSync('tar', ['-xzf', join(TOOLS.root, 'python.tar.gz'), '-C', join(TOOLS.root, 'python')], { stdio: 'inherit' });
rmSync(join(TOOLS.root, 'python.tar.gz'));
execFileSync(python, ['-m', 'venv', TOOLS.transcrypt], { stdio: 'inherit' });
execFileSync(join(TOOLS.transcrypt, windows ? 'Scripts/python.exe' : 'bin/python'), ['-m', 'pip', 'install', '-q', `transcrypt==${TRANSCRYPT}`], { stdio: 'inherit' });
