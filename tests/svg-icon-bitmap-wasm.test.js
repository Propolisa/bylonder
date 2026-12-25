// The File Browser's thumbnails: Blender's SVG icons as bitmaps (BLF_svg_icon_bitmap, region-draw.cc): the File Browser's thumbnail view rasterizes its
// folder and file icons from their SVG (filelist.cc's special file images), as alerts and Help > About do, and shows
// them, where the module used to lack the function (and BLF_string_wrap for the names) and threw.
// Images, fonts and .blend files show the previews Blender makes or finds in them, on the CPU (thumbs.cc).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { blenderMain, blenderModule, datafiles } from '../src/bmesh/bmesh-wasm.js';
import '../src/python/bpy_interface.js';
import { blendData, pointerStruct, setContextPointer, structFind } from '../src/python/bpy_rna.js';
import { loadKeyconfig, configureWindow, RGN_TYPE_WINDOW } from '../src/windowmanager/wm-window.js';
import { blenderWindow, tick } from '../src/windowmanager/wm-areas.js';
import { editorTypes } from '../src/editors/screen/editor-types.js';
import { files, provided } from '../src/port/wasm.js';
import '../src/editors/interface/region-draw.js';

const asked = [], svg = provided.region_icon_svg;
provided.region_icon_svg = (...args) => (asked.push(blenderModule.cString(args[0])), svg(...args));

const SPACE_FILE = 5, x = blenderModule.exports;
const main = blenderMain();
setContextPointer(main.C);
loadKeyconfig(main.C);
globalThis.innerWidth ??= 1200;
globalThis.innerHeight ??= 800;
const window = blenderWindow();
window.size = { width: innerWidth, height: innerHeight };
configureWindow(window);
files.set('/thumbs/Folder/empty.txt', new Uint8Array(0));
files.set('/thumbs/notes.txt', new TextEncoder().encode('notes'));
main.run('image.new', { name: 'Red', width: 64, height: 32, color: [1, 0, 0, 1] });
const red = blendData().images.get('Red');
Object.assign(red, { file_format: 'PNG', filepath_raw: '/thumbs/red.png' });
red.save();
files.set('/thumbs/font.woff2', new Uint8Array(await readFile(new URL('../public/fonts/DejaVuSansMono.woff2', import.meta.url))));

const { op } = main.invoke('wm.open_mainfile', { filepath: '/thumbs/' }, {});
const area = window.area(SPACE_FILE);
x.fileselect_area_set(area.pointer, op);
const space = pointerStruct(structFind('Area'), 0, area.pointer).spaces.active;
space.params.directory = '/thumbs/';
space.params.display_type = 'THUMBNAIL';
area.layout({ x: 0, y: 0, width: 800, height: 600 }, { [RGN_TYPE_WINDOW]: { x: 0, y: 0, width: 800, height: 600 } });
// The listing is a window-manager job that reads the folder on a thread of its own: the window handled until it ends.
area.draw(RGN_TYPE_WINDOW);
for (const start = performance.now(); x.wm_jobs_running(main.C) || x.wm_pending(main.C);) {
  assert.ok(performance.now() - start < 30000, 'the File Browser lists the folder');
  tick();
  await new Promise((resolve) => setTimeout(resolve, 5));
}
area.draw(RGN_TYPE_WINDOW);
tick();
const drawn = area.draw(RGN_TYPE_WINDOW).draw;
assert.ok(drawn.some((op) => op.op === 'text' && op.text === 'Folder'), 'the File Browser lists the folder');
assert.ok(['FILE_FOLDER_LARGE', 'FILE_LARGE'].every((icon) => asked.includes(icon)), `the folder and file icons are rasterized from their SVG (${asked})`);
const icons = drawn.filter((op) => op.op === 'icon').map((op) => op.icon);
assert.ok(icons.includes('FILE_FOLDER_LARGE') && icons.includes('FILE_LARGE'), 'and drawn as the thumbnails');
const images = drawn.filter((op) => op.op === 'image');
const share = ({ pixels }, is) => { let count = 0; for (let i = 0; i < pixels.length; i += 4) count += is(pixels.slice(i, i + 4)); return (count * 4) / pixels.length; };
assert.ok(images.some((image) => image.size[0] === 2 * image.size[1] && share(image, ([r, g, b, a]) => r > 250 && g < 5 && b < 5 && a > 250) > 0.99), 'the image shows as its thumbnail');
assert.ok(images.some((image) => { const ink = share(image, ([, , , a]) => a > 128); return ink > 0.02 && ink < 0.6; }), 'the font shows a sample of its letters');
area.free();

// The Asset Browser's tiles are the previews saved in the asset libraries' files (Blender's Essentials).
await datafiles;
const { spacetype, subtype } = editorTypes().find(({ uiType }) => uiType === 'ASSETS'), assets = window.area(spacetype, subtype);
assets.layout({ x: 0, y: 0, width: 800, height: 600 }, { [RGN_TYPE_WINDOW]: { x: 0, y: 0, width: 800, height: 600 } });
assets.refresh();
let tiles = [];
for (const start = performance.now(); !tiles.length && performance.now() - start < 30000;) {
  tick();
  tiles = assets.draw(RGN_TYPE_WINDOW).draw.filter((op) => op.op === 'image');
  await new Promise((resolve) => setTimeout(resolve, 5));
}
assert.ok(tiles.some((image) => share(image, ([, , , a]) => a > 0) > 0.1), 'the Asset Browser shows the previews in the asset files');
assets.free();
console.log("File Browser: thumbnails of folders and files (Blender's SVG icons), images, fonts and assets");
