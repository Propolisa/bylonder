// The object modes Blender runs on Main without an editor of Bylonder's: Edit Mode of curves, texts, surfaces, armatures
// (blenkernel/main-sync.js keeps the armature equal on both sides), lattices, metaballs, Curves and Grease Pencil, Pose Mode,
// and the sculpt and paint modes. Their operators are Blender's own, as everywhere (windowmanager/blender-operators.js). A click
// and the box, circle and lasso selections are Blender's view3d operators, which pick bones by Blender's GPU selection
// (gpu-select.cc answers it from the bones the overlay draws, not yet from a metaball's elements); Bylonder's window
// manager runs the gestures, then their operator's exec. Transforms in these modes are Object Mode's, Blender's in Main.
import { registerOperator } from '../../windowmanager/wm-operators.js';
import { runBlenderOperator } from './object-operators.js';
import { OPERATOR_PASS_THROUGH } from '../../bmesh/bmesh-wasm.js';
import { contextStruct } from '../../python/bpy_rna.js';
import { contextMode } from '../../blenkernel/context.js';
import { objectType } from '../../makesrna/rna-bylonder.js';
import { CurveObject } from '../../blenkernel/curve/curve.js';
import { createGestureSelect } from '../space_view3d/view3d-gesture-select.js';

// The keymap of each mode, by context.mode (space_view3d.cc's view3d_main_region_init).
const KEYMAPS = { EDIT_CURVE: 'Curve', EDIT_TEXT: 'Font', EDIT_ARMATURE: 'Armature', EDIT_LATTICE: 'Lattice', EDIT_METABALL: 'Metaball', EDIT_SURFACE: 'Curve',
  EDIT_CURVES: 'Curves', EDIT_GREASE_PENCIL: 'Grease Pencil Edit Mode',
  POSE: 'Pose', PARTICLE: 'Particle', SCULPT: 'Sculpt', SCULPT_CURVES: 'Sculpt Curves', PAINT_WEIGHT: 'Weight Paint', PAINT_VERTEX: 'Vertex Paint', PAINT_TEXTURE: 'Image Paint',
  PAINT_GREASE_PENCIL: 'Grease Pencil Draw Mode', SCULPT_GREASE_PENCIL: 'Grease Pencil Sculpt Mode', WEIGHT_GREASE_PENCIL: 'Grease Pencil Weight Paint',
  VERTEX_GREASE_PENCIL: 'Grease Pencil Vertex Paint' };
const OWN_KEYMAPS = [...new Set(Object.values(KEYMAPS))];
// Object.mode of them, one of which a workspace asks for.
const OBJECT_MODES = ['EDIT', 'POSE', 'PARTICLE_EDIT', 'SCULPT', 'SCULPT_CURVES', 'WEIGHT_PAINT', 'VERTEX_PAINT', 'TEXTURE_PAINT',
  'PAINT_GREASE_PENCIL', 'SCULPT_GREASE_PENCIL', 'WEIGHT_GREASE_PENCIL', 'VERTEX_GREASE_PENCIL'];

//   sync: the scene's (createMainSync); selection; options: runBlenderOperator's host (transaction, notify, keying,
//   commit, wm, pointer, view).
export function createMainModes({ sync, selection, options }) {
  // context.mode while the active object is in one of these, else null.
  const current = () => { const node = selection.active, mode = node ? contextMode(objectType(node), node.metadata?.wbMode) : null; return KEYMAPS[mode] ? mode : null; };
  registerOperator('poselib.create_pose_asset', {
    reason: 'Saves into the Current File, which the project keeps: there is no User Library on disk for its default (get_user_library_ref_for_save)',
    poll: () => { sync.flush(); return sync.blender.poll('poselib.create_pose_asset'); },
    run: (props, event) => runBlenderOperator(sync, 'poselib.create_pose_asset', { asset_library_reference: 'LOCAL', ...props }, { ...options, event }),
  });
  // In the 3D View that stands in for the page's (BlenderMain.view), whose shading nothing draws.
  const withXray = () => { contextStruct(sync.blender.C).space_data.shading.show_xray = true; };
  for (const idname of ['particle.brush_edit', 'particle.select_linked_pick']) registerOperator(idname, {
    reason: 'Runs as with X-Ray on: the module has no depth to find the strands in front by',
    poll: (props, event) => !!event?.view && current() === 'PARTICLE',
    run: (props, event) => runBlenderOperator(sync, idname, props, { ...options, event, inView: withXray }),
  });
  return {
    // Object.mode of the active object while it is one of these, else null.
    mode: () => (current() ? selection.active.metadata.wbMode : null),
    get contextMode() { return current(); },
    // Selected and total control points of a curve in Edit Mode, which Blender's status bar leaves at 0; else null.
    get stats() {
      if (current() !== 'EDIT_CURVE') return null;
      const { splines } = new CurveObject('CURVE', '', sync.objectOf(selection.active), sync.blender).splines, points = splines.flatMap((s) => s.bezier_points ?? s.points);
      return { verts: [points.filter((p) => p.select ?? p.select_control_point).length, points.length] };
    },
    // Whether a keymap of Blender's runs now: Object Mode's outside these modes, a mode's own in it.
    keymapActive: (name) => (name === 'Object Mode' ? !current() : OWN_KEYMAPS.includes(name) ? KEYMAPS[current()] === name : true),
    keymaps: OWN_KEYMAPS,
    modes: OBJECT_MODES,
    // view3d.select: Blender's, from the event.
    selectOperator: (event, props) =>
      (runBlenderOperator(sync, 'view3d.select', props, { ...options, event }) & OPERATOR_PASS_THROUGH ? 'PASS_THROUGH' : 'FINISHED'),
    ...createGestureSelect(() => sync, () => options),
  };
}
