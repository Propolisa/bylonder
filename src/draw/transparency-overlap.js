// EEVEE's Transparency Overlap (Material > Settings, Blender's Show Backface before it): off, a Blended surface draws its
// depth first, as EEVEE's forward pipeline adds a prepass for it (eevee_pipeline.cc material_add), so only its nearest
// layer shows. Babylon's own depth prepass (needDepthPrePass) is that.
import { setting } from '../io_scene_babylon/runtime/shader-host.js';

/** A Material's Transparency Overlap or Render Method, which may have changed: its depth prepass follows. */
export function transparencyOverlapChanged(material) {
  material.needDepthPrePass = setting(material, 'surface_render_method') === 'BLENDED' && setting(material, 'use_transparency_overlap') === false;
}
