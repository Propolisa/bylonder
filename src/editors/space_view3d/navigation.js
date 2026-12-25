import { Camera, Quaternion, Vector3 } from "@babylonjs/core";
import { toBabylon } from "./view3d-project.js";
// The 3D View's lens: View3D.lens 50 mm on the 36 mm viewport sensor at the viewport's zoom of 2
// (CAMERA_PARAM_ZOOM_INIT_PERSP), as the tangent of half its angle, fitted to the longer side.
export const LENS_HALF_TAN = (36 / 2 / 50) * 2;
// RegionView3D.persp and RegionView3D.view (DNA_view3d_types.h, RV3D_VIEW_*).
export const RV3D_ORTHO = 0, RV3D_PERSP = 1, RV3D_CAMOB = 2;
const VIEW_NAMES = ["User", "Front", "Back", "Left", "Right", "Top", "Bottom"];
// An orthographic camera's bounds for a view of the given aspect, halfHeight up from its center.
export const fitOrtho = (camera, halfHeight, aspect) =>
  Object.assign(camera, { orthoTop: halfHeight, orthoBottom: -halfHeight, orthoLeft: -halfHeight * aspect, orthoRight: halfHeight * aspect });
// The editor camera of one 3D Viewport, placed where the view's RegionView3D says. Blender's navigation operators
// (view3d.rotate, move, zoom, dolly, view_axis, view_all, view_selected, view_persportho, and the trackpad's) change
// the RegionView3D in the module, with the Preferences' navigation settings; the camera follows it (`follow`).
// onSync(): the view's label needs updating.
export function createNavigation({ camera, engine, onSync = () => {} }) {
  let viewName = "User", last = null, given = false;
  const updateBounds = () => {
    if (camera.mode === Camera.ORTHOGRAPHIC_CAMERA) fitOrtho(camera, camera.radius * Math.tan(camera.fov / 2), engine.getAspectRatio(camera));
  };
  const sync = () => {
    updateBounds();
    onSync();
  };
  return {
    sync,
    updateBounds,
    get viewName() { return viewName; },
    // The camera placed by the page, in a view of this name. Blender takes it with the next layout, but keeps the axis
    // its own navigation last set.
    placed(name) {
      viewName = name;
      last = null;
      given = true;
      sync();
    },
    // The camera at view3d_viewmatrix_set's view of the RegionView3D (ofs, viewquat, dist, persp, view in Blender's
    // axes): looking at -ofs from dist away, along and up the inverse view rotation.
    follow(rv3d) {
      const values = [...rv3d.ofs, ...rv3d.viewquat, rv3d.dist, rv3d.persp, rv3d.view];
      if (last && values.every((v, i) => Math.abs(v - last[i]) < 1e-6)) return;
      last = values;
      const [w, x, y, z] = rv3d.viewquat, inverse = new Quaternion(-x, -y, -z, w);
      const target = new Vector3(-rv3d.ofs[0], -rv3d.ofs[1], -rv3d.ofs[2]);
      const back = new Vector3(0, 0, 1).applyRotationQuaternion(inverse), up = new Vector3(0, 1, 0).applyRotationQuaternion(inverse);
      const placed = given && camera.getViewMatrix(true).clone();
      camera.upVector = toBabylon(up.asArray());
      camera.setTarget(toBabylon(target.asArray()));
      camera.setPosition(toBabylon(target.add(back.scale(rv3d.dist)).asArray()));
      if (rv3d.persp !== RV3D_CAMOB) camera.mode = rv3d.persp === RV3D_ORTHO ? Camera.ORTHOGRAPHIC_CAMERA : Camera.PERSPECTIVE_CAMERA;
      if (!placed || !placed.equalsWithEpsilon(camera.getViewMatrix(true), 1e-3)) viewName = VIEW_NAMES[rv3d.view] ?? "User";
      given = false;
      sync();
    },
  };
}
