// The clipboard Blender's code reads and writes (tools/blender-port/wasm/ghost-window.cc): the browser's, whose text and
// image the page keeps as it last knew them, since the browser reads the clipboard only asynchronously (on focus and on
// paste).
import { provided } from '../port/wasm.js';
import { blenderModule } from '../bmesh/bmesh-wasm.js';

const { exports: x } = blenderModule;
const encoder = new TextEncoder(), decoder = new TextDecoder();
let bytes = new Uint8Array();
// The image: { data: RGBA from the top row, width, height }, or null.
let image = null;

export const clipboardText = () => decoder.decode(bytes);
export const setClipboardText = (text) => { bytes = encoder.encode(text); };
const canvasOf = (width, height) => Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
async function setClipboardImage(blob) {
  const bitmap = blob && (await createImageBitmap(blob)), ctx = bitmap && canvasOf(bitmap.width, bitmap.height);
  ctx?.drawImage(bitmap, 0, 0);
  image = ctx ? ctx.getImageData(0, 0, bitmap.width, bitmap.height) : null;
}
const isImage = (type) => type.startsWith('image/');
// Reads what the browser's clipboard holds, for a paste no paste event comes with (a menu's): it may ask for permission,
// and what the page last knew stays where it is refused.
export async function readClipboard() {
  try {
    const items = await navigator.clipboard.read(), typed = (of) => items.flatMap((item) => item.types.filter(of).map((type) => item.getType(type)))[0];
    setClipboardText((await (await typed((type) => type === 'text/plain'))?.text()) ?? '');
    await setClipboardImage(await typed(isImage));
  } catch { /* Refused, or the browser has no such call. */ }
}
// Read when the window comes back, only where the user already allowed it.
const refresh = async (event) => {
  if (event.target !== globalThis) return;
  const permission = await navigator.permissions?.query({ name: 'clipboard-read' }).catch(() => null);
  if (permission?.state === 'granted') await readClipboard();
};

provided.clipboard_text_length = () => bytes.length;
provided.clipboard_text_read = (pointer) => new Uint8Array(x.memory.buffer, pointer >>> 0, bytes.length).set(bytes);
// A clipboard holds the last copied: a text or an image.
provided.clipboard_text_write = (pointer, length) => {
  image = null;
  setClipboardText(decoder.decode(new Uint8Array(x.memory.buffer, pointer >>> 0, length).slice()));
  globalThis.navigator?.clipboard?.writeText?.(clipboardText()).catch(() => {});
};
provided.clipboard_image_width = () => image?.width ?? 0;
provided.clipboard_image_height = () => image?.height ?? 0;
provided.clipboard_image_read = (pointer) => new Uint8Array(x.memory.buffer, pointer >>> 0, image.data.length).set(image.data);
provided.clipboard_image_write = (pointer, width, height) => {
  setClipboardText('');
  image = { data: new Uint8ClampedArray(x.memory.buffer, pointer >>> 0, width * height * 4).slice(), width, height };
  if (!globalThis.navigator?.clipboard?.write) return;
  const ctx = canvasOf(width, height);
  ctx.putImageData(new ImageData(image.data, width, height), 0, 0);
  // Given as a promise, so the browser still counts it to the key or click that copied.
  navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise((done) => ctx.canvas.toBlob(done, 'image/png')) })]).catch(() => {});
};
globalThis.addEventListener?.('focus', refresh);
globalThis.document?.addEventListener('paste', (e) => {
  setClipboardText(e.clipboardData?.getData('text/plain') ?? clipboardText());
  const file = [...(e.clipboardData?.files ?? [])].find(({ type }) => isImage(type));
  setClipboardImage(file).catch(() => {});
}, true);
