// Saves what File > New gives in the reference Blender (npm run tools), General and each application template's file, into
// the app, and writes their workspaces to src/editors/screen/screens.json (editors/screen/file-workspaces.js): each with
// its object mode and its screen's areas. Blender's own code and the templates' scripts set defaults the files Blender
// ships lack, as File > New opens them.
//   node scripts/blender-screens.mjs [--saved]
// --saved: from the files saved before.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { referenceBlender } from '../tests/blender-reference.js';
import { blenderMain } from '../src/bmesh/bmesh-wasm.js';
import '../src/python/bpy_interface.js';
import { fileWorkspaces } from '../src/editors/screen/file-workspaces.js';

const OUT = 'src/editors/screen/screens.json';
const TEMPLATES = ['General', '2D_Animation', 'Sculpting', 'Storyboarding', 'VFX', 'Video_Editing'];
const startup = (name) => (name === '2D_Animation' ? 'examples/2d-animation/startup.blend' : `src/workspace/startup/${name}.blend`);
if (!process.argv.includes('--saved')) {
  const blender = referenceBlender();
  if (!blender) throw Error('Blender not found: run npm run tools once to install it');
  const save = (name) => `bpy.ops.wm.read_factory_settings(app_template='${name === 'General' ? '' : name}'); bpy.ops.wm.save_as_mainfile(filepath=r'${resolve(startup(name))}', compress=True)`;
  // Blender keeps the file it saves over beside it.
  for (const name of TEMPLATES) rmSync(startup(name), { force: true });
  execFileSync(blender, ['-b', '--factory-startup', '--python-expr', `import bpy\n${TEMPLATES.map(save).join('\n')}`]);
}

const main = blenderMain(), line = (value) => JSON.stringify(value);
const screens = TEMPLATES.map((template) => {
  const bytes = new Uint8Array(readFileSync(startup(template)));
  main.readBlend(bytes);
  const workspaces = fileWorkspaces(main, bytes).workspaces.map(({ areas, ...workspace }) =>
    `    {${line(workspace).slice(1, -1)},"areas":[\n${areas.map((area) => `      ${line(area)}`).join(',\n')}\n    ]}`);
  return `  ${line(template)}: [\n${workspaces.join(',\n')}\n  ]`;
});
writeFileSync(OUT, `{\n${screens.join(',\n')}\n}\n`);
