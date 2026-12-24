// The object modes Blender runs on Main without an editor of Bylonder's: an armature's Edit and Pose Modes
// (blenkernel/main-sync.js keeps the armature equal on both sides) and a mesh's Particle Edit, Sculpt and Weight Paint
// Modes. Their operators are Blender's own, as everywhere (windowmanager/blender-operators.js). A click and the box, circle and lasso selections are
// Blender's view3d operators, which pick bones by Blender's GPU selection (gpu-select.cc answers it from the bones the
// overlay draws); Bylonder's window manager runs the gestures, then their operator's exec. Transforms in these modes are Object Mode's, Blender's in Main.
import { registerOperator } from '../../windowmanager/wm-operators.js';
import { runBlenderOperator } from './object-operators.js';
import { OPERATOR_PASS_THROUGH } from '../../bmesh/bmesh-wasm.js';
import { contextStruct } from '../../python/bpy_rna.js';
import { createGestureSelect } from '../space_view3d/view3d-gesture-select.js';

// Each mode's context mode (CTX_data_mode_enum) and keymap; Edit Mode is Main's for armatures and Grease Pencil only.
const MODES = { EDIT: { context: 'EDIT_ARMATURE', keymap: 'Armature' }, POSE: { context: 'POSE', keymap: 'Pose' }, PARTICLE_EDIT: { context: 'PARTICLE', keymap: 'Particle' },
  SCULPT: { context: 'SCULPT', keymap: 'Sculpt' }, WEIGHT_PAINT: { context: 'PAINT_WEIGHT', keymap: 'Weight Paint' },
  VERTEX_PAINT: { context: 'PAINT_VERTEX', keymap: 'Vertex Paint' }, TEXTURE_PAINT: { context: 'PAINT_TEXTURE', keymap: 'Image Paint' },
  PAINT_GREASE_PENCIL: { context: 'PAINT_GREASE_PENCIL', keymap: 'Grease Pencil Draw Mode' },
  SCULPT_GREASE_PENCIL: { context: 'SCULPT_GREASE_PENCIL', keymap: 'Grease Pencil Sculpt Mode' },
  WEIGHT_GREASE_PENCIL: { context: 'WEIGHT_GREASE_PENCIL', keymap: 'Grease Pencil Weight Paint' },
  VERTEX_GREASE_PENCIL: { context: 'VERTEX_GREASE_PENCIL', keymap: 'Grease Pencil Vertex Paint' } };
const GREASE_PENCIL_EDIT = { context: 'EDIT_GREASE_PENCIL', keymap: 'Grease Pencil Edit Mode' };
const KEYMAPS = [...Object.values(MODES), GREASE_PENCIL_EDIT].map((m) => m.keymap);

//   sync: the scene's (createMainSync); selection; options: runBlenderOperator's host (transaction, notify, keying,
//   commit, wm, pointer, view).
export function createMainModes({ sync, selection, options }) {
  const active = () => selection.active;
  // The active object's mode while it is one of these, else null.
  const greasePencil = () => active()?.metadata?.wbType === 'GREASEPENCIL';
  const mode = () => { const node = active(), m = node?.metadata?.wbMode; return MODES[m] && (m !== 'EDIT' || node.metadata.wbCreation?.armature || greasePencil()) ? m : null; };
  const modeOf = () => (mode() === 'EDIT' && greasePencil() ? GREASE_PENCIL_EDIT : MODES[mode()]);
  registerOperator('poselib.create_pose_asset', {
    reason: 'Saves into the Current File, which the project keeps: there is no User Library on disk for its default (get_user_library_ref_for_save)',
    poll: () => { sync.flush(); return sync.blender.poll('poselib.create_pose_asset'); },
    run: (props, event) => runBlenderOperator(sync, 'poselib.create_pose_asset', { asset_library_reference: 'LOCAL', ...props }, { ...options, event }),
  });
  // In the 3D View that stands in for the page's (BlenderMain.view), whose shading nothing draws.
  const withXray = () => { contextStruct(sync.blender.C).space_data.shading.show_xray = true; };
  for (const idname of ['particle.brush_edit', 'particle.select_linked_pick']) registerOperator(idname, {
    reason: 'Runs as with X-Ray on: the module has no depth to find the strands in front by',
    poll: (props, event) => !!event?.view && mode() === 'PARTICLE_EDIT',
    run: (props, event) => runBlenderOperator(sync, idname, props, { ...options, event, inView: withXray }),
  });
  return {
    mode,
    get contextMode() { return modeOf()?.context ?? null; },
    // Whether a keymap of Blender's runs now: Object Mode's outside these modes, a mode's own in it.
    keymapActive: (name) => (name === 'Object Mode' ? !mode() : KEYMAPS.includes(name) ? modeOf()?.keymap === name : true),
    keymaps: KEYMAPS,
    modes: Object.keys(MODES),
    // view3d.select: Blender's, from the event.
    selectOperator: (event, props) =>
      (runBlenderOperator(sync, 'view3d.select', props, { ...options, event }) & OPERATOR_PASS_THROUGH ? 'PASS_THROUGH' : 'FINISHED'),
    ...createGestureSelect(() => sync, () => options),
  };
}
