// Shares a process
// The editor's choices reach an exported page only through the IR (scripts/shared-settings.mjs): the modules the page
// shares with the editor read Blender's settings through shader-host.js setting(), each one the IR's writer carries.
import assert from 'node:assert/strict';
import { sharedSettings } from '../scripts/shared-settings.mjs';

const { files, problems } = sharedSettings();
assert.ok(files.includes('src/nodes/blender/shader-blocks.js') && files.includes('src/draw/world-nodes.js'), 'the shader blocks and the world view are shared');
assert.deepEqual(problems, [], 'no shared module reads a setting the IR does not carry');
console.log(`Shared settings: ${files.length} shared modules read Blender's settings through the IR only`);
