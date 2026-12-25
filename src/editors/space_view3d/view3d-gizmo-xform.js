// The transform gizmos of the Move, Rotate, Scale, Scale Cage, Transform and Shear tools in the modes Blender runs on Main
// (VIEW3D_GGT_xform_gizmo, _cage and _shear): Blender's own, set up, drawn and picked in the module
// (tools/blender-port/wasm/view3d-gizmos.cc) in the view as the page shows it; a drag on one runs the operator it names.
import { registerGizmoGroupType } from '../../windowmanager/wm-gizmo-map.js';
import { css } from '../../draw/overlay-tool.js';
import { blenderEvent } from './view3d-modal.js';
import { regionView3D } from './view3d-project.js';
import { WM_DRAG_THRESHOLD_MOUSE } from '../../windowmanager/wm-event-system.js';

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
// such a mode, `run(idname, props, event)` runs an operator from an event, `wm` is the window manager a press waits in.
export function registerXformGizmos({ blender, active, run, wm }) {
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
      // Generic Gizmo Maybe Drag: a press waits for the drag that runs the gizmo's operator, or for its release.
      handle(press, id) {
        if (press.type !== 'leftmouse' || press.value !== 'PRESS') return false;
        const remove = wm.addModal({
          keymap: (e) => { if (e.type === 'leftmouse' || e.type === 'esc') remove(); return true; },
          mousemove(e) {
            if (Math.hypot(e.x - press.x, e.y - press.y) < WM_DRAG_THRESHOLD_MOUSE) return;
            remove();
            const drag = { ...press, value: 'CLICK_DRAG', x: e.x, y: e.y, clientX: e.x, clientY: e.y, press };
            const found = inView(press.view).gizmoOperator(group, id, blenderEvent(press.view, drag));
            if (found) run(found.operator, found.properties, drag);
          },
          cancel: () => remove(),
        });
        return true;
      },
      draw: (ctx, region, highlight) => drawShapes(ctx, inView(region.view).drawGizmos(group, highlight ?? -1), region.rect.height),
    });
  }
}
