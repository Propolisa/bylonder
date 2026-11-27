// Finding a .blend's missing external files (File > External Data > Find Missing Files, and on opening a file that
// misses some): the user points at a folder once, by picking or dropping it, and every missing file found in it is
// copied into the project, at the path Blender opens it at (blenkernel/bpath.js). The project keeps that mapping in
// its settings (`external`, which the scene mounts before reading the .blend) and remembers the folder for next time.

// Folders a search skips.
const skipped = (name) => name.startsWith('.') || name === 'node_modules';
const segments = (path) => path.toLowerCase().split('/').filter(Boolean);

/** For each missing file (a path Blender opens), the candidate (a path in the folder) that ends the same way the most. */
export function matchFiles(missing, candidates) {
  const byName = Map.groupBy(candidates, (path) => segments(path).at(-1));
  const found = new Map();
  for (const file of missing) {
    const want = segments(file);
    const shared = (path) => { const have = segments(path); let n = 0; while (n < have.length && n < want.length && have.at(-1 - n) === want.at(-1 - n)) n++; return n; };
    const best = (byName.get(want.at(-1)) ?? []).sort((a, b) => shared(b) - shared(a) || a.length - b.length)[0];
    if (best) found.set(file, best);
  }
  return found;
}

// A folder's files by path from it, each read on demand: [path, () => Promise<File>].
async function* walkHandle(dir, prefix = '') {
  for await (const [name, handle] of dir.entries()) {
    if (skipped(name)) continue;
    if (handle.kind === 'directory') yield* walkHandle(handle, `${prefix}${name}/`);
    else yield [prefix + name, () => handle.getFile()];
  }
}
async function* walkEntry(dir, prefix = '') {
  const reader = dir.createReader();
  for (let batch; (batch = await new Promise((done, fail) => reader.readEntries(done, fail))).length;)
    for (const entry of batch) {
      if (skipped(entry.name)) continue;
      if (entry.isDirectory) yield* walkEntry(entry, `${prefix}${entry.name}/`);
      else yield [prefix + entry.name, () => new Promise((done, fail) => entry.file(done, fail))];
    }
}
const listed = async (walk) => { const out = new Map(); for await (const [path, read] of walk) out.set(path, read); return out; };

/** A folder the user picks: { name, handle?, files }, or null. The File System Access API where there is one. */
export async function pickFolder() {
  if (globalThis.showDirectoryPicker) {
    const handle = await showDirectoryPicker({ id: 'bylonder-external', mode: 'read' }).catch((e) => { if (e.name !== 'AbortError') throw e; });
    return handle ? folderOf(handle) : null;
  }
  const input = Object.assign(document.createElement('input'), { type: 'file', webkitdirectory: true });
  const picked = await new Promise((done) => { input.onchange = () => done([...input.files]); input.oncancel = () => done([]); input.click(); });
  if (!picked.length) return null;
  const strip = (file) => file.webkitRelativePath.split('/').slice(1).join('/');
  return { name: picked[0].webkitRelativePath.split('/')[0], files: new Map(picked.filter((f) => !strip(f).split('/').some(skipped)).map((f) => [strip(f), async () => f])) };
}
export const folderOf = async (handle) => ({ name: handle.name, handle, files: await listed(walkHandle(handle)) });

/** The folder dropped on the page (a drop event's DataTransfer), or null. */
export async function droppedFolder(transfer) {
  const item = [...transfer.items].find((i) => i.kind === 'file');
  const handle = await item?.getAsFileSystemHandle?.();
  if (handle?.kind === 'directory') return folderOf(handle);
  const entry = item?.webkitGetAsEntry?.();
  return entry?.isDirectory ? { name: entry.name, files: await listed(walkEntry(entry)) } : null;
}

// The folder a project last found its files in, kept by project id (handles survive in IndexedDB only).
const DB = 'bylonder-external-folders';
const store = (mode, use) => new Promise((done, fail) => {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('folders');
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const request = use(open.result.transaction('folders', mode).objectStore('folders'));
    request.onsuccess = () => { done(request.result); open.result.close(); };
    request.onerror = () => fail(request.error);
  };
});
export const rememberedFolder = (projectId) => store('readonly', (s) => s.get(projectId)).catch(() => null);
export const rememberFolder = (projectId, handle) => handle && store('readwrite', (s) => s.put(handle, projectId)).catch(() => {});

/** Where each found file goes in the project: beside the .blend as its `//` path says, else where it was in the folder. */
export function projectPaths(found, refs) {
  const relative = new Set(refs.filter((ref) => ref.path.startsWith('//')).map((ref) => ref.file));
  return new Map([...found].map(([file, path]) => [file, relative.has(file) ? file.slice(1) : path]));
}
