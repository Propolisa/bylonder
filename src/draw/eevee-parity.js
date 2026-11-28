// EEVEE Parity, a Bylonder render setting of the Scene (Properties > Render, its panel marked with the Bylonder icon),
// docs/eevee-parity.md. On (the default): Bylonder's extensions of Babylon that draw as EEVEE does: a material lights
// each reflection lobe on its own and takes an orthographic view's direction, and a view's pass writes EEVEE's surface
// data to targets of its own (view-targets.js) for the screen passes that read them (subsurface.js). Off: only what
// Babylon does out of the box, the look and cost of an export loaded anywhere: lobes merged as Babylon's PBR, Babylon's
// eye direction, no targets and no extra shader outputs, a scattering surface diffuse of its color. Switching rebuilds
// the materials and makes or drops the targets. Saved in the .blend as `scene.bylonder_render.use_eevee_parity`, a
// custom property desktop Blender keeps.
import { Constants, Observable } from '@babylonjs/core';
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { defineAssignedProperties, idStruct, registerClass } from '../python/bpy_rna.js';
import { BABYLON_ENGINES } from './render-extension.js';

const parity = new WeakMap();
// Told with the Babylon scene whose setting changed: its node materials build again.
export const eeveeParityChanged = new Observable();
export const eeveeParity = (scene) => parity.get(scene) ?? true;
export function setEeveeParity(scene, value) {
  if (eeveeParity(scene) === value) return;
  parity.set(scene, value);
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  eeveeParityChanged.notifyObservers(scene);
}
// Light Shapes, under EEVEE Parity: lights' specular integrated over their shapes as EEVEE's (blenkernel/light/light-ltc.js).
const lightShapes = new WeakMap();
export const eeveeLightShapes = (scene) => eeveeParity(scene) && (lightShapes.get(scene) ?? true);
function setEeveeLightShapes(scene, value) {
  if ((lightShapes.get(scene) ?? true) === value) return;
  lightShapes.set(scene, value);
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  eeveeParityChanged.notifyObservers(scene);
}
// The settings of Blender's scene (an ID pointer) for the Babylon scene drawing it.
export function pullEeveeParity(scene, sce) {
  const settings = idStruct(sce).bylonder_render;
  setEeveeParity(scene, settings?.use_eevee_parity ?? true);
  setEeveeLightShapes(scene, settings?.use_eevee_light_shapes ?? true);
}

const LIGHT_SHAPES_DESCRIPTION = 'Light glossy surfaces by the shape of each sun, point and spot light, as EEVEE does, so a rough '
  + 'surface seen at a grazing angle darkens as in EEVEE. Off lights them toward the center of the light, as Babylon does';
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
      layout.label(kw({ text: context.scene.bylonder_render.use_eevee_parity ? 'Lobes, view direction and subsurface scattering as EEVEE' : 'Plain Babylon PBR', icon: 'INFO' }));
    },
  }));
}
