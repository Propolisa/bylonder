// The box, lasso and circle selections of the modes Blender runs on Main: Bylonder's window manager runs the gesture
// (wm-gesture-*.js), then the operator's exec applies it in the view, as the gesture's modal does (gesture_box_apply,
// gesture_lasso_apply, gesture_circle_apply), in region pixels.
import { startGestureBox } from '../../windowmanager/wm-gesture-box.js';
import { dragStart } from '../../windowmanager/wm-event-system.js';
import { regionView3D, viewProjection } from './view3d-project.js';

//   sync(): the scene's (createMainSync); host(): runBlenderOperator's options (transaction, wm); inView(): what the
//   view needs before the operator runs (X-ray picking in Edit Mode).
export function createGestureSelect(sync, host, inView = () => {}) {
  function apply(view, idname, props, lasso = null) {
    const region = viewProjection(view), main = sync();
    host().transaction(() => main.run(() => {
      main.blender.view = regionView3D(view);
      inView();
      if (lasso) main.blender.lassoPath = lasso.map((p) => region.toBlenderRegion(p).map(Math.round));
      main.blender.run(idname, props);
    }, { meshes: main.selected() }));
  }
  return {
    // view3d.select_box: a box gesture, begun at a drag's press or (from B) at the next press.
    selectBox(event, { mode = 'SET' }) {
      const view = event.view, dragged = /mouse$/.test(event.type);
      startGestureBox(host().wm(), { begin: dragged ? dragStart(event) : null, mode, select: (rect, m) => {
        const region = viewProjection(view), [xmin, ymax] = region.toBlenderRegion([rect.xmin, rect.ymin]), [xmax, ymin] = region.toBlenderRegion([rect.xmax, rect.ymax]);
        apply(view, 'view3d.select_box', { xmin, xmax, ymin, ymax, mode: mode === 'SET' || mode === 'ADD' ? m : mode, wait_for_input: false });
      } });
    },
    // view3d.select_lasso's path and view3d.select_circle's circle, in client pixels.
    selectLasso: (view, path, mode) => apply(view, 'view3d.select_lasso', { mode }, path),
    selectCircle(view, center, radius, mode) {
      const [x, y] = viewProjection(view).toBlenderRegion(center);
      apply(view, 'view3d.select_circle', { x, y, radius, mode, wait_for_input: false });
    },
  };
}
