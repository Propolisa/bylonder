import { openBlend } from '@workbench/sdk';

// video-sequencer.blend, made in Blender by video-sequencer.py and opened with Blender's reader: a title of 4 seconds
// edited in Blender's own Video Sequencer from a color, a picture, a cross between them and a text.
export async function createScene() {
  const scene = new BABYLON.Scene(engine);
  await openBlend('video-sequencer.blend', scene);
  return scene;
}
