// The top bar's file title (FileTitle.vue), its place menu, and the dialog asking where to keep files
// (StoragePrompt.vue), on the page's own actions.
import { createApp, h, ref } from "vue";
import { openMenu } from "../../editors/interface/menu.js";
import { place } from "../place.js";
import FileTitle from "./FileTitle.vue";
import StoragePrompt from "./StoragePrompt.vue";

// What a dialog action returns when its picker was cancelled: the dialog stays open.
export const CANCELLED = Symbol("cancelled");

// file: reactive { name, state, error, savedAt }; actions: rename(name), save(), download(), reconnect(), and the
// dialog's open(), saveAs(), folder(saving), browser(saving), upload(), each of which may return a notice to show
// instead of closing it, or CANCELLED to keep it open.
export function mountStorageUI(host, file, actions) {
  const placeMenu = (at) => {
    if (place.reconnect) return actions.reconnect();
    const change = { label: "Where to Keep Files...", icon: "file_folder", title: "Open or save a .blend on disk, a folder or this browser's storage", run: () => askPlace() };
    const download = { label: "Download .blend", icon: "import", title: "Save the current version as a .blend file to your downloads", run: actions.download };
    openMenu(place.kind === "opfs" ? [download, change] : [change], at);
  };
  createApp({ render: () => h(FileTitle, { file, onRename: actions.rename, onSave: actions.save, onPlace: placeMenu }) }).mount(host);

  // Where to keep files, asked in a dialog: resolves once it closes, whether a place is chosen. `saving`: Save As, where
  // the open file goes from now on (each choice saves it there).
  function askPlace(saving = false) {
    return new Promise((resolve) => {
      const dialog = Object.assign(document.createElement("dialog"), { className: "workbench-dialog bl-storage-dialog" });
      const notice = ref("");
      const choose = (name) => async () => {
        const result = await actions[name](saving);
        if (result === CANCELLED) return;
        notice.value = result ?? "";
        if (!notice.value) dialog.close();
      };
      const handlers = Object.fromEntries(["open", "saveAs", "folder", "browser", "upload"].map((name) => [`on${name[0].toUpperCase()}${name.slice(1)}`, choose(name)]));
      const app = createApp({ provide: { tipPortal: dialog }, render: () => h(StoragePrompt, { notice: notice.value, saving, ...handlers }) });
      app.mount(dialog.appendChild(document.createElement("div")));
      dialog.addEventListener("close", () => { app.unmount(); dialog.remove(); resolve(place.chosen); });
      dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  // A place for the open file, asked at its first save as Save As asks: whether there is one.
  const ensurePlace = () => (place.chosen ? Promise.resolve(true) : askPlace(true));
  return { askPlace, ensurePlace };
}
