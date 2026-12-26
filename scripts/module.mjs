// Blender's module (src/bmesh/bmesh.wasm), the files its CPython reads (python313.zip, scripts.zip, addons.zip), Cycles (cycles.wasm, cycles.zip and
// its WebGPU kernels, cycles-kernels.json), Open Image Denoise (oidn.wasm) and Open Shading Language (osl.wasm, osl.zip)
// are built from tools/blender-port and published by CI as release assets named by that tree's git hash
// (.github/workflows/blender-wasm.yml), not kept in git.
//   node scripts/module.mjs        fetches them for the checked-out tree unless a local build is in place
//   node scripts/module.mjs key    prints the tree's key (module-<hash>)
//   node scripts/module.mjs weights  prints the release of Open Image Denoise's trained weights the tree wants
//   --force                        replaces a local build too
// Each release also holds bmesh-names.wasm: the same module with its function names, whose code offsets match, to name
// the frames of a crash reported from the live site.
// The live demos' exported packages (docs/demos/<demo>/world/) are release assets too, in the release demo-packages, one
// zip per package named <demo>-<content hash>; docs/demos/packages.json names the one each demo wants, and this script
// fetches them with the module (tools/docs/upload-demo-package.mjs publishes a package exported again).
// Open Image Denoise's trained weights (src/bmesh/oidn/, 45 MB) change with its version only: a release of their own,
// oidn-weights-<version>, fetched once.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REPO = 'Propolisa/bylonder', DEMO_RELEASE = 'demo-packages', DEMOS = 'docs/demos';
const DIR = 'src/bmesh', FILES = ['bmesh.wasm', 'python313.zip', 'scripts.zip', 'addons.zip', 'cycles.wasm', 'cycles.zip', 'cycles-kernels.json', 'oidn.wasm', 'osl.wasm', 'osl.zip'];
const WEIGHTS = `${DIR}/oidn`;
const MODULE = `${DIR}/bmesh.wasm`, MARK = `${MODULE}.key`;
const key = () => `module-${execFileSync('git', ['rev-parse', 'HEAD:tools/blender-port'], { encoding: 'utf8' }).trim()}`;

const weightsRelease = () => `oidn-weights-${JSON.parse(readFileSync('tools/blender-port/manifest.json', 'utf8')).modules['bmesh/bmesh.wasm'].dependencies.oidn.tag}`;

/** The installed module's key when it is a fetched one that this tree no longer wants, else null (a local build has none). */
export function staleModule(mark = MARK) {
  const installed = existsSync(mark) && readFileSync(mark, 'utf8').trim(), wanted = installed && wantedKey();
  return wanted && installed !== wanted ? installed : null;
}

// The tree's key, or null while git cannot answer (a rebase in progress): asked again on the next page load.
function wantedKey() {
  try { return key(); } catch { return null; }
}

// GitHub's release downloads answer 5xx at times: retried, a missing release (404) is not.
export async function fetchRetried(url, tries = 6) {
  for (let i = 1; ; i++) {
    const response = await fetch(url).catch((error) => ({ ok: false, status: error.message }));
    if (response.ok || response.status === 404 || i === tries) return response;
    await new Promise((done) => setTimeout(done, 15000 * i));
  }
}

async function fetchModule(force) {
  const wanted = key();
  const fetched = existsSync(MARK) && readFileSync(MARK, 'utf8');
  const present = FILES.every((file) => existsSync(`${DIR}/${file}`));
  if (fetched === wanted && present) return console.log(`${MODULE} is ${wanted}`);
  // A module without a key is a local build (tools/blender-port/blender_build.py), kept unless forced.
  if (existsSync(MODULE) && !fetched && !force) return console.log(`${MODULE} is a local build; --force replaces it with ${wanted}`);
  for (const file of FILES) {
    const url = `https://github.com/${REPO}/releases/download/${wanted}/${file}`;
    const response = await fetchRetried(url);
    if (!response.ok) throw Error(`${url}: ${response.status}. CI publishes it when this tree reaches main (the Pages deploy builds it if missing); or build it with tools/blender-port/blender_build.py`);
    writeFileSync(`${DIR}/${file}`, Buffer.from(await response.arrayBuffer()));
  }
  writeFileSync(MARK, wanted);
  console.log(`${MODULE}: ${wanted}`);
}

/** Each demo's package folder, and the asset the manifest names for it (none before a package is published). */
export const demoPackages = () => (existsSync(`${DEMOS}/packages.json`) ? Object.entries(JSON.parse(readFileSync(`${DEMOS}/packages.json`, 'utf8'))) : [])
  .map(([demo, hash]) => ({ demo, dir: `${DEMOS}/${demo}/world`, asset: `${demo}-${hash}.zip` }));

/** Unzips a package archive into `dir`, replacing what was there, marked with its asset name. */
export async function installPackage(zip, dir, asset) {
  // Loaded here, as the key is read before the dependencies are installed.
  const { unzipSync } = await import('fflate');
  rmSync(dir, { recursive: true, force: true });
  for (const [path, bytes] of Object.entries(unzipSync(zip))) {
    if (path.endsWith('/')) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  writeFileSync(join(dir, '.key'), asset);
}

async function fetchWeights() {
  const wanted = weightsRelease(), mark = join(WEIGHTS, '.key');
  if (existsSync(mark) && readFileSync(mark, 'utf8') === wanted) return console.log(`${WEIGHTS} is ${wanted}`);
  const url = `https://github.com/${REPO}/releases/download/${wanted}/weights.zip`, response = await fetchRetried(url);
  if (!response.ok) throw Error(`${url}: ${response.status}. CI publishes it with the module (.github/workflows/blender-wasm.yml)`);
  await installPackage(new Uint8Array(await response.arrayBuffer()), WEIGHTS, wanted);
  console.log(`${WEIGHTS}: ${wanted}`);
}

async function fetchDemos() {
  for (const { demo, dir, asset } of demoPackages()) {
    if (existsSync(join(dir, '.key')) && readFileSync(join(dir, '.key'), 'utf8') === asset) { console.log(`${dir} is ${asset}`); continue; }
    const url = `https://github.com/${REPO}/releases/download/${DEMO_RELEASE}/${asset}`;
    const response = await fetchRetried(url);
    if (!response.ok) throw Error(`${url}: ${response.status}. The ${demo} demo's package is published by tools/docs/upload-demo-package.mjs ${demo}`);
    await installPackage(new Uint8Array(await response.arrayBuffer()), dir, asset);
    console.log(`${dir}: ${asset}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'key') console.log(key());
  else if (process.argv[2] === 'weights') console.log(weightsRelease());
  else {
    await fetchModule(process.argv.includes('--force'));
    await fetchWeights();
    await fetchDemos();
  }
}
