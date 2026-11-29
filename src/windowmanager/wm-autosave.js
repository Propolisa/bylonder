// Blender's Auto Save (wm_autosave_timer, wm_autosave_write in wm_files.cc), timed for the browser: while Preferences >
// Save & Load > Auto Save is on, the scene is written once edits have paused for Bylonder's Idle Delay and no modal
// operator runs, or after Blender's Timer (Minutes) at the latest while edits go on. The page keeps it in the place's
// recovery area (workspace/recovery.js), never in the user's file.
import { preferences } from './wm-userdef.js';

const RETRY = 1000;

// idleDelay(): seconds; write(kind, bytes): the page keeps the file.
export function startAutosave(world, write, idleDelay) {
  let firstEdit = 0, lastEdit = 0, timer = 0;
  // The scene's .blend as a save writes it.
  const blend = () => {
    world.mainSync.flush();
    return world.mainSync.projectBlend();
  };
  const autosave = () => {
    clearTimeout(timer);
    firstEdit = 0;
    write('autosave', blend());
  };
  const check = () => {
    clearTimeout(timer);
    const { use_auto_save_temporary_files: on, auto_save_time: minutes } = preferences().filepaths;
    if (!on || !firstEdit) return;
    const now = performance.now(), due = Math.min(lastEdit + idleDelay() * 1000, firstEdit + minutes * 60000);
    if (now < due) timer = setTimeout(check, due - now);
    else if (world.wm.modal) timer = setTimeout(check, RETRY);
    else autosave();
  };
  return {
    // An edit of the scene: the next autosave waits for edits to pause.
    changed() {
      lastEdit = performance.now();
      firstEdit ||= lastEdit;
      check();
    },
    autosave,
    // quit.blend, which wm_exit_ex writes as Blender quits; a page writes it as it is left.
    quit: () => write('quit', blend()),
  };
}
