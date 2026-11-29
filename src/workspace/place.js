// Where projects live: a folder on disk the user picked (File System Access, folder-repository.js), else this browser's
// storage (OPFS, repository.js). The choice is asked once (StoragePrompt.vue) and kept; a folder's handle is kept in
// IndexedDB and its permission asked again with one click on a later visit.
import { reactive } from "vue";

// What the top bar and the prompt show: the place's kind and name, whether the user chose it, a folder waiting for
// permission, and the browser's storage use.
export const place = reactive({ kind: "opfs", label: "Browser Storage", chosen: false, reconnect: null, usage: 0, quota: 0, persisted: false });

const CHOICE = "bylonder-place";
try { place.chosen = !!localStorage.getItem(CHOICE); } catch {}
export function choosePlace(kind) {
  place.chosen = true;
  try { localStorage.setItem(CHOICE, kind); } catch {}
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
export const folderAccess = (handle, request = false) => handle[request ? "requestPermission" : "queryPermission"]({ mode: "readwrite" });
export const canOpenFolders = () => typeof globalThis.showDirectoryPicker === "function";
// A folder to keep projects in, picked (the picker can make a new one), or null.
export const pickFolder = () => showDirectoryPicker({ id: "bylonder-project", mode: "readwrite" }).catch((e) => { if (e.name !== "AbortError") throw e; return null; });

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
