// A project saved to one .blend on disk (File System Access): kept in browser storage as any project (repository.js),
// and each File > Save also writes the scene's .blend through the file's handle, as desktop Blender writes it.
import { gunzipBase64 } from "../runtime/project-gzip.js";
import { writeAccess } from "./place.js";

// The open picker grants reading only. Writing is asked for once, as the save's click happens (a prompt needs it); a
// save without that grant fails before anything is written, so the project's history stays as it was.
const mayWrite = async (handle) => (await writeAccess(handle)) === "granted";
const askToWrite = async (handle) => (await mayWrite(handle)) || (await writeAccess(handle, true).catch(() => "denied")) === "granted";

export function createBlendFile(repo, handle, id) {
  return {
    ...repo,
    kind: "file",
    label: handle.name,
    id,
    handle,
    prepare: () => askToWrite(handle),
    async commit(project, head, label) {
      if (project.overrides?.blend && !(await mayWrite(handle)))
        throw Error(`No permission to save to ${handle.name}: allow it when the browser asks, or use File > Save As`);
      const saved = await repo.commit(project, head, label);
      const blend = project.overrides?.blend;
      if (blend) {
        const writer = await handle.createWritable();
        await writer.write(gunzipBase64(blend));
        await writer.close();
      }
      return saved;
    },
  };
}
