// The 3D View's shadings a package ships (export-options.js SHADINGS) as the IR's `shading:<TYPE>` entities (docs/ir.md),
// each with the View3DShading values of Main's 3D View, the largest of the screen, and the studio light's image it lights
// with as a file of the package.
import { contextStruct } from '../python/bpy_rna.js';
import { studioImage, studioLightURL } from '../blenkernel/scene/world.js';

// View3DShading's values a shading reads, with their defaults (DNA_view3d_defaults.h) for a screen without a 3D View.
const DEFAULTS = { studio_light: 'forest.exr', studiolight_rotate_z: 0, studiolight_intensity: 1, studiolight_background_alpha: 0,
  studiolight_background_blur: 0.5, use_scene_world: false, use_scene_lights: false, use_scene_world_render: true, use_scene_lights_render: true };
// Whether a shading lights with the studio light rather than the scene's world.
export const studioLit = ({ type, use_scene_world, use_scene_world_render }) => !(type === 'RENDERED' ? use_scene_world_render : use_scene_world);
const safe = (fn) => { try { return fn(); } catch { return undefined; } };

// The shading of the screen's largest 3D View.
function mainShading() {
  const views = safe(() => [...contextStruct().screen.areas].filter((area) => area.type === 'VIEW_3D')) ?? [];
  return views.sort((a, b) => b.width * b.height - a.width * a.height)[0]?.spaces.active.shading ?? null;
}

// The shading's values; its studio light is Material Preview's only while the view shows it (RNA's studio_light follows
// the view's type), else the default.
function shadingValues(shading) {
  const values = Object.fromEntries(Object.entries(DEFAULTS).map(([name, fallback]) => [name, safe(() => shading?.[name]) ?? fallback]));
  if (!studioLightURL(values.studio_light)) values.studio_light = DEFAULTS.studio_light;
  return values;
}

// Whether a shading shows the scene as it is: its world and its lights.
export const sceneShown = (shading) => !studioLit(shading) && (shading.type === 'RENDERED' ? shading.use_scene_lights_render : shading.use_scene_lights);
const fileOf = ({ studio_light }) => `studiolights/${studio_light.replace(/\.\w+$/, '')}.hdr`;

/** The shipped shadings' entities by key, of the scene's ID `id`; one lit by the studio light names its file. */
export function shadingEntities(shadings, id) {
  const values = shadingValues(mainShading());
  return Object.fromEntries(Object.keys(shadings).filter((type) => shadings[type]).map((type) => {
    const inputs = { type, ...values };
    return [`${id}/shading/${type}`, { type: `shading:${type}`, id, inputs: { ...inputs, ...(studioLit(inputs) && { file: fileOf(inputs) }) }, outputs: {} }];
  }));
}

// A studio light's pixels (RGBA floats, rows bottom first, as Blender reads them) as a Radiance .hdr of flat RGBE
// scanlines, which Babylon's HDRCubeTexture reads (its EXR reader has no DWA compression, which Blender's lights use).
function radiance({ width, height, data }) {
  const header = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`);
  const out = new Uint8Array(header.length + width * height * 4);
  out.set(header);
  for (let y = 0, o = header.length; y < height; y++) for (let x = 0; x < width; x++, o += 4) {
    const i = ((height - 1 - y) * width + x) * 4, max = Math.max(data[i], data[i + 1], data[i + 2]);
    if (!(max > 1e-32)) continue;
    const exponent = Math.floor(Math.log2(max)) + 1, scale = 256 / 2 ** exponent;
    out.set([data[i] * scale, data[i + 1] * scale, data[i + 2] * scale].map((v) => Math.min(255, Math.floor(v))).concat(exponent + 128), o);
  }
  return out;
}

/** The studio lights' files the IR's shadings name, by package path. */
export async function studioLightFiles(ir) {
  const named = Object.values(ir.entities).filter((e) => e.type.startsWith('shading:') && e.inputs.file);
  return Object.fromEntries(await Promise.all([...new Set(named.map((e) => e.inputs.studio_light))]
    .map(async (name) => [fileOf({ studio_light: name }), radiance(await studioImage(studioLightURL(name))())])));
}
