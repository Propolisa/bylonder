// EEVEE Parity's settings as Blender's scene holds them (eevee-parity.js): the property and its panel in
// Properties > Render, and the values pulled into the Babylon scene drawing it.
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { defineAssignedProperties, idStruct, registerClass } from '../python/bpy_rna.js';
import { Constants } from '@babylonjs/core';
import { eeveeParityChanged, setEeveeLightShapes, setEeveeParity, setEeveeTraceRoughness } from './eevee-parity.js';
import { setShadowReceiverOffset, shadowReceiverOffset } from '../overrides/babylon/shadow-receiver-offset.js';
import { setTranslucency, translucency } from './translucency.js';
import { BABYLON_ENGINES } from './render-extension.js';

// The settings of Blender's scene (an ID pointer) for the Babylon scene drawing it.
export function pullEeveeParity(scene, sce) {
  const settings = idStruct(sce).bylonder_render;
  setEeveeParity(scene, settings?.use_eevee_parity ?? true);
  setEeveeLightShapes(scene, settings?.use_eevee_light_shapes ?? true);
  setEeveeTraceRoughness(scene, settings?.use_eevee_trace_roughness ?? true);
  const shadowOffset = (settings?.use_eevee_parity ?? true) && (settings?.use_eevee_shadow_offset ?? true);
  const translucent = settings?.use_eevee_translucency ?? false;
  if (shadowReceiverOffset(scene) === shadowOffset && translucency(scene) === translucent) return;
  setShadowReceiverOffset(scene, shadowOffset);
  setTranslucency(scene, translucent);
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  eeveeParityChanged.notifyObservers(scene);
}

const LIGHT_SHAPES_DESCRIPTION = 'Light glossy surfaces by the shape of each sun, point and spot light, as EEVEE does, so a rough '
  + 'surface seen at a grazing angle darkens as in EEVEE. Off lights them toward the center of the light, as Babylon does';
const TRACE_ROUGHNESS_DESCRIPTION = 'Give surfaces rougher than the Raytracing Max Roughness their reflection from the world, as EEVEE does, '
  + 'so a rough surface does not mirror what is on screen. Off traces every reflective surface on screen, as Babylon does';
const SHADOW_OFFSET_DESCRIPTION = 'Look up each surface\'s shadow from a point just off it, as EEVEE does, so no light leaks where surfaces meet '
  + 'and a face lit from behind keeps no shadow of itself. Off moves no caster or receiver, as Babylon does';
const TRANSLUCENCY_DESCRIPTION = 'Pass light through a Translucent BSDF and a subsurface surface from behind, as EEVEE does, over the thickness '
  + 'its material models, or the sun\'s shadow finds with Thickness From Shadow. Off lights them only from the front, as Babylon does';
export const EEVEE_PARITY_DESCRIPTION = 'Draw as EEVEE does with Bylonder\'s extensions of Babylon: each glossy lobe lit on its own, an orthographic '
  + 'view\'s direction, and subsurface scattering over targets each view writes. Off draws only what Babylon does out of the box, as an export does';

const kw = (keywords) => __kwargtrans__(keywords);
const types = () => globalThis.__py_modules['_bpy.types'];
const props = () => globalThis.__py_modules['_bpy.props'];

// The property and its panel, once Blender's Python is loaded; `icon` is the Bylonder icon's icon_value.
export function registerEeveeParityTypes(icon) {
  const Group = __class__('BYLONDER_PG_scene_render', [types().PropertyGroup], {
    __annotations__: {
      use_eevee_parity: props().BoolProperty(kw({ name: 'EEVEE Parity', description: EEVEE_PARITY_DESCRIPTION, default: true, options: new Set() })),
      use_eevee_light_shapes: props().BoolProperty(kw({ name: 'Light Shapes', description: LIGHT_SHAPES_DESCRIPTION, default: true, options: new Set() })),
      use_eevee_trace_roughness: props().BoolProperty(kw({ name: 'Rough Reflections', description: TRACE_ROUGHNESS_DESCRIPTION, default: true, options: new Set() })),
      use_eevee_shadow_offset: props().BoolProperty(kw({ name: 'Shadow Offset', description: SHADOW_OFFSET_DESCRIPTION, default: true, options: new Set() })),
      use_eevee_translucency: props().BoolProperty(kw({ name: 'Translucency', description: TRANSLUCENCY_DESCRIPTION, default: false, options: new Set() })),
    },
  });
  registerClass(Group);
  types().Scene.bylonder_render = props().PointerProperty(kw({ type: Group, name: 'Bylonder Render', description: "Bylonder's render settings of the scene" }));
  defineAssignedProperties();
  registerClass(__class__('RENDER_PT_bylonder_eevee_parity', [types().Panel], {
    bl_label: 'EEVEE Parity', bl_space_type: 'PROPERTIES', bl_region_type: 'WINDOW', bl_context: 'render',
    // Babylon's renderer's, as Blender's engines show their own panels (COMPAT_ENGINES): not Cycles'.
    poll(context) { return BABYLON_ENGINES.has(context.engine); },
    draw_header(context) { this.layout.label(kw({ text: '', icon_value: icon })); },
    draw(context) {
      const { layout } = this;
      layout.use_property_split = true;
      layout.use_property_decorate = false;
      layout.prop(context.scene.bylonder_render, 'use_eevee_parity', kw({ text: 'Materials as EEVEE' }));
      const shapes = layout.row();
      shapes.active = context.scene.bylonder_render.use_eevee_parity;
      shapes.prop(context.scene.bylonder_render, 'use_eevee_light_shapes', kw({ text: 'Light Shapes' }));
      shapes.prop(context.scene.bylonder_render, 'use_eevee_trace_roughness', kw({ text: 'Rough Reflections' }));
      shapes.prop(context.scene.bylonder_render, 'use_eevee_shadow_offset', kw({ text: 'Shadow Offset' }));
      shapes.prop(context.scene.bylonder_render, 'use_eevee_translucency', kw({ text: 'Translucency' }));
      layout.label(kw({ text: context.scene.bylonder_render.use_eevee_parity ? 'Lobes, view direction and subsurface scattering as EEVEE' : 'Plain Babylon PBR', icon: 'INFO' }));
    },
  }));
}
