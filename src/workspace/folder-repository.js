// A project in a folder on disk (File System Access API), the backend beside OPFS's (repository.js): its files as
// plain files, the scene as <name>.blend written by File > Save as desktop Blender writes it, bylonder.json for the
// project's settings and .bylonder/state.json for the rest of the scene's state. Files the app did not read (dot
// folders, node_modules) are never touched. Versions are the folder's own (git).
import { gzipBase64, gunzipBase64 } from "../runtime/project-gzip.js";
import { binaryFile, textFile, validateFiles } from "./project-model.js";
import { directoryIO } from "./opfs.js";
import { recoveryArea } from "./recovery.js";
import { blendProjectSource } from "./default-project.js";

const SETTINGS = "bylonder.json", STATE = ".bylonder/state.json", RECOVERY = ".bylonder/recovery";
const TEXT = /\.(m?[jt]sx?|json|md|ink|txt|css|html|glsl|wgsl|fx|csv|xml|svg|ya?ml)$/i;
// Dot folders, node_modules, and the swap files Chromium writes beside a file being saved.
const skipped = (name) => name.startsWith(".") || name === "node_modules" || name.endsWith(".crswap");
const stamp = (file) => `${file.size}:${file.lastModified}`;
const base64Bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
// Keys in a fixed order, so the file diffs well.
const settingsText = ({ name, blend, settings }) => JSON.stringify({ name, blend, settings }, null, 2) + "\n";


// The folder's files and folders, by path, as handles, the skipped ones left out.
async function walk(dir, prefix = "", out = { files: new Map(), folders: [] }) {
  for await (const [name, handle] of dir.entries()) {
    const path = prefix + name;
    if (skipped(name)) continue;
    if (handle.kind === "directory") {
      out.folders.push(path);
      await walk(handle, path + "/", out);
    } else out.files.set(path, handle);
  }
  return out;
}

export function createFolderRepository(root) {
  const id = "folder:" + root.name, io = directoryIO(root);
  // What the folder held when last read or written: path to stamp, and to content for dirty checks.
  const stamps = new Map(), saved = new Map();
  let blendName = null, savedBlend = null, savedSettings = null, savedState = null, generatedCode = false;

  const readText = io.read;
  const write = async (path, data) => stamps.set(path, stamp(await (await io.write(path, data)).getFile()));
  async function remove(path) {
    await io.remove(path);
    for (const key of [...stamps.keys()]) if (key === path || key.startsWith(path + "/")) { stamps.delete(key); saved.delete(key); }
  }
  async function readFile(path, handle) {
    const file = await handle.getFile();
    stamps.set(path, stamp(file));
    return TEXT.test(path) ? textFile(await file.text()) : binaryFile(new Uint8Array(await file.arrayBuffer()), file.type || undefined);
  }

  const api = {
    kind: "folder",
    id,
    label: root.name,
    root,
    recovery: recoveryArea(io, RECOVERY),
    async list() {
      return [{ id, name: root.name, head: id, updated: Date.now() }];
    },
    async load() {
      const config = JSON.parse((await readText(SETTINGS)) ?? "{}");
      const state = JSON.parse((await readText(STATE)) ?? "{}");
      const { files: handles, folders } = await walk(root);
      blendName = config.blend ?? [...handles.keys()].find((p) => !p.includes("/") && p.endsWith(".blend")) ?? (config.name ?? root.name) + ".blend";
      // A folder of .blend files without code: its .blend opens as File > Open opens one.
      const code = handles.has("index.js");
      if (!code && !handles.has(blendName)) throw Error(`${root.name} has no .blend file.`);
      const files = {};
      for (const [path, handle] of handles) {
        if ((code && path === blendName) || path === SETTINGS) continue;
        files[path] = await readFile(path, handle);
        saved.set(path, files[path].content);
      }
      if (!code) {
        files["index.js"] = textFile(blendProjectSource(blendName));
        saved.set("index.js", files["index.js"].content);
      }
      generatedCode = !code;
      validateFiles(files);
      const blend = handles.get(blendName);
      savedBlend = blend ? gzipBase64(new Uint8Array(await (await blend.getFile()).arrayBuffer())) : null;
      if (blend) stamps.set(blendName, stamp(await blend.getFile()));
      savedSettings = settingsText({ name: config.name ?? root.name, blend: blendName, settings: config.settings });
      savedState = JSON.stringify(state);
      const { overrides = {}, ...rest } = state;
      return {
        id,
        head: id,
        name: config.name ?? root.name,
        files,
        folders: folders.filter((f) => !Object.keys(files).some((p) => p.startsWith(f + "/"))),
        animation: null,
        scenes: undefined,
        ...rest,
        settings: config.settings ?? {},
        overrides: savedBlend ? { ...overrides, blend: savedBlend } : overrides,
      };
    },
    // An empty folder becomes a project of these files; the .blend comes with the first File > Save.
    async create(name, files) {
      for (const [path, file] of Object.entries(files)) await api.writeFile(path, file);
      await write(SETTINGS, settingsText({ name, blend: name + ".blend", settings: {} }));
      return api.load();
    },
    async isEmpty() {
      for await (const [name] of root.entries()) if (!skipped(name)) return false;
      return true;
    },
    // The content the folder holds for a path, for an editor's dirty marker.
    saved: (path) => saved.get(path),
    get savedBlend() { return savedBlend; },
    // The project's .blend, and another of the folder's made it, for the next load.
    get blend() { return blendName; },
    // bytes: a new .blend written there first.
    async useBlend(path, bytes) {
      if (bytes) await write(path, bytes);
      const config = savedSettings ? JSON.parse(savedSettings) : JSON.parse((await readText(SETTINGS)) ?? `{"name":${JSON.stringify(root.name)}}`);
      await write(SETTINGS, (savedSettings = settingsText({ ...config, blend: path })));
    },
    // The folder's .blend files, as [path, bytes].
    async blends() {
      const { files: handles } = await walk(root);
      const blends = [...handles].filter(([path]) => path.endsWith(".blend"));
      return Promise.all(blends.map(async ([path, handle]) => {
        const file = await handle.getFile();
        return [path, new Uint8Array(await file.arrayBuffer()), file.lastModified];
      }));
    },
    async writeFile(path, file) {
      await write(path, file.kind === "text" ? file.content : base64Bytes(file.content));
      saved.set(path, file.content);
    },
    remove,
    async createFolder(path) {
      let dir = root;
      for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part, { create: true });
    },
    async move(from, to, files) {
      for (const [path, file] of Object.entries(files))
        if (path === to || path.startsWith(to + "/")) await api.writeFile(path, file);
      await remove(from);
    },
    // File > Save: every changed file, the scene's .blend, bylonder.json and the scene's other state.
    async commit(project) {
      for (const [path, file] of Object.entries(project.files)) if (saved.get(path) !== file.content) await api.writeFile(path, file);
      const { blend, ...overrides } = project.overrides ?? {};
      if (blend && blend !== savedBlend) {
        await write(blendName, gunzipBase64(blend));
        savedBlend = blend;
      }
      const settings = settingsText({ name: project.name, blend: blendName, settings: project.settings });
      if (settings !== savedSettings) await write(SETTINGS, (savedSettings = settings));
      const state = JSON.stringify({ overrides, animation: project.animation ?? null, ...(project.scenes && { scene: project.scene, scenes: project.scenes }) });
      if (state !== savedState) await write(STATE, (savedState = state));
      return id;
    },
    async history() {
      return [];
    },
    // What changed in the folder since it was last read or written: files by path (null when deleted), and whether
    // the .blend did.
    async changes() {
      const { files: handles } = await walk(root);
      const files = {};
      let blend = false;
      for (const [path, handle] of handles) {
        if (path === SETTINGS) continue;
        // A file can go between the listing and the read, as a save replaces it.
        const file = await handle.getFile().catch((e) => { if (e.name !== "NotFoundError") throw e; });
        if (!file) continue;
        if (stamps.get(path) === stamp(file)) continue;
        if (path === blendName) { blend = true; stamps.set(path, stamp(file)); continue; }
        files[path] = await readFile(path, handle);
        if (saved.get(path) === files[path].content) delete files[path];
        else saved.set(path, files[path].content);
      }
      for (const path of saved.keys()) if (!handles.has(path) && !(generatedCode && path === "index.js")) { files[path] = null; saved.delete(path); stamps.delete(path); }
      return { files, blend };
    },
  };
  return api;
}
