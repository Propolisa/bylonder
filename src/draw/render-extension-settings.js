// The render extensions' settings as Blender's scene holds them (render-extension.js): their properties and panels
// in Properties > Render, and their values pulled into the Babylon scene drawing it.
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { defineAssignedProperties, idStruct, registerClass } from '../python/bpy_rna.js';
import { BABYLON_ENGINES, extensions } from './render-extension.js';

const kw = (keywords) => __kwargtrans__(keywords);
const types = () => globalThis.__py_modules['_bpy.types'];
const props = () => globalThis.__py_modules['_bpy.props'];

// Each extension's setting as Blender's scene (an ID pointer) holds it, for the Babylon scene drawing it.
export function pullRenderExtensions(scene, sce) {
  const struct = idStruct(sce);
  for (const extension of extensions) {
    extension.set(scene, struct[extension.id]?.use ?? true);
    extension.pull(scene, struct);
  }
}

// The extensions' properties and panels, once Blender's Python is loaded; `icon` is the Bylonder icon's icon_value.
export function registerRenderExtensions(icon) {
  for (const { id, label, description, detail } of extensions) {
    const Group = __class__(`BYLONDER_PG_${id.replace(/^bylonder_/, '')}`, [types().PropertyGroup], {
      __annotations__: { use: props().BoolProperty(kw({ name: label, description, default: true, options: new Set() })) },
    });
    registerClass(Group);
    types().Scene[id] = props().PointerProperty(kw({ type: Group, name: label, description }));
    registerClass(__class__(`RENDER_PT_${id}`, [types().Panel], {
      bl_label: label, bl_space_type: 'PROPERTIES', bl_region_type: 'WINDOW', bl_context: 'render',
      // Babylon's renderer's, as Blender's engines show their own panels (COMPAT_ENGINES): not Cycles'.
      poll(context) { return BABYLON_ENGINES.has(context.engine); },
      draw_header(context) {
        this.layout.prop(context.scene[id], 'use', kw({ text: '' }));
        this.layout.label(kw({ text: '', icon_value: icon }));
      },
      draw(context) {
        this.layout.active = context.scene[id].use;
        this.layout.label(kw({ text: detail, icon: 'INFO' }));
      },
    }));
  }
  defineAssignedProperties();
}
