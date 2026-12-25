// Colors as the color widgets show them: the scene's linear values in the display's, and hue and saturation with
// a value or a lightness.
const GAMMA = 2.2;
const clamp = (value) => Math.min(1, Math.max(0, value));
export const toDisplay = (color, gamma = false) => color.slice(0, 3).map((c) => (gamma ? clamp(c) : clamp(c) ** (1 / GAMMA)));
export const toScene = (color, gamma = false) => color.map((c) => (gamma ? c : c ** GAMMA));
export const css = (display, alpha = 1) => `rgb(${display.map((c) => Math.round(c * 255)).join(" ")} / ${clamp(alpha)})`;
// Blender's color cursors: the color at it (interface_widgets.cc hsv_cursor), ringed as strongly as shows on this value,
// and the value slider's (draw_but_HSV_v), a box between black lines.
export const cursorStyle = (color, value) => ({ background: css(color),
  boxShadow: `inset 0 0 0 1px ${css([1, 1, 1], Math.min(1.2 - value, 0.8))}, 0 0 0 0.5px ${css([0, 0, 0], value / 2)}` });
export const sliderCursorStyle = (value) => ({ background: css([value, value, value]),
  boxShadow: `inset 0 0 0 1px ${css([1, 1, 1])}, 0 1px ${css([0, 0, 0])}, 0 -1px ${css([0, 0, 0])}` });

function rgbToHsv([r, g, b], hue = 0) {
  const v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  if (!d) return { h: hue, s: 0, v };
  const h = v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s: d / v, v };
}
function hsvToRgb({ h, s, v }) {
  const channel = (n) => { const k = (n + h * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [channel(5), channel(3), channel(1)];
}
function rgbToHsl(rgb, hue) {
  const { h, v, s } = rgbToHsv(rgb, hue), l = v * (1 - s / 2), room = Math.min(l, 1 - l);
  return { h, s: room > 0 ? Math.min(1, (v - l) / room) : 0, l };
}
function hslToRgb({ h, s, l }) {
  const v = l + s * Math.min(l, 1 - l);
  return hsvToRgb({ h, s: v ? 2 * (1 - l / v) : 0, v });
}
// The two a color picker shows (Preferences > Interface > Color Picker Type): from and to red, green and blue, the name
// of its third part, `vivid`, where that part shows the hues in full, and whether it `hides` them at a value.
export const HSV = { from: rgbToHsv, to: hsvToRgb, third: "v", vivid: 1, hides: (v) => v === 0 };
export const HSL = { from: rgbToHsl, to: hslToRgb, third: "l", vivid: 0.5, hides: (l) => l === 0 || l === 1 };
