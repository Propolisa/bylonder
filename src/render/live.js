// Render Image and Render Animation in the live scene, as Blender renders from its own Main, while the views and the
// render loop wait and the gizmos and overlays draw nothing (Blender locks its interface the same way). What a render
// changes is put back when it is disposed.
//   world(): the built world; engine; views(): the 3D Viewports' views (editors/space_view3d/views.js); overlays (viewport-ui.js);
//   gizmos(on): whether the editor's gizmos draw; loop(): the render loop's function; restored(): the views' shading, applied again
import { installVirtualClock } from './clock.js';
import { createFrameRenderer } from './frames.js';

export function createLiveRender({ world: built, engine, views: viewsOf, overlays, gizmos, loop, restored }) {
  // The views and the render loop wait until the function returned runs, which puts back the frame and the camera.
  function hold() {
    const { world, scene, animation } = built(), views = viewsOf();
    const kept = { frame: animation.time.state.frameCurrent, camera: scene.activeCamera };
    animation.time.pause();
    engine.stopRenderLoop(loop());
    views.hold(true);
    return () => {
      // Main too where the time did not move: simulations that were catching up moved Main alone, and markers its camera.
      if (animation.time.frame === kept.frame) world.mainSync?.frameChanged(kept.frame);
      animation.time.configure({ frameCurrent: kept.frame }, { record: false });
      scene.activeCamera = kept.camera;
      views.hold(false);
      restored();
      engine.runRenderLoop(loop());
    };
  }
  const resize = (width, height) => { if (engine.getRenderWidth() !== width || engine.getRenderHeight() !== height) engine.setSize(width, height); };
  const frameRenderer = (clock) => createFrameRenderer({ world: built, engine: () => engine, canvas: engine.getRenderingCanvas(), resize, clock });

  // The viewport's world draws its frames on the engine's canvas at the output size, through the scene camera in Rendered
  // shading and with render visibility, on the virtual clock.
  async function open(size) {
    const { world } = built(), release = hold();
    gizmos(false);
    overlays.setEnabled(false, { overlays: false });
    world.collections.useRenderVisibility(true);
    const clock = installVirtualClock(globalThis, { frames: false }), frames = frameRenderer(clock);
    const dispose = () => {
      world.compositor.cancelFinalFrame();
      clock.uninstall();
      world.collections.useRenderVisibility(false);
      gizmos(true);
      release();
    };
    try {
      resize(size.width, size.height);
      const camera = await frames.useCamera();
      world.workbench.setShading(camera, null);
      // A file's compositor composites final frames on the CPU (frames.js), its views on the GPU.
      world.beforeViewRender({ rendered: true, compositor: world.compositor.finalOnGPU });
      return { label: 'Camera ' + camera.name, warnings: [], dispose,
        renderFrame: (frame, progress) => frames.renderFrame({ frame, ...size, quality: 'final', progress }) };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  // The scene at one frame after another in Main, for a render engine of Blender's (Cycles): what the project's code
  // moves or changes at a frame is written there. On the virtual clock only while a frame is made, as the engine's job
  // is timed by the page's own; the project's own render loops run with a frame then, not on the page's clock between two.
  function follow() {
    const { world } = built(), release = hold(), loops = [...engine._activeRenderLoops];
    engine.stopRenderLoop();
    let clock = null;
    const frames = frameRenderer({ set: (ms) => clock.set(ms) });
    return {
      async advance(frame, progress) {
        clock = installVirtualClock(globalThis, { frames: false, seed: frame });
        try { await frames.advance(frame, progress, loops); } finally { clock.uninstall(); }
        world.mainSync.sceneChanged();
      },
      dispose() {
        release();
        for (const run of loops) engine.runRenderLoop(run);
      },
    };
  }
  return { open, follow };
}
