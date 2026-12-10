// Everything Bylonder keeps in the browser is named for it. Project sites on one origin (propolisa.github.io) share
// their storage, so Bylonder reads, writes and resets only its own.
export const mine = (name) => name.startsWith("bylonder");
// Served below a path, as a github.io project site is, other apps may share this origin and its storage.
export const SHARED = globalThis.location && new URL("./", location.href).pathname !== "/";
export const SHARED_NOTE = " Other apps on this site share browser storage, so clearing the site's data deletes your projects with theirs: keep files in a Folder on disk, or download a .blend.";

// Names kept before that rule, moved over once.
const OLD_KEYS = [["workbench:", "bylonder:"], ["babylon-active-project", "bylonder-active-project"]];
const OLD_PROJECTS = "babylon-workspace-v1";
export const PROJECTS = "bylonder-workspace-v1";

export function adoptKeys(store = globalThis.localStorage) {
  try {
    for (const key of Array.from({ length: store.length }, (_, i) => store.key(i)))
      for (const [from, to] of OLD_KEYS) if (key.startsWith(from)) {
        const renamed = to + key.slice(from.length);
        if (store.getItem(renamed) === null) store.setItem(renamed, store.getItem(key));
        store.removeItem(key);
      }
  } catch { /* storage off */ }
}
adoptKeys();

async function copyInto(from, to) {
  for await (const [name, handle] of from.entries()) {
    if (handle.kind === "directory") await copyInto(handle, await to.getDirectoryHandle(name, { create: true }));
    else {
      const writer = await (await to.getFileHandle(name, { create: true })).createWritable();
      await writer.write(await handle.getFile());
      await writer.close();
    }
  }
}

// Projects move to their new folder; the old one goes only after every file is copied, so an interrupted move
// starts again from it.
const locked = (name, fn) => (globalThis.navigator?.locks ? navigator.locks.request(name, fn) : fn());
export const adoptFiles = (origin) => locked("bylonder-adopt", async () => {
  const old = await origin.getDirectoryHandle(OLD_PROJECTS).catch(() => null);
  if (old) {
    await copyInto(old, await origin.getDirectoryHandle(PROJECTS, { create: true }));
    await origin.removeEntry(OLD_PROJECTS, { recursive: true });
  }
});
