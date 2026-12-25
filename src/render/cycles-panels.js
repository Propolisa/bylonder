// blender-port: cycles/ui.py get_panels and register: Cycles shows Blender's panels the Blender render engine shows, but
// those it replaces with its own. Its add-on runs in Blender's Python, which does not see Bylonder's panels. The list
// leaves out its names Blender 5.2 no longer has (DATA_PT_falloff_curve, MATERIAL_PT_context_material).
import { panels } from '../python/bpy_interface.js';
import { __class__, __kwargtrans__ as kw } from '../bl_py/org.transcrypt.__runtime__.js';
import { adoptType, registerClass } from '../python/bpy_rna.js';

const REPLACED = new Set(['DATA_PT_camera_dof', 'DATA_PT_light', 'DATA_PT_preview', 'DATA_PT_spot', 'MATERIAL_PT_preview',
  'NODE_DATA_PT_light', 'NODE_DATA_PT_spot', 'OBJECT_PT_visibility', 'VIEWLAYER_PT_filter', 'VIEWLAYER_PT_layer_passes',
  'RENDER_PT_post_processing', 'RENDER_PT_simplify']);

export function showBlenderPanels() {
  for (const [name, panel] of Object.entries(panels)) {
    const engines = panel.COMPAT_ENGINES;
    if (engines?.includes('BLENDER_RENDER') && !REPLACED.has(name) && !engines.includes('CYCLES')) engines.add('CYCLES');
  }
}

// blender-port: cycles/properties.py CyclesPreferences, for the Preferences' Cycles Render Devices: registered until
// Cycles loads and its add-on registers its own, whose draw_impl (in the module's CPython) it then stands in for in the
// page's Python. The one GPU device in a page is WebGPU's (cycles-webgpu/device.js), so of draw_impl's rows it draws the
// Compute Device Type and the devices of that type.
export function registerCyclesPreferences() {
  const { AddonPreferences } = globalThis.__py_modules['_bpy.types'], { EnumProperty } = globalThis.__py_modules['_bpy.props'];
  const types = [['NONE', 'None', 'Do not use compute device', 'NONE', 0], ...(globalThis.navigator?.gpu ? [['WEBGPU', 'WebGPU', "Use the browser's WebGPU for GPU acceleration", 'NONE', 7]] : [])];
  const cls = __class__('CyclesPreferences', [AddonPreferences], {
    bl_idname: 'cycles',
    __annotations__: { compute_device_type: EnumProperty(kw({ name: 'Compute Device Type', description: 'Device to use for computation (rendering with Cycles)', items: types, default: types.at(-1)[0] })) },
    draw_impl(layout) {
      const type = this.compute_device_type;
      layout.row().prop(this, 'compute_device_type', kw({ expand: true }));
      if (type === 'NONE' || !this.devices) return;
      const box = layout.row().box(), devices = [...this.devices].filter((device) => device.type === type);
      if (!devices.length) box.label(kw({ text: 'No compatible GPUs found for Cycles', icon: 'INFO' }));
      for (const device of devices) box.prop(device, 'use', kw({ text: device.name }));
    },
    draw() { this.draw_impl(this.layout); },
  });
  registerClass(cls);
  adoptType('CyclesPreferences', cls);
}
