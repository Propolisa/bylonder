// A .blend's external files (Blender's BKE_bpath): the files its data reads from disk, each with the path the module's
// file system opens it at, and whether the file system holds it.
import { files } from '../port/wasm.js';
import { blendData } from '../python/bpy_rna.js';

// A stored path as Blender in the module opens it: `//` from the project's .blend at the root, a drive letter as a
// folder (`C:\` as `/c/`), backslashes as slashes, `..` resolved.
export function openedPath(path) {
  let p = path.replace(/\\/g, '/');
  if (p.startsWith('//')) p = p.slice(2);
  else if (/^[A-Za-z]:\//.test(p)) p = p[0].toLowerCase() + p.slice(2);
  const parts = [];
  for (const part of p.split('/')) if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
  return '/' + parts.join('/');
}

// An image's files: each UDIM tile's for a tiled image, its first frame's for a sequence.
const imagePaths = (image) => (image.source === 'TILED' && image.filepath.includes('<UDIM>')
  ? [...image.tiles].map((tile) => image.filepath.replace('<UDIM>', String(tile.number)))
  : [image.filepath]);

const KINDS = [
  ['libraries', 'Library', (library) => [library.filepath]],
  ['images', 'Image', (image) => (['FILE', 'TILED', 'SEQUENCE', 'MOVIE'].includes(image.source) && !image.packed_file ? imagePaths(image) : [])],
  ['sounds', 'Sound', (sound) => (sound.packed_file ? [] : [sound.filepath])],
  ['fonts', 'Font', (font) => (font.packed_file || font.filepath === '<builtin>' ? [] : [font.filepath])],
  ['movieclips', 'Movie Clip', (clip) => [clip.filepath]],
  ['cache_files', 'Cache File', (cache) => [cache.filepath]],
  ['volumes', 'Volume', (volume) => (volume.packed_file ? [] : [volume.filepath])],
];

/** The files the project keeps for its .blend, mounted where Blender opens them: they stay external when it is saved. */
export const projectFiles = new Set();

/** The images whose file the project keeps, by name: saving leaves them external instead of packing them. */
export const keptImages = () => new Set(!projectFiles.size ? [] : externalFiles().filter((ref) => ref.kind === 'Image' && projectFiles.has(ref.file)).map((ref) => ref.name));

/** Every external file Main's data reads: { kind, name, path (as stored), file (as opened), missing }. */
export function externalFiles(data = blendData()) {
  const out = [];
  for (const [collection, kind, pathsOf] of KINDS)
    for (const id of data[collection] ?? [])
      for (const path of pathsOf(id).filter(Boolean)) {
        const file = openedPath(path);
        out.push({ kind, name: id.name, path, file, missing: !files.has(file) });
      }
  return out;
}

// A library in a Blender install's essentials (datafiles/assets), which comes with Blender and never sits beside a .blend.
const essential = (ref) => ref.kind === 'Library' && ref.file.includes('/datafiles/assets/');

/** The external files a user can find for the open .blend: those missing, but Blender's essentials. */
export const missingFiles = () => externalFiles().filter((ref) => ref.missing && !essential(ref));
