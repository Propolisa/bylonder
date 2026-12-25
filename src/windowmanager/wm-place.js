// The place the project lives in (a folder on disk or this browser's storage, workspace/place.js) as Blender's File
// Browser sees it: each of its files at /<path> in the module's file system, the folder the project's .blend reads `//`
// paths from. Files an operator writes there go back to the place.
import { files, fileTimes, shownAtRoot } from '../port/wasm.js';
import { PROJECT_BLEND } from '../bmesh/bmesh-wasm.js';

export const PLACE_ROOT = '/';
// The app page's place (workspace/app.js): files() as [path, bytes, modified ms if known], keep(path, bytes), open(path), and begin() and
// done(what begin gave) around each browse.
export const projectPlace = () => globalThis.parent?.bylonderPlace ?? null;
// The root lists the names in shownAtRoot alone while there is one: this one, no file's, keeps the module's own folders
// out of a File Browser editor between browses.
const PLACE = '.place';
shownAtRoot.add(PLACE);
// The module's own files (its temporary and user folders, hidden caches), which are not the place's.
const internal = (path) => /^\/(tmp|user)\/|\/\./.test(path) || path === PROJECT_BLEND;

// Runs browse() with the place's files in the file system, then hands back what it wrote there. The place's files go
// again, but those Main now links from: Blender indexes the .blend files beside the open one as assets.
export async function inPlace(place, browse) {
  const browsing = place.begin?.();
  const placed = (await place.files()).map(([path, bytes, time]) => [PLACE_ROOT + path, bytes, time]);
  const mounted = new Map(placed.filter(([path]) => !files.has(path)));
  for (const [path, bytes, time] of placed) if (mounted.has(path)) { files.set(path, bytes); if (time) fileTimes.set(path, time); }
  // The root lists the place's files and folders, not the module's own.
  placed.forEach(([path]) => shownAtRoot.add(path.split('/')[1]));
  const before = new Map(files);
  try {
    await browse();
  } finally {
    // A file the operator wrote in the place: in its folders (or one made there), or at its root.
    const inside = (path) => !internal(path) && (shownAtRoot.has(path.split('/')[1]) || path.lastIndexOf('/') === 0);
    for (const [path, bytes] of files) if (before.get(path) !== bytes && inside(path)) place.keep(path.slice(PLACE_ROOT.length), bytes);
    shownAtRoot.clear();
    shownAtRoot.add(PLACE);
    const { blendData } = await import('../python/bpy_rna.js');
    const linked = new Set([...blendData().libraries].map((library) => library.filepath.replace(/^\/+/, PLACE_ROOT)));
    for (const [path, bytes] of mounted) if (files.get(path) === bytes && !linked.has(path)) files.delete(path);
    place.done?.(browsing);
  }
}
