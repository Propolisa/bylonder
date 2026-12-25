// The Text Editor (SPACE_TEXT): Blender's own (editors/screen/blender-area.js) over Main's Texts, which are the
// project's text files (blenkernel/text-files.js). Blender's text operators edit, draw and run them (Run Script is
// BPY_run_text in the module's CPython); the page starts Python before a script runs and keeps the project's entry point.
import { mountBlenderArea } from '../screen/blender-area.js';
import { blenderMain } from '../../bmesh/bmesh-wasm.js';
import { startPython, pythonRan } from '../../python/python.js';
import { registerOperators, contextArea } from '../../windowmanager/wm-operators.js';
import { report } from '../../windowmanager/wm-reports.js';
import { blenderOnly } from '../../windowmanager/blender-only.js';
import { blendData } from '../../python/bpy_rna.js';
import { activeSpace } from '../screen/editor-types.js';

// The project's entry point, which the Text Editor shows first, but in Blender Only, and cannot unlink.
const ENTRY = 'index.js';

export function mountTextEditor(section, { header, place, files, context, beforeRun = () => {}, afterRun = () => {} }) {
  const editor = { beforeRun, afterRun, context };
  const area = mountBlenderArea(section, { uiType: 'TEXT_EDITOR', header, place, finished: () => files.flush(), context: { textEditor: editor } });
  editor.area = { space: 'TEXT_EDITOR' };
  editor.space = () => activeSpace(area.area.pointer);
  editor.refresh = area.refresh;
  // A script runs in this area's context, as Blender runs it in the Text Editor's.
  editor.inContext = area.inContext;
  editor.dispose = area.dispose;
  const texts = blendData().texts;
  if (!blenderOnly()) editor.space().text = texts.get(ENTRY) ?? texts[0] ?? null;
  area.refresh();
  return editor;
}

const editor = () => contextArea()?.textEditor ?? null;
const text = () => editor()?.space().text ?? null;

// Run Script: Blender's own (text_run_script, BPY_run_text) once Python has started, in the Text Editor's context.
async function runScript(e) {
  await startPython();
  e.beforeRun();
  e.inContext(() => blenderMain().invoke('text.run_script', {}, {}));
  pythonRan();
  e.afterRun();
  e.refresh();
}

registerOperators({
  'text.run_script': { reason: 'Starts Python first', poll: () => !!text(), run: () => { runScript(editor()); } },
  'text.unlink': {
    reason: "The project's entry point cannot be deleted",
    supports: () => text()?.name === ENTRY,
    run: () => { report('ERROR', `${ENTRY} is the project's entry point and cannot be deleted`); return 'CANCELLED'; },
  },
});
