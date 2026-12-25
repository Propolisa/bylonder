import { openBlend } from '@workbench/sdk';

// motion-tracking.blend, made in Blender by motion-tracking.py and opened with Blender's reader: the footage in
// footage/, tracked and solved, and a brass monkey standing on its table, seen by the camera the solve found.
export async function createScene() {
  const scene = new BABYLON.Scene(engine);
  await openBlend('motion-tracking.blend', scene);
  return scene;
}
