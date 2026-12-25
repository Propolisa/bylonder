// How Blender's viewport puts its overlays, the view's background among them, over the picture: in linear light, shown by a
// power of 1 / 2.2 where the page's canvases blend sRGB colors as they are.
// blender-port: gpu_shader_display_transform_frag.glsl OCIO_ProcessColor (do_overlay_merge).
export const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toDisplay = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
/** A theme color as the viewport shows it. */
export const shown = ([r, g, b, a = 1]) => [...[r, g, b].map((v) => linear(v) ** (1 / 2.2)), a];
export const BLEND_GLSL = `
vec3 linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 display(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 shown(vec3 c) { return pow(linear(c), vec3(1.0 / 2.2)); }`;

/** Solid shading's grays, and the 3D View's background. */
export const SOLID = [0.44, 0.56], BACKGROUND = [0.2, 0.28];
/** The color and alpha that, blended as sRGB, come closest to a theme color's in linear light over a range of grays, by its two ends. */
export function asDisplayed([r, g, b, alpha], [low, high]) {
  const over = [low, high].map((gray) => [r, g, b].map((v) => toDisplay(linear(gray) * (1 - alpha) + linear(v) * alpha)));
  const kept = over[1].reduce((sum, v, i) => sum + v - over[0][i], 0) / (3 * (high - low));
  return [...over[0].map((v, i) => Math.min(1, Math.max(0, (v + over[1][i] - kept * (low + high)) / (2 * (1 - kept))))), 1 - kept];
}
