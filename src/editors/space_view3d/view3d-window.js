// The 3D Views as areas of Blender's window (windowmanager/wm-window.js): their window regions are their canvases, their
// views Babylon's cameras, and their input runs Blender's keymaps and modal operators on Main, which the scene sync
// keeps equal to the scene: flushed before Blender's code runs, viewed after, with the selected meshes'
// geometry given to it while an operator runs, an undo step when one finishes, and the popups it opens drawn by the
// page. What Blender leaves unhandled goes to the page's keymaps (wm-event-system.js).
import { configureWindow, SPACE_VIEW3D, RGN_TYPE_WINDOW, RGN_TYPE_HEADER, RGN_TYPE_TOOL_HEADER, RGN_TYPE_UI, RGN_TYPE_HUD, RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER } from '../../windowmanager/wm-window.js';
import { regionView3D } from './view3d-project.js';
import { RV3D_CAMOB } from './navigation.js';
import { screenSettings, withContextArea } from '../screen/area-settings.js';
import { tagRedraw } from '../../draw/overlay-tool.js';
import { blenderWindow, layoutAreas, runWindow, watchLayout, watchRedraws, windowModal } from '../../windowmanager/wm-areas.js';

// The regions Blender draws in the page (view3d-regions.js), drawn again when its listeners tag them.
const REGIONS = [RGN_TYPE_HEADER, RGN_TYPE_TOOL_HEADER, RGN_TYPE_UI, RGN_TYPE_HUD, RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER];
const pageRect = (rect) => ({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });

//   views(): the 3D Views; context: the 3D View as the context area (wm-operators.js inArea); wake(): the views draw
//   again; acted(): an operator may have run.
export function createView3DWindow({ views, context, wake, acted }) {
  const window = blenderWindow();
  const areas = new Map();
  // A view's asset shelf draws again when Blender tags it (its asset list read, a hover); a view Blender tagged (its
  // operators' notifiers, a stroke's end) draws again, its camera following the view Blender's navigation left (smooth
  // view's steps come with the window's timers).
  const follow = (view, a) => {
    const rv3d = a.view3d;
    if (rv3d.persp === RV3D_CAMOB) return view.enterCameraView();
    view.leaveCameraView();
    view.nav.follow(rv3d);
  };
  // A new view's area. Its settings and its asset shelf, which Blender shows by its polls, are a new area's before the
  // page's first layout hides the regions it does not show.
  const create = () => {
    const a = window.area(SPACE_VIEW3D);
    a.regionsShown([RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER]);
    return Object.assign(a, { settle: screenSettings((fn) => a.inContext(RGN_TYPE_WINDOW, (C) => withContextArea(C, fn))) });
  };
  const redrawn = (redraw) => {
    for (const [view, a] of areas) {
      const tagged = redraw.filter(([p, type]) => p === a.pointer && REGIONS.includes(type)).map(([, type]) => type);
      if (tagged.length) view.regions?.draw(tagged);
      if (redraw.some(([p, type]) => p === a.pointer && type === RGN_TYPE_WINDOW)) { follow(view, a); wake(); }
    }
  };
  watchRedraws(redrawn);

  const NOWHERE = { x: 0, y: 0, width: 0, height: 0 };
  watchLayout(() => { for (const [view, a] of areas) if (views().includes(view)) area(view); else a.layout(NOWHERE, view.regions?.rects()); });

  // A view's area, laid out from the page (unless `layout` is false: as it last was).
  function area(view, layout = true) {
    configureWindow(window);
    if (!areas.has(view)) areas.set(view, create());
    else if (!layout) return areas.get(view);
    window.size = { width: innerWidth, height: innerHeight };
    const a = areas.get(view), rect = pageRect(view.canvas.getBoundingClientRect());
    a.layout(rect, { [RGN_TYPE_WINDOW]: rect, ...view.regions?.rects() });
    a.view3d = regionView3D(view);
    return a;
  }

  function run(fn, view, acting = true) {
    const ran = windowModal(), result = runWindow(fn, { area: context, acting, status: () => areas.get(view)?.status ?? '' });
    if (acting || ran || result.modal) tagRedraw();
    if ((acting || ran) && !result.modal) acted();
    return result;
  }

  function send(kind, data, strings, view) {
    layoutAreas();
    return run((w) => w.event(kind, data, strings), view, kind !== 'pointermove');
  }

  // An operator of the view's navigation gizmo, invoked as a gizmo invokes it on a left press at the pointer (modal
  // ones run in the window until the release): view3d.rotate, move, zoom, view_axis, view_persportho.
  function invoke(view, idname, props = {}, native = null) {
    if (native) send('pointermove', [native.clientX, native.clientY], {}, view);
    const a = area(view);
    return run((w) => w.invoke(a, idname, props), view);
  }

  return {
    takes: (native, view) => !!windowModal() || !!view,
    modalKeymap: () => (windowModal() ? window.modalKeymap() : null),
    // The operator it runs modally (transform.translate), or null.
    modalOperator: () => windowModal()?.idname ?? null,
    send,
    invoke,
    // A view's area, laid out from its elements (its header, tool header and sidebar are view.regions').
    area,
    // What a view's screen says of it (screen/dock.js) set in its space, which taken() reads, then its camera where that
    // puts it; nothing where the view stays on its screen.
    place(view, at, taken) {
      const a = area(view);
      if (!a.settle(at)) return;
      const rv3d = a.view3d;
      taken();
      view.nav.follow(rv3d);
      if (rv3d.persp === RV3D_CAMOB) view.enterCameraView();
      else view.leaveCameraView();
    },
  };
}
