// Babylon's way to hide a mesh alone: isVisible, which leaves its children drawn, as Blender hides an object (setEnabled
// would hide them too). Each reason (its collections, H) hides it until none is left; then its own isVisible comes back.
const hiding = new WeakMap();

export function hideMesh(mesh, reason, hide) {
  const entry = hiding.get(mesh);
  if (hide && !entry) {
    hiding.set(mesh, { visible: mesh.isVisible, reasons: new Set([reason]) });
    mesh.isVisible = false;
  } else if (hide) entry.reasons.add(reason);
  else if (entry?.reasons.delete(reason) && !entry.reasons.size) {
    hiding.delete(mesh);
    mesh.isVisible = entry.visible;
  }
}
// Whether a reason hides the mesh: what else sets its isVisible (Display As) leaves it alone meanwhile.
export const meshHidden = (mesh) => hiding.has(mesh);

// An object hidden from camera rays (Ray Visibility > Camera off) is left out of the cameras of views drawn as EEVEE
// draws (Material Preview, Rendered) through a layer of its own, which no camera's layer mask holds; Babylon's shadow
// maps draw their own lists, so it still casts shadows, as EEVEE's shadow rays see it. Solid views show it, as Blender's.
const CAMERA_HIDDEN = 0x40000000;
const fromCamera = new Map();
export function hideFromCamera(mesh, hide) {
  if (hide === fromCamera.has(mesh)) return;
  if (!hide) {
    mesh.layerMask = fromCamera.get(mesh);
    fromCamera.delete(mesh);
    return;
  }
  fromCamera.set(mesh, mesh.layerMask);
  mesh.onDisposeObservable.addOnce(() => fromCamera.delete(mesh));
}
// Per view: whether it draws as EEVEE does.
export function setCameraRays(eevee) {
  for (const [mesh, layers] of fromCamera) mesh.layerMask = eevee ? CAMERA_HIDDEN : layers;
}
