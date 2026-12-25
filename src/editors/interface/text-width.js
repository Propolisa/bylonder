// Sizes Blender's layout starts from. Text as Blender measures it (BLF_width): each glyph advances whole device pixels, as FreeType's light hinting rounds
// them (blf_glyph_load), without kerning. The browser's fonts give the advances.
let measurer;
const measure = () => (measurer ??= globalThis.OffscreenCanvas ? new OffscreenCanvas(1, 1).getContext('2d') : null);
export const fontFamily = () => (globalThis.document && getComputedStyle(document.documentElement).getPropertyValue('--bl-font-family').trim()) || 'sans-serif';

// A text's width, ascent and descent in a CSS font as the browser draws it; without a canvas (Node) a fixed share of the
// size per character.
export function textMetrics(text, size, font, share = 0.55) {
  const ctx = measure();
  if (!ctx) return { width: text.length * size * share, ascent: size * 0.73, descent: size * 0.21 };
  ctx.font = font;
  const m = ctx.measureText(text);
  return { width: m.width, ascent: m.fontBoundingBoxAscent ?? size * 0.73, descent: m.fontBoundingBoxDescent ?? size * 0.21 };
}

// FreeType keeps an advance in 64ths of a pixel (26.6) before it rounds it.
const wholePixels = (width) => Math.round(Math.round(width * 64) / 64);
const advances = new Map();
globalThis.document?.fonts?.addEventListener('loadingdone', () => advances.clear());
function advance(char, size) {
  const ratio = globalThis.devicePixelRatio ?? 1, key = `${char}${size * ratio}`;
  if (!advances.has(key)) advances.set(key, wholePixels(textMetrics(char, size, `${size}px ${fontFamily()}`).width * ratio) / ratio);
  return advances.get(key);
}
export const textWidth = (text, size) => (measure() ? [...text].reduce((width, char) => width + advance(char, size), 0) : textMetrics(text, size).width);

// A header's region in the page: its bar's height, which Blender clips the buttons to, and its element with the margin
// at its ends, which Blender's layout leaves itself (UI_HEADER_OFFSET, 0.4 of a unit).
export function headerRect(element) {
  const { top, height } = (element.closest('.dock-heading,.bl-area-bar') ?? element).getBoundingClientRect();
  const { left, width } = element.getBoundingClientRect(), offset = 0.4 * parseFloat(getComputedStyle(element).getPropertyValue('--bl-row'));
  return { x: left - offset, y: top, width: width && width + 2 * offset, height };
}

// An element's text in a box of Blender's width for it, once the font is there; in ems, so the interface's scale keeps it.
const UI_SIZE = 11;
export function fitText(element) {
  element.classList.add('bl-fit-text');
  document.fonts?.load(`${UI_SIZE}px ${fontFamily()}`).then(() => { element.style.width = `${textWidth(element.textContent, UI_SIZE) / UI_SIZE}em`; });
  return element;
}
