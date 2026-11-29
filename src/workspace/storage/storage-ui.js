// The top bar's file title (FileTitle.vue), its place menu, and the dialog asking where to keep files
// (StoragePrompt.vue), on the page's own actions.
import { createApp, h, ref } from "vue";
import { openMenu } from "../../editors/interface/menu.js";
import { place } from "../place.js";
import FileTitle from "./FileTitle.vue";
import StoragePrompt from "./StoragePrompt.vue";

// file: reactive { name, state, error, savedAt }; actions: rename(name), save(), download(), reconnect(), and the
// dialog's folder(), browser(), upload(), each of which may return a notice to show instead of closing it.
export function mountStorageUI(host, file, actions) {
  const placeMenu = (at) => {
    if (place.reconnect) return actions.reconnect();
    const change = { label: "Where to Keep Files...", icon: "file_folder", title: "Choose a folder on disk or this browser's storage", run: () => askPlace() };
    const download = { label: "Download .blend", icon: "import", title: "Save the current version as a .blend file to your downloads", run: actions.download };
    openMenu(place.kind === "folder" ? [change] : [download, change], at);
  };
  createApp({ render: () => h(FileTitle, { file, onRename: actions.rename, onSave: actions.save, onPlace: placeMenu }) }).mount(host);

  // Where to keep files, asked in a dialog: resolves once a place is chosen (true) or the dialog closed (false).
  function askPlace() {
    return new Promise((resolve) => {
      const dialog = Object.assign(document.createElement("dialog"), { className: "workbench-dialog bl-storage-dialog" });
      const notice = ref("");
      let chosen = false;
      const choose = (name) => async () => {
        notice.value = (await actions[name]()) ?? "";
        if (!notice.value && place.chosen) { chosen = true; dialog.close(); }
      };
      const app = createApp({ provide: { tipPortal: dialog }, render: () => h(StoragePrompt, { notice: notice.value, onFolder: choose("folder"), onBrowser: choose("browser"), onUpload: choose("upload") }) });
      app.mount(dialog.appendChild(document.createElement("div")));
      dialog.addEventListener("close", () => { app.unmount(); dialog.remove(); resolve(chosen); });
      dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  // A place to keep files in, asked for when none was chosen yet: whether there is one.
  const ensurePlace = () => (place.chosen ? Promise.resolve(true) : askPlace());
  return { askPlace, ensurePlace };
}
