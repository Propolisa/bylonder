// Blender's Auto Save (wm_autosave_timer, wm_files.cc): while Preferences > Save & Load > Auto Save is on, the scene is
// written by Blender's writer every Timer (Minutes) and handed to the page, which keeps it in the place's recovery
// area (workspace/recovery.js). A modal operator running puts it off ten seconds, as Blender's timer does.
import { preferences } from './wm-userdef.js';

const DELAY = 10000;
export function startAutosave(world, write) {
  let last = Date.now();
  const autosave = () => {
    last = Date.now();
    write('autosave', world.mainSync.writeBlend('/autosave.blend'));
  };
  const tick = () => {
    const { use_auto_save_temporary_files: on, auto_save_time: minutes } = preferences().filepaths;
    if (!on) last = Date.now();
    else if (Date.now() - last >= minutes * 60000) {
      if (world.wm.modal) return setTimeout(tick, DELAY);
      autosave();
    }
    setTimeout(tick, 1000);
  };
  tick();
  // What the timer runs, and quit.blend (wm_exit_ex writes it as Blender quits; a page writes it as it is left).
  return { autosave, quit: () => write('quit', world.mainSync.writeBlend('/quit.blend')) };
}
