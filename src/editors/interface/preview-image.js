// Icons with an image in the interface: previews Blender loaded, and those the page renders, as Blender draws a preview icon (ui_id_icon_get), template_preview's preview or a
// studio light's icon: an image the preview renderer (editors/render/render-preview.js) draws, an ID's at the size it
// is shown, in device pixels, updated as new ones arrive. Without a renderer (no GPU) nothing is drawn in its place.
// What an icon shows: { preview: an ID's RNA pointer }, { studiolight: a studio light's icon id } or { pixels: an icon with
// pixels of its own (a preview saved in a file, a thumbnail), [icon, big, version] }.
//   h(PreviewImage, { source, icon })   the image filling its box (an icon's, or a panel preview's)
//   previewIconElement(source)           the same for a DOM menu row, an <img> that updates while it is in the page
//   iconSource(button)                   what a laid out button's icon shows (ui-tree.js), else its icon's name
import { defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { putPixels } from './svg-context.js';

const { exports: x, withArrays } = blenderModule;

let renderer = null;
export const setPreviewRenderer = (value) => { renderer = value; };

export const iconSource = (b) => (b.icon_pixels ? { pixels: b.icon_pixels } : b.icon_id ? { preview: b.icon_id } : b.icon_studiolight ? { studiolight: b.icon_studiolight } : b.icon);
export const isRendered = (icon) => !!(icon?.pixels || icon?.preview || icon?.studiolight);

const pixels = (size) => Math.ceil(size * (globalThis.devicePixelRatio || 1));
// Each icon's image by size, until its pixels change (the version).
const loaded = new Map();
function loadedImage([icon, big, version]) {
  const key = `${icon} ${big}`, last = loaded.get(key);
  if (last?.version === version) return last.url;
  const url = withArrays([new Int32Array(2)], ([p]) => {
    const pixels = x.icon_pixels(icon, big, p), size = new Int32Array(x.memory.buffer, p >>> 0, 2).slice();
    return pixels ? putPixels(document.createElement('canvas'), new Uint8Array(x.memory.buffer, pixels >>> 0, size[0] * size[1] * 4).slice(), size).toDataURL() : null;
  });
  loaded.set(key, { version, url });
  return url;
}
function imageOf(source, icon, element) {
  if (source.pixels) return loadedImage(source.pixels);
  if (source.studiolight) return renderer?.studioLightIcon(source.studiolight) ?? null;
  const { width, height } = element.getBoundingClientRect();
  return width && height ? renderer?.request({ pointer: source.preview, icon, width: pixels(width), height: pixels(height) }) ?? null : null;
}

export const PreviewImage = defineComponent({
  name: 'PreviewImage',
  props: { source: Object, icon: Boolean },
  setup(props) {
    const box = ref(null), url = ref(null);
    const update = () => { if (box.value) url.value = imageOf(props.source, props.icon, box.value); };
    let observer = null, unsubscribe = null;
    onMounted(() => {
      observer = new ResizeObserver(update);
      observer.observe(box.value);
      unsubscribe = renderer?.subscribe(update);
      update();
    });
    onBeforeUnmount(() => { observer?.disconnect(); unsubscribe?.(); });
    return () => {
      // Asked again whenever its view draws, so an ID shown again after an edit is drawn anew.
      queueMicrotask(update);
      return h('span', { ref: box, class: ['bl-preview-image block', props.icon ? 'bl-icon blank' : 'size-full'] },
        url.value ? h('img', { src: url.value, alt: '', draggable: false, class: 'block size-full' }) : null);
    };
  },
});

export function previewIconElement(source) {
  const img = Object.assign(document.createElement('img'), { className: 'bl-icon blank bl-icon-image', alt: '' });
  const update = () => {
    if (!img.isConnected) return;
    const url = imageOf(source, true, img);
    if (url && img.src !== url) img.src = url;
  };
  const unsubscribe = renderer?.subscribe(() => (img.isConnected ? update() : unsubscribe?.()));
  // Once the menu has placed it.
  const placed = (tries) => (img.isConnected ? update() : tries && requestAnimationFrame(() => placed(tries - 1)));
  requestAnimationFrame(() => placed(10));
  return img;
}
