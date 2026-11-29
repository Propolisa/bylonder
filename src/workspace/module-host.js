import { activeScene, sceneRecords } from "./scenes.js";
import { hash } from "./opfs.js";
import { fileBytes } from "./project-model.js";
import { esbuildService } from "./esbuild.js";
import { installFailure } from "../overrides/browser/service-worker-install.js";
export const RUN_CACHE = "babylon-workspace-runs-v1";
export const APP_BASE = new URL(import.meta.env.BASE_URL, location.href).pathname;
export async function ensureModuleHost() {
  if (!("serviceWorker" in navigator))
    throw Error(
      "Service workers are required to run native multi-file projects.",
    );
  const registration = await navigator.serviceWorker.register(APP_BASE + "workspace-sw.js", { scope: APP_BASE });
  await Promise.race([navigator.serviceWorker.ready, installFailure(registration)]);
  if (!navigator.serviceWorker.controller)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            Error("Module host did not gain control. Reload this page once."),
          ),
        10000,
      );
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
}
const mime = (path) =>
  ({
    js: "text/javascript",
    mjs: "text/javascript",
    ts: "text/javascript",
    tsx: "text/javascript",
    jsx: "text/javascript",
    json: "application/json",
    css: "text/css",
    html: "text/html",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    glb: "model/gltf-binary",
    gltf: "model/gltf+json",
    wasm: "application/wasm",
    txt: "text/plain",
    glsl: "text/plain",
  })[path.split(".").pop()] || "application/octet-stream";
async function transform(content, path) {
  if (!/\.(ts|tsx|jsx)$/.test(path) || path.endsWith(".d.ts")) return content;
  const service = await esbuildService();
  return (
    await service.transform(content, {
      loader: path.split(".").pop(),
      format: "esm",
      target: "es2022",
      sourcefile: path,
      sourcemap: "inline",
    })
  ).code;
}
export async function publishRun(project) {
  await ensureModuleHost();
  const run = crypto.randomUUID(),
    base = APP_BASE + "__workspace_run/" + run + "/";
  const cache = await caches.open(RUN_CACHE);
  for (const [path, file] of Object.entries(project.files)) {
    const body =
      file.kind === "binary"
        ? fileBytes(file)
        : await transform(file.content, path);
    await cache.put(
      new URL(base + path, location.origin),
      new Response(body, {
        headers: {
          "Content-Type": file.mime || mime(path),
          "Cache-Control": "no-store",
        },
      }),
    );
  }
  // Cache is a runtime delivery layer, not the durable source of truth.
  return {
    run,
    base,
    importmap: project.files["importmap.json"]?.content || '{"imports":{}}',
    animation: project.animation || null,
    remember: !!project.settings.remember,
    overrides: project.settings.remember ? project.overrides : {},
    external: project.settings.external ?? {},
    projectId: project.id,
    code: await hash(JSON.stringify(project.files)),
    // The scene this run builds, and every scene with its saved data so render jobs can build any of them.
    scene: activeScene(project),
    scenes: sceneRecords(project).map((s) => ({ ...s, overrides: project.settings.remember ? s.overrides : {} })),
    files: Object.keys(project.files),
    // The text files, Blender's texts (bpy.data.texts) in the scene's window.
    texts: Object.fromEntries(Object.entries(project.files).filter(([, file]) => file.kind === "text").map(([path, file]) => [path, file.content])),
  };
}
// Files (bytes by path) served under a run of their own, as a project's are; gives the run's URL base.
export async function publishFiles(files) {
  await ensureModuleHost();
  const base = APP_BASE + "__workspace_run/" + crypto.randomUUID() + "/", cache = await caches.open(RUN_CACHE);
  for (const [path, body] of Object.entries(files))
    await cache.put(new URL(base + path, location.origin), new Response(body, { headers: { "Content-Type": mime(path), "Cache-Control": "no-store" } }));
  return base;
}
export async function removeRun(base) {
  const cache = await caches.open(RUN_CACHE);
  for (const request of await cache.keys())
    if (new URL(request.url).pathname.startsWith(base))
      await cache.delete(request);
}
