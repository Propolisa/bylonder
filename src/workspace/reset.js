import { mine } from "./site-storage.js";
// Reset App (Help > Reset App, {site}/reset/): what the app keeps in this browser goes (IndexedDB, local and session
// storage, caches and the service worker), and the app at `root` starts again clean. `projects`: the projects and their
// media in the origin's private file system go too; by default they are kept. Other sites on the origin keep theirs.
export async function resetApp({ root = new URL("./", location.href), projects = false } = {}) {
  const files = projects && await navigator.storage?.getDirectory?.();
  if (files) for await (const name of files.keys()) if (mine(name)) await files.removeEntry(name, { recursive: true }).catch(() => {});
  for (const { name } of (await indexedDB.databases?.()) ?? []) if (mine(name))
    await new Promise((done) => Object.assign(indexedDB.deleteDatabase(name), { onsuccess: done, onerror: done, onblocked: done }));
  for (const store of [localStorage, sessionStorage])
    for (const key of Array.from({ length: store.length }, (_, i) => store.key(i))) if (mine(key)) store.removeItem(key);
  for (const key of (await globalThis.caches?.keys()) ?? []) if (mine(key)) await caches.delete(key);
  for (const registration of (await navigator.serviceWorker?.getRegistrations()) ?? []) if (registration.scope === root.href) await registration.unregister();
  // The app's own service worker again before the restart, so the restarted page is cross-origin isolated at once and
  // public/isolation.js does not load it a second time while it starts.
  await navigator.serviceWorker?.register(new URL("workspace-sw.js", root), { scope: root.href }).then(() => navigator.serviceWorker.ready).catch(() => {});
  location.replace(root);
}

// Help > Reset App and the reset page: the confirmation, in the app's own dialog. `cancel`: what Cancel does (the page
// goes back to the app; in the app the dialog just closes).
export async function confirmReset({ root, cancel } = {}) {
  const { openDialog } = await import("./dialog.js");
  openDialog(() => import("./ResetDialog.vue"), { reset: (projects) => resetApp({ root, projects }), cancel });
}
