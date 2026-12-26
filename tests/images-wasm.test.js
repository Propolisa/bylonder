// Shares a process
// Image files read by Blender's own readers in the module (tools/blender-reference/image-fixtures.py): JPEG through
// libjpeg-turbo, OpenEXR (each compression) through OpenEXR and the others through OpenImageIO open with image.open as
// in Blender and give Blender's pixels, color space and settings.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BlenderMain, datafiles } from '../src/bmesh/bmesh-wasm.js';
import { files } from '../src/port/wasm.js';
import { blendData, pointerStruct, setContextPointer, structFind } from '../src/python/bpy_rna.js';
import { Window, RGN_TYPE_WINDOW, SPACE_IMAGE } from '../src/windowmanager/wm-window.js';
import { clipboardText, setClipboardText } from '../src/windowmanager/wm-clipboard.js';


const dir = new URL('./fixtures/images/', import.meta.url);
const expected = JSON.parse(await readFile(new URL('images.json', dir), 'utf8'));
await import('../src/python/bpy_interface.js');
const main = new BlenderMain();
setContextPointer(main.C);

for (const [name, want] of Object.entries(expected)) {
  files.set(`/images/${name}`, new Uint8Array(await readFile(new URL(name, dir))));
  assert.equal(main.run('image.open', { filepath: `/images/${name}` }).status, 4, `${name} opens`);
  const image = blendData().images.get(name);
  assert.deepEqual([...image.size], want.size, `${name}: its size is Blender's`);
  assert.deepEqual({ is_float: image.is_float, colorspace: image.colorspace_settings.name, file_format: image.file_format },
    { is_float: want.is_float, colorspace: want.colorspace, file_format: want.file_format }, `${name}: its settings are Blender's`);
  const pixels = [...image.pixels];
  const error = Math.max(...pixels.map((v, i) => Math.abs(v - want.pixels[i])));
  // OpenColorIO's CPU processor rounds differently without SIMD (16 bit files become scene linear through it).
  assert.ok(error < 5e-5, `${name}: its pixels are Blender's within ${error}`);
}

// A damaged file opens without a picture, as Blender shows it, and the module goes on: a JPEG of a kind libjpeg refuses and
// a PNG cut short, whose readers jump back out of their libraries (wasm/setjmp.cc).
const DAMAGED = { 'ramp.jpg': (bytes) => bytes.with(bytes.findIndex((v, i) => bytes[i - 1] === 0xff && v >= 0xc0 && v <= 0xc2), 0xc3), 'ramp.png': (bytes) => bytes.slice(0, 40) };
for (const [name, damage] of Object.entries(DAMAGED)) {
  files.set(`/images/damaged-${name}`, damage(files.get(`/images/${name}`)));
  main.run('image.open', { filepath: `/images/damaged-${name}` });
  assert.deepEqual([...blendData().images.get(`damaged-${name}`).size], [0, 0], `${name}, damaged, has no picture`);
}

// Image > New's Color Grid: its labels are drawn by Blender's own font code (checker_board_text), black in white outlines
// over each cell's color.
await datafiles;
assert.equal(main.run('image.new', { name: 'Grid', width: 256, height: 256, generated_type: 'COLOR_GRID' }).status, 4);
const grid = [...blendData().images.get('Grid').pixels], cell = Array.from({ length: 128 * 128 }, (_, i) => grid.slice((Math.floor(i / 128) * 256 + (i % 128)) * 4, (Math.floor(i / 128) * 256 + (i % 128)) * 4 + 3));
assert.ok(cell.some((c) => c.every((v) => v < 0.02)) && cell.some((c) => c.every((v) => v > 0.98)), 'a color grid has its labels');

// Blender's writers: a generated image saved in each lossless format (with its resolution and the format's settings as
// metadata, the PNG text chunks among them) opens again with the same pixels; OpenEXR from a float image, whose
// scene linear values it keeps.
const WRITTEN = { PNG: ['png', false], TARGA: ['tga', false], BMP: ['bmp', false], TIFF: ['tif', false], OPEN_EXR: ['exr', true] };
for (const [format, [extension, float_buffer]] of Object.entries(WRITTEN)) {
  main.run('image.new', { name: format, width: 16, height: 8, color: [0.25, 0.5, 0.75, 1], float: float_buffer });
  const written = blendData().images.get(format), source = [...written.pixels];
  const filepath = `/images/written.${extension}`;
  written.file_format = format;
  written.filepath_raw = filepath;
  written.save();
  assert.ok(files.get(filepath)?.length, `${format} is written`);
  files.set(`/images/reread.${extension}`, files.get(filepath));
  assert.equal(main.run('image.open', { filepath: `/images/reread.${extension}` }).status, 4, `${format} opens again`);
  const reread = blendData().images.get(`reread.${extension}`);
  const error = Math.max(...[...reread.pixels].map((v, i) => Math.abs(v - source[i])));
  assert.ok(error < 0.01, `${format}: its pixels survive within ${error}`);
}
// Copy and Paste in the Image Editor go through the page's clipboard, which holds an image from its top row.
const copied = blendData().images.get('PNG'), editor = new Window(main).area(SPACE_IMAGE), rect = { x: 0, y: 0, width: 400, height: 300 };
editor.layout(rect, { [RGN_TYPE_WINDOW]: rect });
const space = pointerStruct(structFind('Area'), 0, editor.pointer).spaces.active;
copied.pixels = Array.from({ length: 16 * 8 * 4 }, (_, i) => (i < 16 * 4 || i % 4 === 3 ? 1 : 0));
space.image = copied;
const inEditor = (idname) => editor.inContext(RGN_TYPE_WINDOW, () => main.run(idname).status);
setClipboardText('a text');
assert.deepEqual([inEditor('image.clipboard_copy'), clipboardText(), inEditor('image.clipboard_paste')], [4, '', 4], 'the image takes the place of the text');
assert.deepEqual([space.image.name, [...space.image.size], [...space.image.pixels]], ['Clipboard', [16, 8], [...copied.pixels]], 'the pasted image is the copied one');
editor.free();
console.log(`images: ${Object.keys(expected).join(', ')} open with Blender's readers and give Blender's pixels; ${Object.keys(WRITTEN).join(', ')} written and read back`);
