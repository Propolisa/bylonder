import { adoptFiles, PROJECTS } from "./site-storage.js";
// Files under a directory handle by path: a folder on disk (File System Access) or this browser's OPFS, which both
// backends (repository.js, folder-repository.js) and their recovery areas read and write the same way.
export function directoryIO(root) {
  async function parent(path, create = false) {
    const parts = path.split("/");
    const name = parts.pop();
    let dir = root;
    for (const part of parts.filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create });
    return { dir, name };
  }
  const missing = (e) => { if (e.name !== "NotFoundError") throw e; return null; };
  const file = async (path) => {
    const { dir, name } = await parent(path);
    return (await dir.getFileHandle(name)).getFile();
  };
  return {
    root,
    // The directory at `path`, made where it is missing.
    async directory(path) {
      let dir = root;
      for (const part of path.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create: true });
      return dir;
    },
    file: (path) => file(path).catch(missing),
    read: (path) => file(path).then((f) => f.text()).catch(missing),
    readBytes: (path) => file(path).then(async (f) => new Uint8Array(await f.arrayBuffer())).catch(missing),
    // Writes text or bytes; returns the file's handle.
    async write(path, data) {
      const { dir, name } = await parent(path, true);
      const handle = await dir.getFileHandle(name, { create: true });
      const writer = await handle.createWritable();
      try {
        await writer.write(data);
        await writer.close();
      } catch (e) {
        await writer.abort().catch(() => {});
        throw e;
      }
      return handle;
    },
    async remove(path) {
      const { dir, name } = await parent(path);
      await dir.removeEntry(name, { recursive: true }).catch(missing);
    },
    async list(path = "") {
      let dir = root;
      for (const part of path.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part);
      const result = [];
      for await (const [name, handle] of dir.entries()) result.push({ name, kind: handle.kind });
      return result;
    },
  };
}

/** Content-addressed immutable snapshots; HEAD advances only after all writes close. */
export async function openOPFS() {
  if (!navigator.storage?.getDirectory)
    throw Error("This browser does not provide OPFS. Use a current browser over HTTPS.");
  const origin = await navigator.storage.getDirectory();
  await adoptFiles(origin);
  const root = await origin.getDirectoryHandle(PROJECTS, { create: true });
  return {
    ...directoryIO(root),
    async lock(id, fn) {
      if (!navigator.locks) throw Error("Web Locks are required for safe multi-tab saves.");
      return navigator.locks.request("bylonder-workspace:" + id, fn);
    },
  };
}
export async function hash(content) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}
