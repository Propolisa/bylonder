import { hash } from "./opfs.js";
import { validateProject } from "./project-model.js";
import { storedScenes } from "./scenes.js";
import { recoveryArea } from "./recovery.js";
// Projects kept in this browser (OPFS): each a chain of snapshots, autosaved as it changes.
export function createRepository(io) {
  // The open project's text as last saved, for an editor's dirty marker.
  let saved = new Map();
  const keep = (files) => (saved = new Map(Object.entries(files).map(([path, file]) => [path, file.content])));
  const read = async (path) => {
    const raw = await io.read(path);
    return raw ? JSON.parse(raw) : null;
  };
  const version = async (id, rev) =>
    read(`projects/${id}/versions/${rev}.json`);
  const api = {
    kind: "opfs",
    label: "Browser Storage",
    recovery: recoveryArea(io, "recovery"),
    saved: (path) => saved.get(path),
    async list() {
      let entries;
      try {
        entries = await io.list("projects");
      } catch (e) {
        if (e.name === "NotFoundError") return [];
        throw e;
      }
      const list = [];
      for (const entry of entries)
        if (entry.kind === "directory") {
          const meta = await read(`projects/${entry.name}/HEAD.json`);
          if (meta) list.push(meta);
        }
      return list.sort((a, b) => b.updated - a.updated);
    },
    async load(id, rev) {
      const meta = await read(`projects/${id}/HEAD.json`);
      if (!meta) throw Error("Project not found");
      const snapshot = await version(id, rev || meta.head);
      if (!snapshot) throw Error("Version not found");
      const files = {};
      for (const [path, digest] of Object.entries(snapshot.files)) {
        const file = await read(`objects/${digest}.json`);
        if (!file) throw Error("Missing file data: " + path);
        files[path] = file;
      }
      if (!rev) keep(files);
      return { id, head: meta.head, name: meta.name, ...snapshot, files };
    },
    async commit(project, expectedHead, label = "Autosave") {
      validateProject(project);
      return io.lock(project.id, async () => {
        const headPath = `projects/${project.id}/HEAD.json`;
        const previous = await read(headPath);
        if ((previous?.head || null) !== (expectedHead || null))
          throw Error(
            "CONFLICT: This project changed in another tab. Export your draft, then reload the project.",
          );
        const files = {};
        for (const [path, file] of Object.entries(project.files)) {
          const content = JSON.stringify(file);
          const digest = await hash(content);
          files[path] = digest;
          if (!(await io.read(`objects/${digest}.json`)))
            await io.write(`objects/${digest}.json`, content);
        }
        const remember = !!project.settings?.remember;
        const scenes = storedScenes(project);
        const state = {
          files,
          folders: project.folders || [],
          animation: project.animation || null,
          settings: project.settings || { remember: false },
          overrides: remember ? project.overrides || {} : {},
          // Other scenes of the project (scenes.js); scene edits are kept only with Remember Scene Edits, as above.
          ...(scenes.scenes && {
            scene: scenes.scene,
            scenes: scenes.scenes.map((s) => (s.overrides && !remember ? { ...s, overrides: {} } : s)),
          }),
        };
        const old = previous ? await version(project.id, previous.head) : null;
        if (
          label === "Autosave" &&
          old &&
          JSON.stringify(state) ===
            JSON.stringify({
              files: old.files,
              folders: old.folders,
              animation: old.animation || null,
              settings: old.settings,
              overrides: old.overrides,
              ...(old.scenes && { scene: old.scene, scenes: old.scenes }),
            }) &&
          previous.name === project.name
        )
          return keep(project.files), previous.head;
        const rev = crypto.randomUUID();
        const snapshot = {
          ...state,
          rev,
          parent: previous?.head || null,
          time: Date.now(),
          label,
        };
        await io.write(
          `projects/${project.id}/versions/${rev}.json`,
          JSON.stringify(snapshot),
        );
        await io.write(
          headPath,
          JSON.stringify({
            id: project.id,
            name: project.name,
            head: rev,
            updated: snapshot.time,
          }),
        );
        keep(project.files);
        return rev;
      });
    },
    async history(id) {
      const head = await read(`projects/${id}/HEAD.json`);
      const result = [];
      let rev = head?.head;
      const seen = new Set();
      while (rev && !seen.has(rev)) {
        seen.add(rev);
        const row = await version(id, rev);
        if (!row) break;
        result.push(row);
        rev = row.parent;
      }
      return result;
    },
    async create(name, files, extras = {}) {
      const project = {
        id: crypto.randomUUID(),
        name,
        files,
        folders: [],
        settings: { remember: false },
        overrides: {},
        ...extras,
      };
      project.head = await api.commit(project, null, "Initial version");
      return project;
    },
  };
  return api;
}
