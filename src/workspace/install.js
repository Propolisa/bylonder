// Bylonder installed as an app keeps its file and folder permissions between visits (Chrome's persistent permissions),
// so the storage dialog offers the install before files on disk are used.
import { ref } from "vue";

let offer = null;
export const installable = ref(false);
addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); offer = event; installable.value = true; });
addEventListener("appinstalled", () => { offer = null; installable.value = false; });
export async function install() {
  await offer?.prompt();
  offer = null;
  installable.value = false;
}
