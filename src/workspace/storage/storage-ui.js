// The top bar's file title (FileTitle.vue), its place menu, and the dialog asking where to keep files
// (StoragePrompt.vue), on the page's own actions.
import { createApp, h, ref, watchEffect } from "vue";
import { openMenu } from "../../editors/interface/menu.js";
import { place } from "../place.js";
import FileTitle from "./FileTitle.vue";
import StoragePrompt from "./StoragePrompt.vue";

// What a dialog action returns when its picker was cancelled: the dialog stays open.
export const CANCELLED = Symbol("cancelled");

// file: reactive { name, state, error, savedAt }; actions: rename(name), save(), download(), reconnect(), and the
// dialog's open(), saveAs(), folder(mode), browser(mode), upload(), each of which may return a notice to show
// instead of closing it, or CANCELLED to keep it open.
export function mountStorageUI(host, file, actions) {
  const placeMenu = (at) => {
    if (place.reconnect) return actions.reconnect();
    const change = { label: "Where to Keep Files...", icon: "file_folder", title: "Open or save a .blend on disk, a folder or this browser's storage", run: () => askPlace() };
    const download = { label: "Download .blend", icon: "import", title: "Save the current version as a .blend file to your downloads", run: actions.download };
    openMenu(place.kind === "opfs" ? [download, change] : [change], at);
  };
  // Blender Only shows it while the browser has to be asked for the file again, which no entry of Blender's does.
  watchEffect(() => host.toggleAttribute("data-bylonder", !place.reconnect));
  createApp({ render: () => h(FileTitle, { file, onRename: actions.rename, onSave: actions.save, onPlace: placeMenu }) }).mount(host);

  // Where to keep files, asked in a dialog: resolves once it closes, whether a place is chosen. `mode`: what was asked
  // (StoragePrompt.vue MODES): open, save or saveAs (where the file goes from now on), or place (the top bar's icon).
  function askPlace(mode = "place") {
    return new Promise((resolve) => {
      const dialog = Object.assign(document.createElement("dialog"), { className: "workbench-dialog bl-storage-dialog" });
      const notice = ref("");
      const choose = (name) => async () => {
        const result = await actions[name](mode);
        if (result === CANCELLED) return;
        notice.value = result ?? "";
        if (!notice.value) dialog.close();
      };
      const handlers = Object.fromEntries(["open", "saveAs", "folder", "browser", "upload"].map((name) => [`on${name[0].toUpperCase()}${name.slice(1)}`, choose(name)]));
      const app = createApp({ provide: { tipPortal: dialog }, render: () => h(StoragePrompt, { notice: notice.value, mode, ...handlers }) });
      app.mount(dialog.appendChild(document.createElement("div")));
      dialog.addEventListener("close", () => { app.unmount(); dialog.remove(); resolve(place.chosen); });
      dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  // A place for the open file, asked when it has none yet (`mode`: by what): whether there is one.
  const ensurePlace = (mode) => (place.chosen ? Promise.resolve(true) : askPlace(mode));
  return { askPlace, ensurePlace };
}
