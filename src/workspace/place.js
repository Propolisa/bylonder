// Where projects live: a .blend on disk (File System Access, blend-file.js), a folder on disk (folder-repository.js), else
// this browser's storage (OPFS, repository.js). Each file's place is asked at its first save (StoragePrompt.vue), as
// Blender asks where an untitled file goes; a new file has none. A file's or folder's handle is kept in IndexedDB and
// its permission asked again with one click on a later visit.
import { reactive } from "vue";

// What the top bar and the prompt show: the place's kind and name, whether the user chose it for the open file, a folder
// waiting for permission, and the browser's storage use.
export const place = reactive({ kind: "opfs", label: "Browser Storage", chosen: false, reconnect: null, usage: 0, quota: 0, persisted: false });

// The browser storage files the user chose to keep there, by id. "assume" under ASSUMED takes every file as placed
// there (the e2e checks).
const PLACED = "bylonder-placed", ASSUMED = "bylonder-place";
const kept = () => { try { return new Set(JSON.parse(localStorage.getItem(PLACED) ?? "[]")); } catch { return new Set(); } };
const assumed = () => { try { return localStorage.getItem(ASSUMED) === "assume"; } catch { return false; } };
// Whether the open file has a place: one on disk always, one in browser storage once chosen there.
export const showPlaced = (id, onDisk) => (place.chosen = onDisk || assumed() || kept().has(id));
export function choosePlace(id) {
  place.chosen = true;
  try { localStorage.setItem(PLACED, JSON.stringify([...kept().add(id)])); } catch {}
}

// Directory handles kept by key in an IndexedDB store (a handle cannot be kept in localStorage).
export const handleStore = (db, name) => (mode, use) => new Promise((resolve, reject) => {
  const open = indexedDB.open(db, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(name);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const request = use(open.result.transaction(name, mode).objectStore(name));
    request.onsuccess = () => { resolve(request.result); open.result.close(); };
    request.onerror = () => reject(request.error);
  };
});
const folders = handleStore("bylonder-folders", "handles");
export const rememberFolder = (handle) => folders("readwrite", (s) => s.put(handle, handle.name));
export const rememberedFolder = (name) => folders("readonly", (s) => s.get(name)).catch(() => null);
const blendFiles = handleStore("bylonder-files", "handles");
// A project's .blend on disk, by project id.
export const rememberBlend = (id, handle) => blendFiles("readwrite", (s) => s.put(handle, id));
export const rememberedBlend = (id) => blendFiles("readonly", (s) => s.get(id)).catch(() => null);
export const forgetBlend = (id) => blendFiles("readwrite", (s) => s.delete(id)).catch(() => {});
export const folderAccess = (handle, request = false) => handle[request ? "requestPermission" : "queryPermission"]({ mode: "readwrite" });
export const canOpenFolders = () => typeof globalThis.showDirectoryPicker === "function";
export const canOpenFiles = () => typeof globalThis.showOpenFilePicker === "function";
// A picker's choice, or null when cancelled.
const picked = (choice) => choice.catch((e) => { if (e.name !== "AbortError") throw e; return null; });
// A folder to keep projects in, picked (the picker can make a new one), or null.
export const pickFolder = () => picked(showDirectoryPicker({ id: "bylonder-project", mode: "readwrite" }));
const BLEND = { id: "bylonder-blend", types: [{ description: "Blender File", accept: { "application/x-blender": [".blend"] } }] };
// A .blend on disk to open, or a new one to save as, or null.
export const pickBlend = () => picked(showOpenFilePicker(BLEND)).then((handles) => handles?.[0] ?? null);
// A .blend chosen in the browser's own file dialog, as a File, or null.
export const pickBlendCopy = () => new Promise((resolve) => {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".blend" });
  input.onchange = () => resolve(input.files[0] ?? null);
  input.oncancel = () => resolve(null);
  input.click();
});
export const pickNewBlend =(name) => picked(showSaveFilePicker({ ...BLEND, suggestedName: `${name}.blend` }));

export async function updateStorage() {
  const { usage = 0, quota = 0 } = (await navigator.storage?.estimate?.()) ?? {};
  Object.assign(place, { usage, quota, persisted: !!(await navigator.storage?.persisted?.()) });
}
export const freeSpace = () => place.quota - place.usage;
export const megabytes = (bytes) => `${(bytes / 1048576).toFixed(bytes < 1048576 * 10 ? 1 : 0)} MB`;

// A folder the user picks to upload into browser storage, its files by path inside it (dot folders and node_modules
// left out), or null.
export async function uploadFolder() {
  const input = Object.assign(document.createElement("input"), { type: "file", webkitdirectory: true });
  const picked = await new Promise((resolve) => { input.onchange = () => resolve([...input.files]); input.oncancel = () => resolve([]); input.click(); });
  if (!picked.length) return null;
  const inside = (file) => file.webkitRelativePath.split("/").slice(1);
  const files = picked.filter((file) => !inside(file).some((part) => part.startsWith(".") || part === "node_modules"));
  return { name: picked[0].webkitRelativePath.split("/")[0], files: files.map((file) => [inside(file).join("/"), file]), size: files.reduce((n, f) => n + f.size, 0) };
}
