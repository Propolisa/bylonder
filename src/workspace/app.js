import "./site-storage.js";
import "./install.js";
import { askText } from "../editors/interface/props-dialog.js";
import { preloadIcons } from "../editors/interface/icon.js";
import { renderSettings, setupRenderSettings } from "./render-settings.js";
import { setupSharing } from "./share-ui.js";
import { mountWorkspaceLayout } from "./layout.js";
import { RUNTIME_LAYOUT_KEY } from "../editors/screen/model.js";
import "./workspace.css";
import { mountTopbar } from "./topbar.js";
import { examples, startupFiles } from "./examples.js";
import { openOPFS } from "./opfs";
import { createRepository } from "./repository";
import { createFolderRepository } from "./folder-repository.js";
import { createBlendFile, projectBlend } from "./blend-file.js";
import { place, choosePlace, showPlaced, rememberFolder, rememberedFolder, rememberBlend, rememberedBlend, forgetBlend, writeAccess, canOpenFiles, pickFolder, pickBlend, pickBlendCopy, pickNewBlend, updateStorage, uploadFolder, freeSpace, megabytes } from "./place.js";
import { mountStorageUI, CANCELLED } from "./storage/storage-ui.js";
import DropZone from "./storage/DropZone.vue";
import { QUIT_BLEND, autosaveName } from "./recovery.js";
import { timeAgo } from "./relative-time.js";
import { gzipBase64, gunzipBase64 } from "../runtime/project-gzip.js";
import { openMenu } from "../editors/interface/menu.js";
import { defaultFiles, blendProjectSource } from "./default-project";
import { catchErrors, mountErrorTray } from "../windowmanager/wm-errors.js";
import {
  normalizePath,
  validateFiles,
  fileBytes,
  textFile,
  binaryFile,
  renamePath,
  removePath,
} from "./project-model";
import { publishRun, removeRun, APP_BASE } from "./module-host";
import { sceneList, activeSceneId, setSceneData, switchScene, addScene, renameScene, removeScene, storedScenes, pinScene, scenePinned, workspaceScene } from "./scenes.js";
import { menuButton } from "../editors/interface/menu.js";
import { iconButton, iconEl } from "../editors/interface/icon.js";
import { mountTouch, showScale } from "../editors/interface/touch.js";
import { installBack } from "../windowmanager/wm-back.js";
import { blenderOnly, followAddress, onBlenderOnly, showBlenderOnly, splitHash } from "../windowmanager/blender-only.js";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { createApp, h, reactive, ref } from "vue";
import FileTree from "./explorer/FileTree.vue";
import { definitionAt } from "../editors/space_export/game-code.js";
import { babylonImportIssues } from "../io_scene_babylon/game-export.js";
import { gameTypes, projectKnots, TYPES_PATH } from "../editors/space_export/game-types.js";
import "@/editors/interface/components/tailwind.css";
performance.mark("bl:workspace-imported");
await preloadIcons();
// The window shows once the scene's interface has drawn, or failed to (and in any case after a while: index.html).
const reveal = () => document.body.classList.remove("bl-loading");
// The start's step on the loading screen (index.html bootProgress), its share of the way done.
const boot = (text, fraction) => globalThis.bootProgress?.(text, fraction);
const $ = (id) => document.getElementById(id);
const dock = mountWorkspaceLayout();
// Touch in the topbar (docs/mobile.md): a pinch scales the UI as over the scene's, whose window keeps the Preferences.
mountTouch(window, { scale: {
  get: () => Number(getComputedStyle(document.documentElement).getPropertyValue("--bl-ui-scale")) || 1,
  preview: (value) => showScale([document, frame?.contentDocument], value),
  commit: (value) => frame?.contentWindow.postMessage({ channel, type: "ui-scale", payload: value }, location.origin),
} });
const topbar = mountTopbar({ workspaceShown: (id, previous) => { activateScene(workspaceScene(project, id, previous)).catch(failure); renderScenes(); }, dock, examples, openExample: (example) => openExample(example), newProject: () => $("new-project").click(), recentProjects: () => repo.list(), openProject: (id) => { $("project").value = id; $("project").dispatchEvent(new Event("change")); }, openBlend: (file) => openBlend(file), openFile: () => storageUI.askPlace("open"), saveAs: () => storageUI.askPlace("saveAs"), recoverLastSession: () => recoverLastSession(), recoverAutoSave: () => recoverAutoSave(), sceneWindow: () => frame?.contentWindow?.__bylonder, findMissingFiles: () => findMissingFiles(missingFiles, { ask: true }), workspacesChanged: (list, name) => { Object.assign(project.settings, { workspaces: list, workspace: name }); markDirty(false); }, send: (type, payload) => (type === "screen" ? toScene(type, payload) : command(type, payload)), sceneTopbar: () => frame?.contentWindow?.__bylonder?.topbar });
// The error tray (windowmanager/wm-errors.js): the scene window's errors come as messages; this page's go to its Info log too.
const toScene = (type, payload) => frame?.contentWindow.postMessage({ channel, type, payload }, location.origin);
const showError = mountErrorTray({ showLog: () => toScene("invoke", "screen.info_log_show"), reload: () => location.reload(), reset: topbar.confirmReset });
catchErrors(window, (entry) => { showError(entry); toScene("error", entry); });
// The open file as the top bar shows it (storage/FileTitle.vue): saved, unsaved, saving or error.
const file = reactive({ name: "", state: "saved", error: "", savedAt: 0 });
const setState = (state, error = "") => { Object.assign(file, { state, error }, state === "saved" && { savedAt: Date.now() }); showTitle(); };
// Blender's window title names the open file, with a * before an unsaved one, which Blender Only shows nowhere else.
const showTitle = () => { document.title = file.name ? `${blenderOnly() && file.state !== "saved" ? "* " : ""}${file.name} - Bylonder` : "Bylonder"; };
onBlenderOnly(showTitle);
let repo,
  // The open project's folder on disk (folder-repository.js), or null for one kept in OPFS.
  folder = null,
  // The open project's .blend on disk (blend-file.js), its save target.
  blendFile = null,
  project,
  active = "index.js",
  tabs = ["index.js"],
  dirty = false,
  editGeneration = 0,
  runTimer,
  typeTimer,
  saveQueue = Promise.resolve(),
  runGeneration = 0,
  frame,
  runData,
  channel,
  busy = false,
  diffVersion;
const models = new Map(),
  viewStates = new Map();
const snapshotRequests = new Map();
// Inactive scenes kept loaded (Keep Scenes Loaded); the active scene's viewport is `frame`.
const parked = new Map();
let suppress = false;
// The code editor (Monaco) and its type service, loaded when the code is first needed or once the scene runs: not before
// the scene, which the window shows first.
let monaco, language, editor, diff, intelligencePromise, codeLoading;
const code = () => (codeLoading ??= import("./intelligence").then((intelligence) => {
  ({ monaco, language } = intelligence);
  const { setupIntelligence } = intelligence;
  editor = monaco.editor.create($("editor-container"), {
    theme: "vs-dark",
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 13,
    tabSize: 4,
    scrollBeyondLastLine: false,
    wordWrap: "off",
    padding: { top: 8 },
    bracketPairColorization: { enabled: true },
    suggest: { preview: true },
    inlineSuggest: { enabled: true },
  });
  diff = monaco.editor.createDiffEditor($("diff-container"), {
    theme: "vs-dark",
    automaticLayout: true,
    readOnly: true,
    minimap: { enabled: false },
    renderSideBySide: true,
  });
  intelligencePromise = setupIntelligence((status) => {
    $("type-status").textContent = status.split("\n")[0];
    $("types-content").textContent = status;
  }).catch((e) => {
    failure(e);
    $("type-status").textContent = "Type service unavailable";
    return null;
  });
  monaco.editor.onDidChangeMarkers(() => {
    const markers = monaco.editor
      .getModelMarkers({})
      .filter(
        (m) =>
          m.resource.toString().startsWith("file:///workspace/") &&
          !m.resource.path.includes("__"),
      );
    $("problem-count").textContent = markers.length;
    $("problems-content").replaceChildren();
    for (const marker of markers.slice(0, 100)) {
      const b = document.createElement("button");
      b.className = "problem";
      const path = decodeURIComponent(
        marker.resource.path.replace("/workspace/", ""),
      );
      b.textContent =
        path +
        ":" +
        marker.startLineNumber +
        ":" +
        marker.startColumn +
        " " +
        marker.message;
      b.onclick = () => {
        openFile(path);
        editor.setPosition({
          lineNumber: marker.startLineNumber,
          column: marker.startColumn,
        });
        editor.revealLineInCenter(marker.startLineNumber);
      };
      $("problems-content").append(b);
    }
  });
  monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, selection) {
      const path = decodeURIComponent(resource.path.replace("/workspace/", ""));
      if (project?.files[path]) openFile(path);
      else {
        let model = monaco.editor.getModel(resource);
        if (!model) {
          const lib =
            monaco.languages.typescript.typescriptDefaults.getExtraLibs()[
              resource.toString()
            ];
          if (!lib) return false;
          model = monaco.editor.createModel(
            lib.content,
            language(resource.path),
            resource,
          );
        }
        editor.setModel(model);
        editor.updateOptions({ readOnly: true });
        $("active-file").textContent = resource.path;
      }
      if (selection) {
        const position =
          "startLineNumber" in selection
            ? {
                lineNumber: selection.startLineNumber,
                column: selection.startColumn,
              }
            : selection;
        editor.setPosition(position);
        editor.revealLineInCenter(position.lineNumber);
      }
      return true;
    },
  });
  syncModels();
  if (project) openFile(active);
  scheduleTypes();
}).catch(failure));
let diffModels = [];
function log(text, level = "log") {
  const row = document.createElement("div");
  row.className = "log " + level;
  row.textContent = text;
  $("console-content").append(row);
  while ($("console-content").childNodes.length > 300)
    $("console-content").firstChild.remove();
  $("console-content").scrollTop = $("console-content").scrollHeight;
}
function failure(error) {
  reveal();
  console.error(error);
  log(error.message || String(error), "error");
}
const action =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      failure(e);
    }
  };
function scheduleTypes() {
  clearTimeout(typeTimer);
  typeTimer = setTimeout(async () => {
    const intelligence = await intelligencePromise?.catch(() => null);
    if (intelligence && project)
      try {
        await intelligence.acquire(project);
      } catch (e) {
        $("types-content").textContent = String(e);
      }
  }, 1200);
}
function markDirty(source = true) {
  dirty = true;
  editGeneration++;
  setState("unsaved");
  showUnsaved();
  if (source) scheduleTypes();
  if (source && $("auto-run").checked) {
    clearTimeout(runTimer);
    runTimer = setTimeout(() => run().catch(failure), 1500);
  }
}
// Game code's imports a package cannot ship (Babylon imported whole), marked while typing as the export refuses them.
function markGameImports(path, model) {
  if (!/^src\/.+\.m?js$/.test(path)) return;
  monaco.editor.setModelMarkers(model, "game-imports", babylonImportIssues(model.getValue()).map(({ line, column, endColumn, message }) => ({
    severity: monaco.MarkerSeverity.Error, message, startLineNumber: line, startColumn: column, endLineNumber: line, endColumn })));
}
function syncModels() {
  if (!monaco) return;
  suppress = true;
  for (const [path, model] of models)
    if (!project.files[path] || project.files[path].kind !== "text") {
      model.dispose();
      models.delete(path);
    }
  for (const [path, file] of Object.entries(project.files)) {
    if (file.kind !== "text") continue;
    let model = models.get(path);
    if (!model) {
      model = monaco.editor.createModel(
        file.content,
        language(path),
        monaco.Uri.parse("file:///workspace/" + path),
      );
      markGameImports(path, model);
      model.onDidChangeContent(() => {
        markGameImports(path, model);
        if (suppress || !project.files[path]) return;
        project.files[path].content = model.getValue();
        frame?.contentWindow.postMessage({ channel, type: "text", payload: { name: path, content: project.files[path].content } }, location.origin);
        markDirty();
        if (path.endsWith(".ink")) writeGameTypes();
      });
      models.set(path, model);
    } else if (model.getValue() !== file.content) model.setValue(file.content);
  }
  suppress = false;
}
function openFile(path) {
  if (!project.files[path]) return;
  if (project.files[path].kind === "binary") {
    log(
      path +
        " · binary asset · " +
        Math.round(project.files[path].content.length * 0.75) +
        " bytes",
    );
    return;
  }
  if (!editor) {
    active = path;
    if (!tabs.includes(path)) tabs.push(path);
    $("active-file").textContent = path;
    renderTabs();
    renderTree();
    code();
    return;
  }
  closeDiff();
  if (editor.getModel()) viewStates.set(active, editor.saveViewState());
  active = path;
  if (!tabs.includes(path)) tabs.push(path);
  editor.updateOptions({ readOnly: false });
  editor.setModel(models.get(path));
  if (viewStates.has(path)) editor.restoreViewState(viewStates.get(path));
  $("active-file").textContent = path;
  renderTabs();
  renderTree();
  editor.focus();
}
function renderTabs() {
  $("tabs").replaceChildren();
  for (const path of tabs.filter((p) => project.files[p]?.kind === "text")) {
    const button = document.createElement("button");
    button.className = path === active ? "active" : "";
    button.textContent = path.split("/").pop();
    button.title = path;
    if (store().saved(path) !== project.files[path].content) button.classList.add("dirty");
    button.onclick = () => openFile(path);
    if (path !== "index.js") {
      const close = document.createElement("span");
      close.className = "tab-close";
      close.textContent = "×";
      close.onclick = (e) => {
        e.stopPropagation();
        tabs = tabs.filter((p) => p !== path);
        if (active === path) openFile(tabs.at(-1) || "index.js");
        else renderTabs();
      };
      button.append(close);
    }
    $("tabs").append(button);
  }
}
// The Explorer (explorer/FileTree.vue), drawn from the project's files.
const explorer = reactive({ title: "", paths: [], folders: [], active: "", dirty: [] });
let explorerTree;
function renderTree() {
  Object.assign(explorer, { title: project.name, paths: Object.keys(project.files), folders: project.folders || [], active, dirty: unsavedPaths() });
  if (explorerTree) return;
  const view = ref();
  createApp({
    render: () => h(FileTree, {
      ref: view, ...explorer,
      onOpen: (path) => { openFile(path); dock.show("code"); },
      onCreate: action((path, isFolder) => (isFolder ? createFolder(path) : createFile(path))),
      onRename: action(moveTo),
      onMove: action(moveTo),
      onRemove: action(remove),
    }),
  }).mount($("file-tree"));
  explorerTree = view;
}
// The files whose text differs from what was last saved: to OPFS, or to the project's folder.
const unsavedPaths = () => Object.keys(project.files).filter((path) => project.files[path].kind === "text" && store().saved(path) !== project.files[path].content);
// A rename or a move of a file or folder.
async function moveTo(path, to) {
  normalizePath(to);
  if (project.files[to] || project.folders.includes(to)) throw Error(to + " already exists.");
  project.files = renamePath(project.files, path, to);
  await folder?.move(path, to, project.files);
  if (folder && !Object.keys(project.files).some((p) => p.startsWith(to + "/"))) await folder.createFolder(to);
  project.folders = (project.folders || []).map((p) =>
    p === path || p.startsWith(path + "/") ? to + p.slice(path.length) : p,
  );
  tabs = tabs.map((p) =>
    p === path || p.startsWith(path + "/") ? to + p.slice(path.length) : p,
  );
  if (active === path || active.startsWith(path + "/"))
    active = to + active.slice(path.length);
  syncModels();
  openFile(project.files[active] ? active : "index.js");
  markDirty();
  renderTree();
  log("Moved " + path + " to " + to + ". Relative import statements are not rewritten.");
}
async function remove(path, isFolder) {
  if (path === "index.js") throw Error("index.js cannot be deleted.");
  if (!confirm(`Delete ${path}${isFolder ? " and its contents" : ""}? ${folder ? "It is deleted from the folder on disk." : "This change remains recoverable in version history."}`))
    return;
  await folder?.remove(path);
  project.files = removePath(project.files, path);
  project.folders = project.folders.filter(
    (f) => f !== path && !f.startsWith(path + "/"),
  );
  tabs = tabs.filter((p) => project.files[p]);
  syncModels();
  openFile(project.files[active] ? active : "index.js");
  renderTree();
  markDirty();
}
// The project's backend: its folder or .blend on disk, else this browser's storage.
const store = () => folder ?? blendFile ?? repo;
// The running scene's state into the project, as it will be saved or run again.
const running = () => frame && $("run-status").textContent === "Running";
// What a menu asks of the scene (a render, an export, a .blend), kept while it loads until it runs.
const commands = [];
const loading = () => /^(Preparing modules|Running createScene)/.test($("run-status").textContent);
const command = (type, payload) => { if (running()) toScene(type, payload); else if (loading()) commands.push([type, payload]); };
const takeScene = async () => { if (running()) ({ state: project.overrides, animation: project.animation, areas: project.settings.areas } = await sceneSnapshot()); };
// Before another project opens: whether the open one's unsaved changes may go, as Blender asks before closing a file.
const keepChanges = () => !dirty || confirm(`Discard the unsaved changes to ${project.name}?`);
// File > Save, as Blender saves: the project's files and its scene as a .blend, where it lives.
function save(label = "Save") {
  // Asked now, while the save's click or key still counts, as a write permission prompt needs it.
  const prepared = store().prepare?.();
  const work = async () => {
    if (!project) return;
    await prepared;
    await takeScene();
    const captured = structuredClone(project),
      generation = editGeneration;
    setState("saving");
    try {
      project.head = await store().commit(captured, project.head, label);
      if (generation === editGeneration) dirty = false;
      setState(dirty ? "unsaved" : "saved");
      // Auto Save skips a file saved since its edits.
      if (!dirty) frame?.contentWindow?.postMessage({ channel, type: "saved" }, location.origin);
      showUnsaved();
      await updateQuota();
      return project.head;
    } catch (e) {
      dirty = true;
      setState("error", e.message || String(e));
      throw e;
    }
  };
  saveQueue = saveQueue.catch(() => {}).then(work);
  return saveQueue;
}
// Ctrl S in the code editor: its file only.
async function saveActiveFile() {
  await folder.writeFile(active, project.files[active]);
  dirty = unsavedPaths().length > 0;
  setState(dirty ? "unsaved" : "saved");
  showUnsaved();
}
function showUnsaved() {
  renderTabs();
  explorer.dirty = unsavedPaths();
}
// Edits made to the folder outside the app, when the page regains focus or the browser reports them: files without
// unsaved edits here take the folder's, and a changed .blend reopens the project.
async function folderChanged() {
  if (!folder || busy) return;
  const unsaved = new Set(Object.keys(project.files).filter((path) => folder.saved(path) !== project.files[path].content));
  const { files, blend } = await folder.changes();
  let changed = false;
  for (const [path, file] of Object.entries(files)) {
    if (unsaved.has(path)) { log(`${path} changed on disk; your unsaved edits here are kept, and Save writes them over it.`, "warn"); continue; }
    if (file) project.files[path] = file;
    else if (path !== "index.js") delete project.files[path];
    changed = true;
  }
  if (blend && !dirty) return load(folder.id);
  if (blend) log("The .blend changed on disk; your unsaved scene edits are kept, and Save writes them over it.", "warn");
  if (!changed) return;
  tabs = tabs.filter((path) => project.files[path]);
  syncModels();
  openFile(project.files[active] ? active : "index.js");
  renderTree();
  scheduleTypes();
  if ($("auto-run").checked) run().catch(failure);
}
window.addEventListener("focus", () => folderChanged().catch(failure));
let observer = null;
function watchFolder() {
  observer?.disconnect();
  observer = null;
  if (!folder || typeof FileSystemObserver !== "function") return;
  let timer;
  observer = new FileSystemObserver(() => { clearTimeout(timer); timer = setTimeout(() => folderChanged().catch(failure), 300); });
  observer.observe(folder.root, { recursive: true }).catch(() => {});
}
// A place being chosen (a folder, browser storage): Blender's File Browser shows its .blend files to open one, or saves
// the scene there (when asked by Save or Save As, or from the place icon when it has none). The open file stays until
// then; cancelling leaves everything as it was. Returns a notice when there is nothing to open.
let choosing = null;
async function chooseIn(candidate, mode) {
  const scene = frame?.contentWindow?.__bylonder;
  if (!scene) throw Error("Blender's File Browser opens once the scene runs.");
  // With what is still being written there (a Save Copy).
  await saveQueue.catch(() => {});
  const blends = await candidate.blends();
  const saving = mode === "save" || mode === "saveAs" || (mode !== "open" && !blends.length);
  if (!saving && !blends.length) return "There is no .blend file there to open.";
  choosing = { ...candidate, files: () => blends };
  scene.invokeBlender(saving ? "bylonder.save_as_mainfile" : "bylonder.open_mainfile");
}
// A folder's project opened from its chosen .blend.
async function openFolder(opened) {
  await load(opened.id, true, opened);
  if (project.id !== opened.id) return;
  await rememberFolder(opened.root);
  choosePlace(project.id);
}
const folderChoice = (handle) => {
  const opened = createFolderRepository(handle);
  return {
    blends: () => opened.blends(),
    async open(path) {
      if (!path.endsWith(".blend") || !keepChanges()) return;
      dirty = false;
      await opened.useBlend(path);
      await openFolder(opened);
    },
    // Save As there: an empty folder takes the project's files too.
    async keep(path, bytes) {
      if (await opened.isEmpty()) {
        await takeScene();
        await opened.create(project.name, project.files);
      }
      await opened.useBlend(path, bytes);
      dirty = false;
      await openFolder(opened);
    },
  };
};
const chooseFolder = action(async (mode) => {
  const handle = await pickFolder();
  if (!handle) return CANCELLED;
  return chooseIn(folderChoice(handle), mode);
});
// A file or folder opened on an earlier visit: the browser asks for its permission again on a click (the top bar's
// Reconnect).
let waiting = null;
async function reconnectTo(handle, open) {
  if ((await writeAccess(handle)) === "granted") return open(handle).then(() => true);
  waiting = { handle, open };
  place.reconnect = handle.name;
  return false;
}
async function reconnectFolder(id) {
  const handle = await rememberedFolder(id.slice("folder:".length));
  return !!handle && reconnectTo(handle, (h) => openFolder(createFolderRepository(h)));
}
const reconnect = action(async () => {
  if (!waiting || (await writeAccess(waiting.handle, true)) !== "granted") return;
  const { handle, open } = waiting;
  waiting = null;
  place.reconnect = null;
  await open(handle);
});
// A project's .blend on disk, kept as its save target while it is open.
async function attachBlend(id) {
  const handle = await rememberedBlend(id);
  if (handle && project?.id === id) await reconnectTo(handle, async (h) => { blendFile = createBlendFile(repo, h, id); showStorage(); });
}
const leaveDisk = async () => {
  if (blendFile) await forgetBlend(blendFile.id);
  blendFile = null;
  place.reconnect = waiting = null;
};
// File > Open of a .blend on disk: it opens, and File > Save writes back to it. A browser without file access opens a
// copy of it.
const openBlendOnDisk = action(async () => {
  if (!canOpenFiles()) {
    const file = await pickBlendCopy();
    return file ? openBlend(file).then(() => undefined) : CANCELLED;
  }
  const handle = await pickBlend();
  if (!handle) return CANCELLED;
  // Asked while the open's click still counts, so Ctrl S writes the file without a prompt of its own.
  await writeAccess(handle, true).catch(() => {});
  const id = await openBlend(await handle.getFile());
  if (!id) return;
  await rememberBlend(id, handle);
  blendFile = createBlendFile(repo, handle, id);
  choosePlace(project.id);
  showStorage();
});
// Save As a new .blend on disk: the open file goes on there, under its name.
const saveBlendOnDisk = action(async () => {
  const handle = await pickNewBlend(project.name);
  if (!handle) return CANCELLED;
  if (folder) await copyToBrowserStorage();
  await rememberBlend(project.id, handle);
  blendFile = createBlendFile(repo, handle, project.id);
  project.name = handle.name.replace(/\.blend$/i, "");
  choosePlace(project.id);
  showStorage();
  await save();
  await updateProjects();
});
// A folder's project copied into browser storage, opened there.
async function copyToBrowserStorage() {
  await takeScene();
  const copy = await repo.create(project.name, structuredClone(project.files), projectExtras());
  dirty = false;
  await load(copy.id, true, repo);
}
// Browser storage chosen: its .blend files (projects with a scene) to open one, or Save As one there.
const useBrowserStorage = action((mode) => chooseIn({
  ids: new Map(),
  async blends() {
    const blends = [];
    for (const { id, name, head, updated } of await repo.list()) {
      const saved = await repo.load(id, head);
      const blend = projectBlend(saved);
      if (!blend) continue;
      let path = `${name}.blend`;
      for (let n = 2; this.ids.has(path); n++) path = `${name} (${n}).blend`;
      this.ids.set(path, id);
      blends.push([path, blend, updated]);
    }
    return blends;
  },
  async open(path) {
    if (!this.ids.has(path) || !keepChanges()) return;
    dirty = false;
    await forgetBlend(this.ids.get(path));
    await leaveDisk();
    await load(this.ids.get(path), true, repo);
    choosePlace(project.id);
  },
  async keep(path) {
    await leaveDisk();
    if (folder) await copyToBrowserStorage();
    project.name = path.split("/").pop().replace(/\.blend$/i, "");
    choosePlace(project.id);
    showStorage();
    await save();
    await updateProjects();
  },
}, mode));
// A folder from disk uploaded into browser storage as a new project, when it fits: one without index.js opens its .blend.
async function uploadProjectFolder() {
  const picked = await uploadFolder();
  if (!picked) return CANCELLED;
  await updateStorage();
  if (place.quota && picked.size > freeSpace())
    return `${picked.name} is ${megabytes(picked.size)}, more than the ${megabytes(freeSpace())} browser storage has free. Choose a folder on disk instead.`;
  const files = {};
  for (const [path, file] of picked.files) files[normalizePath(path)] = importedFile(path, new Uint8Array(await file.arrayBuffer()), file.type);
  const blend = Object.keys(files).find((path) => !path.includes("/") && path.endsWith(".blend"));
  files["index.js"] ??= blend ? textFile(blendProjectSource(blend)) : defaultFiles()["index.js"];
  validateFiles(files);
  if (!keepChanges()) return;
  dirty = false;
  await load((await repo.create(picked.name, files)).id);
  choosePlace(project.id);
}
// The scene's Auto Save and quit.blend (windowmanager/wm-autosave.js), kept in the place's recovery area.
const keepRecovery = ({ kind, bytes }) => store().recovery.write(kind === "quit" ? QUIT_BLEND : autosaveName(project.name), bytes);
// File > Recover: a recovery file's scene opened into the open project, unsaved, as Blender opens a recovered file
// under the name of the file it recovers.
async function recoverBlend(name) {
  const bytes = await store().recovery.read(name);
  if (!bytes) throw Error(`There is no ${name} to recover in ${store().label}.`);
  project.overrides = { ...project.overrides, blend: gzipBase64(bytes) };
  markDirty(false);
  await run({ keepScene: false });
}
const recoverLastSession = action(() => recoverBlend(QUIT_BLEND));
const recoverAutoSave = action(async () => {
  const saved = (await store().recovery.list()).filter((f) => f.name !== QUIT_BLEND);
  if (!saved.length) throw Error(`There are no Auto Save files in ${store().label} yet.`);
  openMenu(saved.map((f) => ({ label: f.name, icon: "file_blend", title: `Saved ${timeAgo(f.time)}`, run: action(() => recoverBlend(f.name)) })), { x: innerWidth / 2 - 120, y: 60 }, "Recover Auto Save");
});
// The place as the scene's File Browser sees it (windowmanager/wm-place.js): the project's files, a folder's .blend
// with them; a file written there joins the project, and a .blend chosen there opens.
window.bylonderPlace = {
  files: () => choosing?.files() ?? [...Object.entries(project.files).map(([path, file]) => [path, fileBytes(file)]), ...(folder?.savedBlend ? [[folder.blend, gunzipBase64(folder.savedBlend)]] : [])],
  keep: (path, bytes) => (choosing ? choosing.keep(path, bytes) : keepFile(path, bytes)).catch(failure),
  open: action((path) => (choosing ? choosing.open(path) : openInPlace(path))),
  get name() { return project.name; },
  // Where to keep files, asked when not chosen yet: whether there is a place.
  ensure: () => !!choosing || storageUI.ensurePlace("place"),
  // Around each browse: the place being chosen ends with the File Browser that showed it, once its choice is handed over.
  begin: () => choosing,
  done: (chose) => setTimeout(() => { if (choosing === chose) choosing = null; }),
};
// A file the scene wrote into the place: a library Main links from, a file saved or brought in in the File Browser. It
// is written at once, as a file on disk is, and leaves the open file's unsaved changes as they were; a folder's .blend
// written there is its File > Save.
async function keepFile(path, bytes) {
  if (folder && path === folder.blend) return save();
  const file = importedFile(path, bytes);
  project.files[normalizePath(path)] = file;
  if (folder) await folder.writeFile(path, file);
  // In browser storage, a version of the last saved project with the file, after the writes before it.
  else await (saveQueue = saveQueue.catch(() => {}).then(async () => {
    const saved = await repo.load(project.id);
    saved.files[path] = file;
    project.head = await repo.commit(saved, project.head, `Add ${path}`);
  }));
  syncModels();
  renderTree();
}
// A .blend of the place opened: a folder's becomes its .blend; one in browser storage opens as a project of its own.
async function openInPlace(path) {
  if (!folder) return openBlend(new File([fileBytes(project.files[path])], path.split("/").pop()));
  if (path === folder.blend) return;
  if (dirty && !confirm(`Discard the unsaved changes to ${folder.label}?`)) return;
  await folder.useBlend(path);
  dirty = false;
  await load(folder.id);
}
function showStorage() {
  Object.assign(place, { kind: store().kind, label: store().label });
  showPlaced(project.id, store() !== repo);
}
async function updateProjects() {
  const projects = [...(await repo.list()), ...(folder ? await folder.list() : [])];
  $("project").replaceChildren(
    ...projects.map((p) => {
      const option = document.createElement("option");
      option.value = p.id;
      option.textContent = p.name;
      return option;
    }),
  );
  if (project) $("project").value = project.id;
  file.name = project?.name ?? "";
  showTitle();
}
function renderScenes() {
  const select = $("scene");
  select.replaceChildren(...sceneList(project).map((scene) => Object.assign(document.createElement("option"), { value: scene.id, textContent: scene.name })));
  select.value = activeSceneId(project);
  $("scene-delete").disabled = sceneList(project).length < 2;
  const pinned = scenePinned(project, topbar.workspace().id);
  $("scene-pin").replaceChildren(iconEl(pinned ? "pinned" : "unpinned"));
  $("scene-pin").setAttribute("aria-pressed", String(pinned));
}
function postToScene(sceneId, type, payload) {
  const entry = sceneId === activeSceneId(project) ? (frame && { frame, channel }) : parked.get(sceneId);
  entry?.frame.contentWindow.postMessage({ channel: entry.channel, type, payload }, location.origin);
}
function renameSceneTo(sceneId, name) {
  renameScene(project, sceneId, name);
  const renamed = sceneList(project).find((scene) => scene.id === sceneId).name;
  if (renamed !== name) postToScene(sceneId, "scene-name", renamed);
  renderScenes();
  markDirty(false);
}
async function activateScene(sceneId) {
  const previous = activeSceneId(project);
  if (sceneId === previous) return;
  // The scene left keeps its edits, unsaved, in the project.
  await takeScene().catch(failure);
  switchScene(project, sceneId);
  if (scenePinned(project, topbar.workspace().id)) pinScene(project, topbar.workspace().id, true);
  if (frame && runData && frame.contentWindow.__bylonder?.bylonderPreferences()?.keep_scenes_loaded !== false) {
    frame.hidden = true;
    frame.contentWindow.postMessage({ channel, type: "suspend" }, location.origin);
    parked.set(previous, { frame, channel, runData });
    frame = null;
    runData = null;
  }
  renderScenes();
  markDirty(false);
  const loaded = parked.get(sceneId);
  if (loaded) {
    parked.delete(sceneId);
    if (frame) { frame.remove(); removeRun(runData.base).catch(console.warn); }
    ({ frame, channel, runData } = loaded);
    frame.hidden = false;
    frame.contentWindow.postMessage({ channel, type: "resume", payload: blenderOnly() }, location.origin);
    $("run-status").textContent = "Running";
    return;
  }
  await run({ keepParked: true, keepScene: false });
}
const newSceneTypes = [
  ["NEW", "New", "Add a new, empty scene with default settings"],
  ["EMPTY", "Copy Settings", "Add a new, empty scene, and copy settings from the current scene"],
  ["FULL_COPY", "Full Copy", "Make a full copy of the current scene"],
];
$("scene-actions").before(Object.assign(iconButton("unpinned", "Pin Scene to Workspace: remember the last used scene for the current workspace and switch to it whenever this workspace is activated again", () => {
  pinScene(project, topbar.workspace().id);
  renderScenes();
  markDirty(false);
}), { id: "scene-pin" }));
$("scene-actions").append(
  menuButton("", () => newSceneTypes.map(([type, label, title]) => ({ label, title, run: action(async () => {
    const id = addScene(project, type);
    await activateScene(id);
  }) })), { icon: "duplicate", className: "bl-icon-only", title: "New Scene" }),
  Object.assign(iconButton("x", "Delete Scene", action(async () => {
    const scene = sceneList(project).find((s) => s.id === activeSceneId(project));
    if (!confirm(`Delete scene "${scene.name}"?`)) return;
    const deleted = scene.id;
    const list = sceneList(project), index = list.findIndex((s) => s.id === deleted);
    await activateScene(list[index === 0 ? 1 : index - 1].id);
    const entry = parked.get(deleted);
    if (entry) { entry.frame.remove(); removeRun(entry.runData.base).catch(console.warn); parked.delete(deleted); }
    removeScene(project, deleted);
    renderScenes();
    markDirty(false);
  })), { id: "scene-delete" }),
);
$("scene").onchange = action((e) => activateScene(e.target.value));
$("scene").ondblclick = action(async () => {
  const scene = sceneList(project).find((s) => s.id === activeSceneId(project));
  const name = await askText("Rename Scene", "Name", scene.name);
  if (name) { renameSceneTo(scene.id, name); postToScene(scene.id, "scene-name", sceneList(project).find((s) => s.id === scene.id).name); }
});
async function load(id, autoRun = true, source = folder?.id === id ? folder : blendFile?.id === id ? blendFile : repo) {
  if (project && id !== project.id && !keepChanges()) return;
  // Read before the open file stops: one that cannot open leaves it as it was.
  const opened = await source.load(id);
  stop();
  folder = source.kind === "folder" ? source : null;
  blendFile = source.kind === "file" ? source : null;
  project = opened;
  if (source === repo) attachBlend(id).catch(failure);
  watchFolder();
  showStorage();
  renderScenes();
  dirty = false;
  editGeneration = 0;
  tabs = ["index.js"];
  viewStates.clear();
  for (const model of models.values()) model.dispose();
  models.clear();
  syncModels();
  openFile("index.js");
  topbar.setWorkspaces(project.settings.workspaces, project.settings.workspace);
  localStorage.setItem("bylonder-active-project", id);
  setState("saved");
  await updateProjects();
  scheduleTypes();
  if (autoRun) await run();
}
// Runs the project's code; the scene keeps its edits (keepScene), else opens as the project holds it.
async function run({ keepParked = false, keepScene = true } = {}) {
  if (!project) return;
  if (keepScene) await takeScene().catch(failure);
  if (!keepParked) unloadParked();
  const generation = ++runGeneration;
  clearTimeout(runTimer);
  $("run-status").textContent = "Preparing modules…";
  boot("Preparing the project", 0.1);
  performance.mark("bl:run");
  const next = await publishRun(structuredClone(project)).catch((error) => {
    $("run-status").textContent = "Run failed";
    throw error;
  });
  performance.mark("bl:published");
  if (generation !== runGeneration) {
    await removeRun(next.base);
    return;
  }
  const old = runData;
  frame?.remove();
  runData = next;
  channel = crypto.randomUUID();
  performance.mark("bl:frame");
  frame = document.createElement("iframe");
  frame.title = "Babylon scene";
  frame.allow = "fullscreen; clipboard-write; web-share";
  frame.addEventListener("load", (e) => dropZone.watch(e.target.contentWindow));
  frame.src = APP_BASE + "viewport.html?channel=" + encodeURIComponent(channel);
  $("frame-host").append(frame);
  $("run-status").textContent = "Running createScene…";
  boot("Loading the app's code", 0.15);
  if (old) removeRun(old.base).catch(console.warn);
}
// A new GPU Backend: the scene runs again on it as it is, its 3D Views as they look, and the `gpu` URL parameter gives
// way to the preference.
let carriedViews = null;
function switchBackend(views) {
  const url = new URL(location.href);
  url.searchParams.delete("gpu");
  history.replaceState(history.state, "", url);
  carriedViews = views;
  return run();
}
function unloadParked() {
  for (const entry of parked.values()) {
    entry.frame.remove();
    removeRun(entry.runData.base).catch(console.warn);
  }
  parked.clear();
}
function stop() {
  unloadParked();
  runGeneration++;
  commands.length = 0;
  frame?.remove();
  frame = null;
  if (runData) removeRun(runData.base).catch(console.warn);
  runData = null;
  $("frame-host").textContent = "";
  $("run-status").textContent = "Stopped";
}
function parkedMessage(sceneId, { type, payload }) {
  if (type === "snapshot-result") snapshotResult(payload);
  if (type === "console") log(payload.text, payload.level);
  if (type === "run-error") log(payload.message, "error");
  if (type === "animation") setSceneData(project, sceneId, { animation: payload });
  if (type === "rename-scene") renameSceneTo(sceneId, payload);
}
// The running scene's state now: { state: its .blend and the rest a save keeps, animation: its action and video edit,
// areas: its screens' areas as the workspaces show them }.
const sceneSnapshot = () => new Promise((resolve, reject) => {
  const requestId = crypto.randomUUID();
  const timer = setTimeout(() => { snapshotRequests.delete(requestId); reject(Error("Scene did not respond. Finish any active operation and retry.")); }, 5000);
  snapshotRequests.set(requestId, { resolve, reject, timer });
  frame.contentWindow.postMessage({ channel, type: "snapshot", payload: { requestId } }, location.origin);
});
function snapshotResult(payload) {
  const pending = snapshotRequests.get(payload.requestId);
  if (pending) { clearTimeout(pending.timer); snapshotRequests.delete(payload.requestId); payload.error ? pending.reject(Error(payload.error)) : pending.resolve(payload); }
}
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin) return;
  for (const [sceneId, entry] of parked)
    if (e.source === entry.frame.contentWindow && e.data?.channel === entry.channel) return parkedMessage(sceneId, e.data);
  if (
    !frame ||
    e.source !== frame.contentWindow ||
    e.data?.channel !== channel
  )
    return;
  const { type, payload } = e.data;
  if (type === "snapshot-result") snapshotResult(payload);
  if (type === "error") showError(payload);
  if (type === "rename-scene") renameSceneTo(activeSceneId(project), payload);
  if (type === "ready") {
    frame.contentWindow.postMessage(
      { channel, type: "init", payload: { ...runData, screen: topbar.screen(), workspace: topbar.workspace(), hasWorkspaces: !!project.settings.workspaces, areas: project.settings.areas, views: carriedViews } },
      location.origin,
    );
    carriedViews = null;
  }
  if (type === "text") textChanged(payload);
  // The scene of a .blend opened for the first time gives the project's its name, and its workspaces become the project's,
  // its active one shown, as Load UI does.
  if (type === "file-workspaces" && !project.settings.workspaces) {
    renameScene(project, activeSceneId(project), payload.scene);
    renderScenes();
  }
  if (type === "file-workspaces" && !project.settings.workspaces && payload.workspaces) {
    project.settings.workspaces = payload.workspaces.map(({ name, object_mode, areas, show_statusbar }) => [name, object_mode, {}, areas, show_statusbar]);
    project.settings.workspace = payload.active;
    topbar.setWorkspaces(project.settings.workspaces, payload.active);
    topbar.showScreen();
  }
  // A library Main links from (blenkernel/libraries.js), kept with the project.
  if (type === "library") keepFile(payload.path, payload.bytes).catch(failure);
  if (type === "missing-files") findMissingFiles(payload).catch(failure);
  if (type === "recovery") keepRecovery(payload).catch(failure);
  if (type === "preferences" && !payload.keep_scenes_loaded) unloadParked();
  if (type === "blender-only") showBlenderOnly(payload);
  if (type === "gpu-backend") switchBackend(payload.views).catch(failure);
  if (type === "running" || type === "run-error") requestAnimationFrame(() => requestAnimationFrame(() => { reveal(); setTimeout(code, 0); }));
  // A folder's project always has its .blend: one opened without it gets it once the scene runs.
  if (type === "running" && folder && !folder.savedBlend) save().catch(failure);
  if (type === "running") { topbar.connect(); $("run-status").textContent = "Running"; toScene("render-settings", renderSettings()); commands.splice(0).forEach((asked) => toScene(...asked)); }
  if (type === "run-error") {
    $("run-status").textContent = "Run failed";
    commands.length = 0;
    log(payload.message, "error");
  }
  if (type === "console") log(payload.text, payload.level);
  // Game code the Export editor's Game mode did not take (game-code.js): its error on its line, until a version of the file runs.
  if (type === "code-error") gameCodeError(payload);
  if (type === "edit-source") editSource(payload).catch(failure);
  if (type === "names") { blendNamesNow = payload; writeGameTypes(); }
  // A project file the scene wrote (package.json's licence, chosen in File > Export).
  if (type === "project-file") { project.files[payload.path] = textFile(payload.content); syncModels(); renderTree(); markDirty(false); }
  // The scene's animation as it reports it, kept for the next save; an edit of it comes as "changed".
  if (type === "animation") project.animation = payload;
  // An edit in the scene: the file has unsaved changes until File > Save.
  if (type === "changed") markDirty(false);
  if (type === "status") topbar.status(payload);
});
// types/blend.d.ts (space_export/game-types.js): the .blend's names, as the scene sends them, and the project's Ink knots;
// written where it changed, for a project with game code.
let blendNamesNow = null;
function writeGameTypes() {
  if (!blendNamesNow || !Object.keys(project.files).some((path) => /^src\/.+\.m?js$/.test(path))) return;
  const content = gameTypes({ ...blendNamesNow, knots: projectKnots(project.files) });
  if (project.files[TYPES_PATH]?.content === content) return;
  project.files[TYPES_PATH] = textFile(content);
  syncModels();
  renderTree();
  markDirty(false);
}
// Edit Source of a behaviour (Object properties > Behaviors): its file in the code editor at its defineBehavior call.
async function editSource({ path, name }) {
  if (!project.files[path]) return;
  await code();
  dock.show("code");
  openFile(path);
  const { line, column } = definitionAt(project.files[path].content, name);
  // The jump shows: `defineBehavior` selected, its line in the centre.
  editor.setSelection({ startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column + "defineBehavior".length });
  editor.revealLineInCenter(line);
  editor.focus();
}
function gameCodeError({ path, message, line = 1, column = 1 }) {
  const model = models.get(path);
  if (!monaco || !model) return;
  monaco.editor.setModelMarkers(model, "game", message ? [{ severity: monaco.MarkerSeverity.Error, message: `Not swapped into the game: ${message}`,
    startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: model.getLineMaxColumn(line) }] : []);
  if (message) log(`${path}:${line}: ${message}`, "error");
}
// A text the scene's Text Editor changed, created (content) or deleted (null): the project file follows.
function textChanged({ name, content }) {
  if (content === null) {
    if (name === "index.js") return;
    delete project.files[name];
    tabs = tabs.filter((path) => path !== name);
    if (active === name) openFile("index.js");
  } else if (project.files[name]?.content === content) return;
  else project.files[name] = textFile(content);
  syncModels();
  renderTabs();
  renderTree();
  markDirty(false);
}
async function showHistory() {
  $("version-list").replaceChildren();
  if (folder) $("version-list").textContent = "Versions of a project in a folder are kept by the folder's own tools, such as git.";
  for (const version of folder ? [] : await repo.history(project.id)) {
    const row = document.createElement("div");
    row.className = "version";
    const b = document.createElement("button");
    b.textContent =
      version.label + (version.rev === project.head ? " · current" : "");
    b.onclick = action(() => showDiff(version));
    const time = document.createElement("small");
    time.textContent = new Date(version.time).toLocaleString();
    row.append(b, time);
    $("version-list").append(row);
  }
}
async function showDiff(version) {
  await code();
  diffVersion = version;
  const past = await repo.load(project.id, version.rev);
  const old = past.files[active]?.content || "",
    current = project.files[active]?.content || "";
  closeDiff(false);
  diffModels = [
    monaco.editor.createModel(old, language(active)),
    monaco.editor.createModel(current, language(active)),
  ];
  diff.setModel({ original: diffModels[0], modified: diffModels[1] });
  $("editor-container").hidden = true;
  $("diff-container").hidden = false;
  $("diff-actions").hidden = false;
  $("diff-label").textContent = active + " · selected version ↔ working copy";
  diff.layout();
}
function closeDiff(clear = true) {
  if (!diff) return;
  diff.setModel(null);
  diffModels.forEach((m) => m.dispose());
  diffModels = [];
  $("editor-container").hidden = false;
  $("diff-container").hidden = true;
  $("diff-actions").hidden = true;
  if (clear) diffVersion = null;
  editor.layout();
}
async function restore() {
  if (!diffVersion) return;
  if (
    !confirm(
      "Restore the whole project to this snapshot? Current work is saved as history first.",
    )
  )
    return;
  await save();
  const previous = await repo.load(project.id, diffVersion.rev);
  project.files = previous.files;
  project.folders = previous.folders;
  project.settings = previous.settings;
  project.overrides = previous.overrides;
  project.animation = previous.animation || null;
  project.scenes = previous.scenes;
  project.scene = previous.scene;
  unloadParked();
  markDirty();
  await save("Restore " + diffVersion.rev.slice(0, 8));
  syncModels();
  openFile(project.files[active]?.kind === "text" ? active : "index.js");
  await showHistory();
  await run({ keepScene: false });
}
function download(bytes, name) {
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/zip" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function exportZip() {
  const files = {};
  for (const [path, file] of Object.entries(project.files)) files[path] = fileBytes(file);
  files[".workbench.json"] = strToU8(
    JSON.stringify(
      {
        name: project.name,
        folders: project.folders,
        settings: project.settings,
        animation: project.animation || null,
        overrides: project.overrides,
        ...storedScenes(project),
      },
      null,
      2,
    ),
  );
  download(zipSync(files), project.name.replace(/[^a-z0-9_-]/gi, "-") + ".zip");
}
function importedFile(path, bytes, mime) {
  if (
    /\.(?:[mc]?[jt]sx?|json|css|html|md|txt|glsl|wgsl|svg|yaml|yml|csv|d\.ts)$/i.test(
      path,
    )
  )
    return textFile(strFromU8(bytes));
  return binaryFile(bytes, mime);
}
async function importZip(file) {
  if (!keepChanges()) return;
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const files = {};
  let settings = {};
  for (const [path, bytes] of Object.entries(archive)) {
    if (path.endsWith("/")) continue;
    if (path === ".workbench.json") {
      settings = JSON.parse(strFromU8(bytes));
      continue;
    }
    normalizePath(path);
    files[path] = importedFile(path, bytes);
  }
  validateFiles(files);
  const created = await repo.create(
    settings.name || file.name.replace(/\.zip$/, ""),
    files,
    {
      folders: settings.folders || [],
      settings: settings.settings || {},
      animation: settings.animation || null,
      overrides: settings.overrides || {},
      ...(settings.scenes && { scenes: settings.scenes, scene: settings.scene }),
    },
  );
  await load(created.id);
}
async function updateQuota() {
  await updateStorage();
  $("quota").textContent = `${megabytes(place.usage)} / ${megabytes(place.quota)}${place.persisted ? ", durable" : ""}`;
}
const openRenderSettings = setupRenderSettings(value => {
  frame?.contentWindow.postMessage({channel,type:"render-settings",payload:value},location.origin);
  for (const entry of parked.values()) entry.frame.contentWindow.postMessage({channel:entry.channel,type:"render-settings",payload:value},location.origin);
});
$("render-settings").onclick = openRenderSettings;
document.addEventListener('dock-reset', () => {
  try { localStorage.removeItem(RUNTIME_LAYOUT_KEY); } catch {}
  frame?.contentWindow.postMessage({channel,type:'reset-layout'},location.origin);
});
document.querySelectorAll('[data-code-action]').forEach(button => button.onclick = () => code().then(() => { editor.focus(); editor.trigger('toolbar',button.dataset.codeAction,null); }));
document.querySelectorAll('#app-more button').forEach(button => button.addEventListener('click', () => { $("app-more").open = false; }));
const sharing = setupSharing({
  async capture(includeOverrides) {
    const projectId = project.id;
    let overrides = project.overrides;
    if (includeOverrides && frame && $("run-status").textContent === "Running") overrides = (await sceneSnapshot()).state;
    if(project.id !== projectId) throw Error('Project changed. Reopen Share.');
    return {project:structuredClone(project),overrides};
  },
  async importProject(payload) {
    if (!keepChanges()) return;
    const created = await repo.create(payload.name + ' shared', payload.files, {folders:payload.folders,settings:payload.settings,animation:payload.animation,overrides:payload.overrides,...(payload.scenes&&{scenes:payload.scenes,scene:payload.scene})});
    await load(created.id, false);
    dock.show('code');
    log('Shared project imported. Review index.js, then press Run.');
  }
});
$("share-project").onclick = () => sharing.open();
$("project").onchange = action((e) => load(e.target.value));
$("new-project").onclick = action(async () => {
  const name = blenderOnly() ? "Untitled" : await askText("New Project", "Name", "Untitled");
  if (!name || !keepChanges()) return;
  dirty = false;
  const created = await createNew(name);
  await load(created.id);
});
// File > Open of a .blend: a new project holding the file, whose code opens it (openBlend in @workbench/sdk), so
// Bylonder's edits are kept over it as over any project.
// beside: files that come with it, [path, bytes], kept next to it (its textures).
const openBlend = action(async (file, beside = []) => {
  if (!keepChanges()) return;
  dirty = false;
  const path = droppedPath(file.name);
  const files = { "index.js": textFile(blendProjectSource(path)), [path]: importedFile(path, new Uint8Array(await file.arrayBuffer())) };
  for (const [other, bytes] of beside) files[other] ??= importedFile(other, bytes);
  const created = await repo.create(file.name.replace(/\.blend$/i, ""), files);
  await load(created.id, true, repo);
  return created.id;
});
const droppedPath = (name) => normalizePath(name.replace(/[^\w. -]/g, "_"));
// Files dropped on the app, as Blender takes files dropped on its window: a .blend offers Open, Link and Append
// (wm.drop_blend_file), other files go to Blender's importer for their kind. Files dropped together are kept side by
// side in the place, so a .blend finds its textures.
const DROP_OPERATORS = [[/\.obj$/i, "wm.obj_import"], [/\.stl$/i, "wm.stl_import"], [/\.ply$/i, "wm.ply_import"], [/\.fbx$/i, "wm.fbx_import"],
  [/\.abc$/i, "wm.alembic_import"], [/\.usd[acz]?$/i, "wm.usd_import"], [/\.(png|jpe?g|webp|bmp|tga|tiff?|exr|hdr)$/i, "object.empty_image_add"]];
const dropFiles = action(async ({ files: dropped, x, y }) => {
  const files = await Promise.all(dropped.map(async (file) => [droppedPath(file.name), new Uint8Array(await file.arrayBuffer())]));
  const keepAll = async () => { for (const [path, bytes] of files) await keepFile(path, bytes); };
  const blend = files.find(([path]) => path.endsWith(".blend"));
  const scene = () => frame?.contentWindow?.__bylonder;
  if (blend) {
    const [path, bytes] = blend;
    const inScene = (idname) => action(async () => { await keepAll(); scene()?.invokeBlender(idname); });
    return openMenu([
      { label: "Open", icon: "file_folder", run: action(async () => (folder ? (await keepAll(), openInPlace(path)) : openBlend(new File([bytes], path), files.filter((f) => f !== blend)))) },
      { label: "Link...", icon: "link_blend", run: inScene("wm.link") },
      { label: "Append...", icon: "append_blend", run: inScene("wm.append") },
    ], { x, y }, path);
  }
  await keepAll();
  const runs = files.map(([path]) => [`/${path}`, DROP_OPERATORS.find(([kind]) => kind.test(path))?.[1]]).filter(([, idname]) => idname);
  scene()?.dropFiles(files.map(([path, bytes]) => [`/${path}`, bytes]), runs);
});
// The open .blend's missing external files (external-files.js), as the scene last reported them: looked for first in
// the project's own files, then in the folder the project found files in before, then in one the user picks or drops.
// What is found joins the project and the scene runs again with it.
let missingFiles = [];
async function findMissingFiles(missing, { ask = false } = {}) {
  missingFiles = missing;
  if (!missing.length && !ask) return;
  const external = await import("./external-files.js");
  const mapped = project.settings.external ?? {};
  const own = external.matchFiles(missing.map((ref) => ref.file).filter((file) => !mapped[file]), Object.keys(project.files));
  if (own.size && !ask) {
    project.settings.external = { ...mapped, ...Object.fromEntries(own) };
    markDirty(false);
    return run();
  }
  let added = 0;
  const adopt = async (folder) => {
    const found = external.matchFiles(missing.map((ref) => ref.file), [...folder.files.keys()]);
    const places = external.projectPaths(found, missing);
    for (const [file, path] of found) {
      project.files[places.get(file)] = binaryFile(new Uint8Array(await (await folder.files.get(path)()).arrayBuffer()));
      project.settings.external = { ...project.settings.external, [file]: places.get(file) };
    }
    if (found.size) { external.rememberFolder(project.id, folder.handle); renderTree(); markDirty(false); }
    added += found.size;
    missing = missing.filter((ref) => !found.has(ref.file));
    return { found: found.size, missing };
  };
  const remembered = await external.rememberedFolder(project.id);
  if (remembered && !ask && (await remembered.queryPermission({ mode: "read" })) === "granted") {
    await adopt(await external.folderOf(remembered));
    if (added) return run();
  }
  const { missingFilesDialog } = await import("../editors/interface/missing-files-dialog.js");
  await missingFilesDialog({
    missing, remembered: remembered?.name,
    search: async (source) => {
      if (source === "remembered") await remembered.requestPermission({ mode: "read" });
      const folder = source === "pick" ? await external.pickFolder() : source === "remembered" ? await external.folderOf(remembered) : await external.droppedFolder(source);
      return folder && adopt(folder);
    },
  });
  if (added) run();
}
// Footage is mounted where the example's .blend names it, beside itself (`external`, as Find Missing Files leaves it).
const createExample = async (example) => {
  const files = await example.files(), footage = Object.keys(files).filter((path) => path.startsWith("footage/"));
  return repo.create(example.title, files, { settings: {
    ...(example.workspaces && { workspaces: example.workspaces }),
    ...(footage.length && { external: Object.fromEntries(footage.map((path) => [`/${path}`, path])) }),
  } });
};
// A new file's project: Blender's startup file where the interface is Blender's alone, else Babylon's default scene.
const createNew = async (name = "Untitled") => (blenderOnly() ? repo.create(name, await startupFiles("General")) : repo.create(name, defaultFiles()));
const openExample = action(async (example) => {
  if (!keepChanges()) return;
  dirty = false;
  await load((await createExample(example)).id);
});
// A link to index.html#example=<id> (the docs' Open in Bylonder) opens that example as a new project. The hash leaves
// the address at once, keeping the entry's state, so Back never comes to it and opens the example again.
const linkedExample = () => {
  const { choice, rest } = splitHash(location.hash), example = examples.find(({ id }) => rest === `#example=${id}`);
  if (example) history.replaceState(history.state, "", location.pathname + location.search + choice);
  return example;
};
window.addEventListener("hashchange", () => {
  followAddress();
  toScene("address");
  const example = linkedExample();
  if (example) openExample(example);
});
// What a copy of the project keeps besides its files.
const projectExtras = () => structuredClone({ folders: project.folders, settings: project.settings, animation: project.animation || null, overrides: project.overrides, ...storedScenes(project) });
const renameProject = action(async (name) => {
  project.name = name;
  markDirty(false);
  await updateProjects();
});
async function createFile(path) {
  normalizePath(path);
  if (project.files[path]) throw Error(path + " already exists.");
  project.files[path] = textFile("");
  await folder?.writeFile(path, project.files[path]);
  syncModels();
  openFile(path);
  dock.show("code");
  markDirty();
}
async function createFolder(path) {
  normalizePath(path);
  if (project.files[path]) throw Error("A file exists at " + path);
  await folder?.createFolder(path);
  if (!project.folders.includes(path)) project.folders.push(path);
  renderTree();
  markDirty();
}
$("run").onclick = action(run);
$("stop").onclick = stop;
$("checkpoint").onclick = action(async () => {
  if (await storageUI.ensurePlace("save")) await save();
});
$("export").onclick = action(exportZip);
$("import").onclick = () => $("import-input").click();
$("import-input").onchange = action(async (e) => {
  if (e.target.files[0]) await importZip(e.target.files[0]);
  e.target.value = "";
});
$("upload").onclick = () => $("upload-input").click();
$("upload-input").onchange = action(async (e) => {
  for (const file of e.target.files) {
    const path = normalizePath(file.webkitRelativePath || file.name);
    if (path === "index.js")
      throw Error("Edit index.js in the editor; uploads cannot overwrite it.");
    if (project.files[path] && !confirm("Overwrite " + path + "?")) continue;
    project.files[path] = importedFile(
      path,
      new Uint8Array(await file.arrayBuffer()),
      file.type,
    );
  }
  syncModels();
  renderTree();
  markDirty();
  e.target.value = "";
});
$("layout").onclick = () => dock.openMenu();
$("request-persist").onclick = action(async () => {
  const granted = await navigator.storage.persist();
  log(
    granted
      ? "Durable storage granted."
      : "Browser declined durable storage. Export ZIP backups.",
    "warn",
  );
  await updateQuota();
});
$("files-tab").onclick = () => {
  $("file-tree").hidden = false;
  $("file-actions").hidden = false;
  $("version-list").hidden = true;
  $("files-tab").classList.add("active");
  $("history-tab").classList.remove("active");
};
$("history-tab").onclick = action(async () => {
  $("file-tree").hidden = true;
  $("file-actions").hidden = true;
  $("version-list").hidden = false;
  $("history-tab").classList.add("active");
  $("files-tab").classList.remove("active");
  await showHistory();
});
$("restore").onclick = action(restore);
$("close-diff").onclick = () => closeDiff();
for (const name of ["console", "problems", "types"])
  $(name + "-tab").onclick = () => {
    for (const id of ["console", "problems", "types"]) {
      $(id + "-content").hidden = id !== name;
      $(id + "-tab").classList.toggle("active", id === name);
    }
  };
$("clear-console").onclick = () => $("console-content").replaceChildren();
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    run().catch(failure);
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    saveFile();
  }
});
// Ctrl S: where to keep files asked first when not chosen yet; then the folder's file in the code editor, else its
// project, or browser storage's save.
const saveFile = action(async () => {
  if (!(await storageUI.ensurePlace("save"))) return;
  await (folder && editor?.hasTextFocus() ? saveActiveFile() : save());
});
const storageUI = mountStorageUI($("file-title"), file, {
  rename: renameProject,
  save: saveFile,
  download: () => command("save-blend", { name: project.name }),
  reconnect,
  open: openBlendOnDisk,
  saveAs: saveBlendOnDisk,
  folder: chooseFolder,
  browser: useBrowserStorage,
  upload: () => uploadProjectFolder().catch((e) => { failure(e); return e.message; }),
});
const dropZone = createApp(DropZone, { onDrop: dropFiles }).mount(document.body.appendChild(document.createElement("div")));
window.addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});
// Leaving the page: the session's quit.blend kept for Recover Last Session.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  frame?.contentWindow?.postMessage({ channel, type: "quit-blend" }, location.origin);
});
(async () => {
  try {
    // A first visit that loads once more for isolation (public/isolation.js) starts only on that load.
    await self.isolated;
    // The link leaves the address on that load too, and before the entry Back stays on is made.
    const example = linkedExample();
    installBack(window, { unsaved: () => dirty });
    repo = createRepository(await openOPFS());
    const projects = await repo.list();
    const last = localStorage.getItem("bylonder-active-project");
    // No active project on record (a first visit, or after Reset App): a new default scene, the projects kept as they are.
    let id = last;
    if (last && !projects.some((p) => p.id === id)) id = projects[0]?.id;
    if (example) id = (await createExample(example)).id;
    else if (!id) id = (await createNew()).id;
    const shared = splitHash(location.hash).rest.startsWith("#project=");
    if (last?.startsWith("folder:") && !example && !shared) {
      await load(id, false);
      if (!(await reconnectFolder(last))) await run();
    } else await load(id, !shared);
    await sharing.incoming();
    if (!last && !example && !shared) topbar.splash();
  } catch (e) {
    failure(e);
    if (!project) {
      $("fatal").hidden = false;
      $("fatal").textContent =
        "Workspace could not open.\n\n" +
        e.message +
        "\n\nYour existing browser files have not been replaced.";
    }
  }
})();


