// The transform gizmos of the Move, Rotate, Scale, Scale Cage, Transform and Shear tools in the modes Blender runs on Main
// (VIEW3D_GGT_xform_gizmo, _cage and _shear): Blender's own, set up, drawn and picked in the module
// (tools/blender-port/wasm/view3d-gizmos.cc) in the view as the page shows it; a drag on one runs the operator it names.
import { registerGizmoGroupType } from '../../windowmanager/wm-gizmo-map.js';
import { css } from '../../draw/overlay-tool.js';
import { blenderEvent } from './view3d-modal.js';
import { regionView3D } from './view3d-project.js';
import { binding } from '../../windowmanager/keyconfig.js';

const GROUPS = ['VIEW3D_GGT_xform_gizmo', 'VIEW3D_GGT_xform_cage', 'VIEW3D_GGT_xform_shear'];

// A recording's shapes (region-draw.cc), in pixels from the region's bottom left. Triangles all turn one way, so that a
// solid's front and back fill together, as one shape of its color.
function drawShapes(ctx, shapes, height) {
  for (const { op, points: p, color, width } of shapes) {
    const at = (i) => [p[i], height - p[i + 1]];
    ctx.beginPath();
    if (op === 'tris') {
      for (let i = 0; i < p.length; i += 6) {
        const turned = (p[i + 2] - p[i]) * (p[i + 5] - p[i + 1]) < (p[i + 4] - p[i]) * (p[i + 3] - p[i + 1]);
        ctx.moveTo(...at(i));
        for (const corner of turned ? [4, 2] : [2, 4]) ctx.lineTo(...at(i + corner));
      }
      ctx.fillStyle = css(color);
      ctx.fill();
      continue;
    }
    for (let i = 0; i < p.length; i += 4) {
      ctx.moveTo(...at(i));
      ctx.lineTo(...at(i + 2));
    }
    ctx.lineCap = 'round';
    ctx.lineWidth = width;
    ctx.strokeStyle = css(color);
    ctx.stroke();
  }
}

// `blender()` is the Main the mode runs on (bmesh-wasm.js), `active(group)` whether the active tool shows the group in
// such a mode, `run(idname, props, event)` runs an operator from an event, `modal()` whether one runs modally in the view
// of Blender's main context, which drawing the gizmos of another view would take from it.
export function registerXformGizmos({ blender, active, run, modal }) {
  const inView = (view) => Object.assign(blender(), { view: regionView3D(view) });
  for (const group of GROUPS) {
    registerGizmoGroupType(group, {
      poll: () => active(group),
      test_select(event) {
        if (!event.view) return null;
        const { x, y } = blenderEvent(event.view, event), id = inView(event.view).pickGizmo(group, x, y);
        return id < 0 ? null : id;
      },
      grabs: true,
      // What starts it is Blender's keymap's to say (the Preferences' Activate Gizmo): a drag, so that a click goes on to
      // what is under it, or the press.
      handle(event, id) {
        if (binding(['Generic Gizmo Maybe Drag'], event)?.[0] !== 'gizmogroup.gizmo_tweak') return false;
        const found = inView(event.view).gizmoOperator(group, id, blenderEvent(event.view, event));
        if (found) run(found.operator, found.properties, event);
        return !!found;
      },
      draw(ctx, region, highlight) {
        if (!modal()) drawShapes(ctx, inView(region.view).drawGizmos(group, highlight ?? -1), region.rect.height);
      },
    });
  }
}
