// Blender blends its overlays over the view in linear light, the page's canvases as displayed: the color and alpha that
// come closest to a theme color's over a range of grays, by its two ends.
/** Solid shading's grays, and the 3D View's background. */
export const SOLID = [0.44, 0.56], BACKGROUND = [0.2, 0.28];
const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), toDisplay = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
export function asDisplayed([r, g, b, alpha], [low, high]) {
  const over = [low, high].map((gray) => [r, g, b].map((v) => toDisplay(toLinear(gray) * (1 - alpha) + toLinear(v) * alpha)));
  const kept = over[1].reduce((sum, v, i) => sum + v - over[0][i], 0) / (3 * (high - low));
  return [...over[0].map((v, i) => Math.min(1, Math.max(0, (v + over[1][i] - kept * (low + high)) / (2 * (1 - kept))))), 1 - kept];
}
