// The overlay engine's pass over a view drawn through a film (Rendered, Material Preview, Solid's samples), in the
// order of Blender's draw manager: the render engine draws the scene without overlays through its film, the overlays
// then draw into a target of their own, multisampled as Blender anti-aliases its overlays, over the scene's depth
// (overlay_engine's framebuffers over the render engine's depth, copied into the target's own), and the viewport puts
// that target over the color-managed result (GPU_viewport's display shader with its overlay texture). A view without a
// film draws its overlays in the scene's own pass.
// Overlay meshes are the scene's meshes tagged metadata.overlay; they move to a camera layer of their own, which a view
// includes in its camera's layers unless its overlays draw in this pass.
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { createFullscreenPass } from './fullscreen-pass.js';
import { setRenderList } from '../overrides/babylon/render-list.js';
import { view_3d as theme } from '../editors/interface/userdef-default-theme.js';
import { BLEND_GLSL } from './overlay-blend.js';

const SCENE_LAYERS = 0x0fffffff;
export const OVERLAY_LAYER = 0x20000000;

// blender-port: intern/opencolorio/gpu_shader_display_fragment.glsl OCIO_main: the overlay is premultiplied, so the
// display-transformed render keeps 1 - its alpha. Its colors are shown as Blender's viewport shows them (overlay-blend.js),
// exactly where they are opaque or over the theme's background.
const MERGE_FRAGMENT = `precision highp float;
uniform sampler2D overlay_tx;
uniform vec4 region;
uniform vec3 back;
${BLEND_GLSL}
void main() {
  vec4 overlay = texelFetch(overlay_tx, clamp(ivec2(gl_FragCoord.xy), ivec2(region.xy), ivec2(region.zw)), 0);
  float kept = 1.0 - overlay.a;
  gl_FragColor = overlay.a > 0.0 ? vec4(shown(overlay.rgb + kept * back) - kept * shown(back), overlay.a) : overlay;
}`;

// The scene's depth into the overlay target's own (multisampled, so it cannot share the scene's).
const DEPTH_FRAGMENT = `precision highp float;
uniform highp sampler2D scene_depth;
uniform vec4 region;
void main() {
  gl_FragDepth = texelFetch(scene_depth, clamp(ivec2(gl_FragCoord.xy), ivec2(region.xy), ivec2(region.zw)), 0).r;
  gl_FragColor = vec4(0.0);
}`;
const SAMPLES = 4;

export function createOverlayPass(scene) {
  const engine = scene.getEngine(), pass = createFullscreenPass(engine);
  const target = new RenderTargetTexture('__overlays', pass.size, scene, {
    generateMipMaps: false, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
    generateDepthBuffer: true, doNotChangeAspectRatio: true, samples: Math.min(SAMPLES, engine.getCaps().maxMSAASamples ?? SAMPLES),
  });
  Object.assign(target, { renderParticles: false, renderSprites: false });
  const merge = pass.effect('overlayMerge', MERGE_FRAGMENT, ['back'], ['overlay_tx']);
  const copyDepth = pass.effect('overlayDepth', DEPTH_FRAGMENT, [], ['scene_depth']);
  let camera = null, film = null, sceneDepth = null;
  // Cleared, then the scene's depth, which the overlays test against.
  target.onClearObservable.add(() => {
    engine.clear(new Color4(0, 0, 0, 0), true, true, false);
    if (!sceneDepth || !copyDepth.effect.isReady()) return;
    engine.setDepthFunction(Constants.ALWAYS);
    // An internal texture (the scene target's depth), which setTexture does not take.
    pass.draw(copyDepth, camera, (effect) => effect._bindTexture('scene_depth', sceneDepth), true);
    engine.setDepthFunction(Constants.LEQUAL);
  });

  // Overlays draw in the film's display space, as they do in a view without a film.
  const drawOverlays = scene.onAfterDrawPhaseObservable.add(() => {
    if (!film || scene.activeCamera !== camera) return;
    const sceneTarget = film.target(), depth = sceneTarget?.depthStencilTexture;
    if (!depth || sceneTarget.width !== pass.size.width || sceneTarget.height !== pass.size.height) return;
    sceneDepth = depth;
    // The switch set as Babylon's ObjectRenderer sets it for a target of its own (disableImageProcessing), without its
    // setter: the setter marks every material's image processing dirty, twice a frame. The target's render pass keeps
    // defines of its own, which always see it off.
    const ip = scene.imageProcessingConfiguration, sceneLinear = ip.applyByPostProcess;
    ip._applyByPostProcess = false;
    setRenderList(target, scene.meshes.filter((mesh) => mesh.layerMask === OVERLAY_LAYER));
    // Blender draws the overlays of every sample with the view's own projection, the film's jitter only in the render.
    const rejitter = film.unjitter();
    target.render();
    rejitter();
    ip._applyByPostProcess = sceneLinear;
  });
  const mergeOverlays = scene.onAfterCameraRenderObservable.add((rendered) => {
    if (!film || rendered !== camera || !merge.effect.isReady()) return;
    engine.setAlphaMode(Constants.ALPHA_PREMULTIPLIED);
    pass.draw(merge, camera, (effect) => { effect.setTexture('overlay_tx', target); effect.setFloat3('back', ...theme.background.slice(0, 3)); });
    engine.setAlphaMode(Constants.ALPHA_DISABLE);
  });

  return {
    // Per view, right before it renders: its camera, and the film of its render engine when its overlays draw in this
    // pass (null: in the scene's pass). Returns what to call once the view has rendered.
    use(viewCamera, viewFilm) {
      for (const mesh of scene.meshes) if (mesh.metadata?.overlay && mesh.layerMask === SCENE_LAYERS) mesh.layerMask = OVERLAY_LAYER;
      const layers = viewCamera.layerMask;
      viewCamera.layerMask = viewFilm ? layers & ~OVERLAY_LAYER : layers | OVERLAY_LAYER;
      camera = viewCamera;
      film = viewFilm;
      if (film) pass.fit([target]);
      return () => { viewCamera.layerMask = layers; camera = film = null; };
    },
    // Whether the pass drawing now draws `viewCamera`'s overlays.
    drawsOverlays: (viewCamera) => engine.currentRenderPassId === (film && viewCamera === camera ? target.renderPassId : viewCamera.renderPassId),
    dispose() {
      scene.onAfterDrawPhaseObservable.remove(drawOverlays);
      scene.onAfterCameraRenderObservable.remove(mergeOverlays);
      target.dispose();
      for (const effect of [merge, copyDepth]) effect.dispose();
      pass.dispose();
    },
  };
}
