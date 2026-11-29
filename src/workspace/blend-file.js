// A project saved to one .blend on disk (File System Access): kept in browser storage as any project (repository.js),
// and each File > Save also writes the scene's .blend through the file's handle, as desktop Blender writes it.
import { gunzipBase64 } from "../runtime/project-gzip.js";

export function createBlendFile(repo, handle, id) {
  return {
    ...repo,
    kind: "file",
    label: handle.name,
    id,
    handle,
    async commit(project, head, label) {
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
