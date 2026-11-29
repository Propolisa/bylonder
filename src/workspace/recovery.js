// Blender's recovery files (wm_files.cc): the Auto Save timer's <name>_<pid>_autosave.blend and the quit.blend a session
// leaves, kept in a recovery area of the place the project lives in, as Blender keeps them in its temporary directory,
// never over the project's own file.
export const QUIT_BLEND = "quit.blend";

// The place's recovery folder (`dir` under its directory io, opfs.js).
export const recoveryArea = (io, dir) => ({
  async list() {
    const entries = await io.list(dir).catch((e) => { if (e.name === "NotFoundError") return []; throw e; });
    const files = await Promise.all(entries.filter((e) => e.kind === "file" && e.name.endsWith(".blend")).map(async ({ name }) => ({ name, file: await io.file(`${dir}/${name}`) })));
    return files.filter((f) => f.file).map(({ name, file }) => ({ name, size: file.size, time: file.lastModified })).sort((a, b) => b.time - a.time);
  },
  read: (name) => io.readBytes(`${dir}/${name}`),
  // Written by a worker, off the page's thread; the bytes move there.
  write: async (name, bytes) => {
    writer ??= new Worker(new URL("./recovery-worker.js", import.meta.url), { type: "module" });
    writer.postMessage({ directory: await io.directory(dir), name, bytes }, [bytes.buffer]);
  },
});
let writer = null;

// This tab's process id, as Blender names its autosave by its own (stable over reloads of the tab).
export function sessionPid() {
  try {
    const kept = Number(sessionStorage.getItem("bylonder-pid"));
    if (kept) return kept;
    const pid = 1000 + Math.floor(Math.random() * 99000);
    sessionStorage.setItem("bylonder-pid", pid);
    return pid;
  } catch {
    return 1;
  }
}
// wm_autosave_location's file name: the open file's name and the pid, or the pid alone for an unsaved file.
export const autosaveName = (name, pid = sessionPid()) => `${name ? name.replace(/[\\/:*?"<>|]/g, "_") + "_" : ""}${pid}_autosave.blend`;
