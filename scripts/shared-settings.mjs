// The editor's choices reach an exported page only through the IR: the modules both run (an exported page's node
// materials, src/io_scene_babylon/polyfill/node-materials.js, and what it imports) read Blender's settings with
// shader-host.js `setting(owner, path)`, never from flags editor code sets on Babylon objects. Fails when a shared module
// reads a setting controls-export.js SYNCED does not mark `drawn` (which the IR's writer carries), or a `blender…` property of a Babylon
// object that is not the blocks' own state, made from the tree alike in the editor and on the page.
// usage: node scripts/shared-settings.mjs
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DRAWN_SETTINGS } from '../src/io_scene_babylon/controls-export.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = 'src/io_scene_babylon/polyfill/node-materials.js';
// State the blocks make from the tree as they build, on both sides (shader-blocks.js), and a copy's original.
const BUILDER_STATE = new Set(['blenderDithered', 'blenderNoSurface', 'blenderSubsurfaceRadius', 'blenderViewTargets', 'blenderVolume', 'blenderWorld', 'blenderTree',
  'blenderGeometry', 'blenderCopyOf', 'blenderValue', 'blenderAttribute',
  // A package's material entry (node-material-export.js), data of the export rather than a Babylon object.
  'blenderGraph', 'blenderHost', 'blenderVolumeOutput',
  // The editor's debug views of a material (Connect to Output), an overlay a page never shows.
  'blenderDebugView', 'blenderDebugViews', 'blenderDebugOutputs', 'blenderDebugTerm']);
const IMPORT = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\s*['"](\.[^'"]+)['"]/g;

/** The shared modules (src paths), and the problems found in them. */
export function sharedSettings() {
  const files = new Set(), problems = [], declared = new Set(Object.values(DRAWN_SETTINGS).flat());
  const visit = (file) => {
    if (files.has(file) || !file.endsWith('.js')) return;
    files.add(file);
    const code = readFileSync(file, 'utf8');
    for (const [, a, b] of code.matchAll(IMPORT)) visit(resolve(dirname(file), a ?? b));
    const where = relative(root, file).replaceAll('\\', '/');
    for (const [, path] of code.matchAll(/\bsetting\([^,()]+(?:\([^()]*\))?[^,()]*,\s*'([^']+)'\)/g)) {
      if (!declared.has(path)) problems.push(`${where}: reads setting '${path}', which controls-export.js SYNCED does not mark drawn`);
    }
    // A shader's name in Babylon's store is not a flag.
    for (const [, flag] of code.matchAll(/(?<!ShadersStore)\.\b(blender[A-Z]\w*)\b(?!\s*\()/g)) {
      if (!BUILDER_STATE.has(flag)) problems.push(`${where}: reads ${flag} from a Babylon object; read Blender's settings with setting()`);
    }
  };
  visit(resolve(root, ENTRY));
  return { files: [...files].map((f) => relative(root, f).replaceAll('\\', '/')), problems: [...new Set(problems)] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { files, problems } = sharedSettings();
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`${files.length} shared modules read Blender's settings through the IR only`);
}
