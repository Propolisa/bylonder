// Drives Bylonder's production build in Chromium, for the smoke tests and the visual parity harness.
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { variantItems } from "../../src/coverage/coverage.js";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { preview } from "vite";
import { GL_ARGS as gl, E2E_CHROME, E2E_ENGINE } from "./tools.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
// Playwright's Chromium is in .tools/ (npm run tools). Pyodide loads from its CDN, through the environment's proxy
// where one is set (Chromium bypasses it for the local server).
const playwright = createRequire(import.meta.url)("playwright");
const proxy = process.env.HTTPS_PROXY && { proxy: { server: process.env.HTTPS_PROXY, bypass: "localhost,127.0.0.1" } };
// CHROMIUM_CDP: a running Chromium to drive instead (e.g. one on the Windows side of WSL, on its GPU), started with
// --remote-debugging-port; closing the browser only disconnects from it.
// A caller's `args` add to the GL arguments, never replace them: without them Chromium may draw on another adapter (one
// with an 8192 texel limit, or SwiftShader) than the page's on the machine.
const withGl = (options = {}) => ({ ...proxy, executablePath: E2E_CHROME, ...options, args: [...gl, ...(options.args ?? [])] });
export const chromium = {
  launch: (options) => (process.env.CHROMIUM_CDP ? playwright.chromium.connectOverCDP(process.env.CHROMIUM_CDP) : playwright.chromium.launch(withGl(options))),
};
// Chromium's incognito contexts crash on file handles read back from IndexedDB (the Sequencer's media library): checks
// that reload with media open the app in a profile of its own.
async function persistentContext(options) {
  const profile = mkdtempSync(`${tmpdir()}/bylonder-profile-`);
  const context = await playwright.chromium.launchPersistentContext(profile, withGl(options));
  // Windows keeps the profile's files busy for a moment after the browser exits.
  context.on("close", () => { try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} });
  return context;
}

const mtime = (file) => statSync(root + file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const stale = () => {
  const built = mtime("dist/index.html");
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split(/\r?\n/);
  return files.some((file) => file && !/^(tests|tools)\/|\.md$/.test(file) && mtime(file) > built);
};

// Serves dist/ with vite preview, building it first when any app source file is newer (unless `build` is false: the
// production check tests the dist/ it is given). E2E_URL uses a running server instead.
export async function startServer({ build = true } = {}) {
  if (process.env.E2E_URL) return { url: process.env.E2E_URL, close() {} };
  if (!build && !mtime("dist/index.html")) throw Error("No dist/: run npm run build first");
  if (build && stale()) {
    console.log("Building dist/ ...");
    if (spawnSync("npm", ["run", "build"], { cwd: root, stdio: ["ignore", "ignore", "inherit"], shell: process.platform === "win32" }).status) throw Error("Build failed");
  }
  const server = await preview({ root, logLevel: "warn", preview: { port: 4320, strictPort: false } });
  return { url: server.resolvedUrls.local[0], close: () => server.close() };
}

// Opens Bylonder in a fresh browser context (fresh project storage), opens `example` from the splash (none: the new
// project's scene) and waits until the 3D Viewport shows the node `node`. Page and GPU errors of every frame land in `errors`.
// `link`: an example's id, opened by its #example= link instead of the splash. `video`: a directory to record the
// session to. `persistent`: a browser profile of its own instead of an incognito context. `touch`: a touch device
// (touch events, a coarse pointer, no hover). `init`: scripts (Playwright addInitScript arguments) every document of the
// context runs before its own. `place`: where files are kept as if the user had chosen it ("opfs"), or null to be asked
// (workspace/place.js). `fullResolution`: the 3D Views, the Export editor's game and page draw at full
// resolution, for checks of pixels and recordings; else at a quarter of it (the app's Viewport resolution setting), so a
// software renderer (CI) draws them many times faster, the UI around them unchanged.
export async function openApp(browser, url, { example = "Default Cube", node = "Cube", link, size = { width: 1600, height: 950 }, scale = 1, video, persistent, touch, init = [], place = "opfs", fullResolution = false } = {}) {
  const options = { viewport: size, deviceScaleFactor: scale, acceptDownloads: true, ...(touch && { hasTouch: true, isMobile: true }), ...(video && { recordVideo: { dir: video, size } }) };
  const context = await (persistent ? persistentContext(options) : browser.newContext(options));
  if (!fullResolution) await context.addInitScript(() => { try { localStorage.getItem("bylonder:render-resolution:v1") ?? localStorage.setItem("bylonder:render-resolution:v1", JSON.stringify({ mode: "custom", ratio: 4 })); } catch {} });
  if (place) await context.addInitScript(() => { try { localStorage.getItem("bylonder-place") ?? localStorage.setItem("bylonder-place", "assume"); } catch {} });
  for (const script of init) await context.addInitScript(script);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(process.env.E2E_STACKS ? error.stack : error.message));
  // Babylon warns of a GPU error no scope caught; on WebGPU it invalidates the frame's command buffer, so nothing draws.
  page.on("console", (message) => { if (message.type() === "error" || message.text().includes("WebGPU uncaptured error")) errors.push(message.text()); });
  const start = E2E_ENGINE ? `${url}${url.includes("?") ? "&" : "?"}gpu=${E2E_ENGINE}` : url;
  await page.goto(link ? `${start}#example=${link}` : start);
  const frame = () => page.frames().findLast((f) => f.url().includes("viewport.html") && !f.isDetached());
  const splash = page.locator("dialog.bl-splash");
  if (link) await page.waitForURL((url) => !url.hash);
  else if (example) {
    // The example's button where the splash shows it, else behind Examples…, once the splash shows either.
    const button = splash.getByRole("button", { name: example, exact: true }), more = splash.getByRole("button", { name: "Examples…" });
    await button.or(more).first().waitFor({ timeout: 60000 }).catch(() => { throw Error(`the splash showed neither ${example} nor Examples… within 60 s`); });
    if (!(await button.count())) await more.click();
    await button.click();
  }
  else {
    await splash.waitFor();
    await page.keyboard.press("Escape");
  }
  await page.waitForFunction((node) => {
    const w = document.querySelector('iframe[src*="viewport.html"]')?.contentWindow;
    return !!(w?.__bylonder?.editor && (!node || w.__bylonder.world.scene.getNodeByName(node)));
  }, node, { timeout: 180000 });
  // An application template (2D Animation) has workspaces of its own, without Layout.
  const layout = page.locator('[data-workspace="layout"]');
  if (await layout.waitFor({ state: 'attached', timeout: 10000 }).then(() => true, () => false)) await layout.evaluate((tab) => tab.click());
  const app = {
    page, context, errors, frame,
    // Evaluates fn(window.__bylonder, arg) in the 3D Viewport frame.
    bylonder: (fn, arg) => frame().evaluate(([source, arg]) => (0, eval)(source)(window.__bylonder, arg), [String(fn), arg]),
    // Resolves once the app has done what the last input started (__bylonder.settled).
    settled: () => frame().evaluate(() => window.__bylonder.settled()),
    // Waits until fn(window.__bylonder, arg) is truthy.
    until: (fn, arg, timeout = 15000) => frame().waitForFunction(([source, arg]) => (0, eval)(source)(window.__bylonder, arg), [String(fn), arg], { timeout }),
    locator: (selector) => frame().locator(selector),
    // The status bar's scene statistics, as numbers: { Verts, Faces, Tris, Objects: [selected, total], ... }.
    async stats() {
      const text = await page.locator("#scene-stats").textContent();
      // Blender's statistics leave Objects out when the scene has none (info_stats.cc).
      return { Objects: [0, 0], ...Object.fromEntries([...text.matchAll(/(\w+):([\d,]+)(?:\/([\d,]+))?/g)].map(([, key, a, b]) => {
        const n = (s) => Number(s.replaceAll(",", ""));
        return [key, b === undefined ? n(a) : [n(a), n(b)]];
      })) };
    },
    // A point of a 3D Viewport in page coordinates, given as fractions of its size; its center shows the Default Cube.
    async point(fx = 0.5, fy = 0.5, index = 0) {
      const box = await frame().locator(".viewport-canvas").nth(index).boundingBox();
      return [box.x + box.width * fx, box.y + box.height * fy];
    },
    hover: async (...args) => page.mouse.move(...(await app.point(...args))),
    click: async (...args) => page.mouse.click(...(await app.point(...args))),
    close: () => context.close(),
  };
  return app;
}

// What the scene window runs of Blender's own code once a first visit boots (the Blender Coverage view's run-time
// list), sorted, as JSON with an operator (describeOperators) or name a line, so a diff shows what changed.
// scripts/feature-docs.mjs --runtime saves it; npm run test:prod checks the saved copy.
export const BOOT = { example: null, node: "sphere" };
export async function runtimeCoverage(app) {
  const surface = JSON.parse(readFileSync(new URL("../../src/coverage/blender-surface.json", import.meta.url), "utf8"));
  const { operators, classes, variants } = await app.bylonder((b, items) => b.coverage(items), variantItems(surface));
  const lines = Object.entries({ operators, classes, variants }).map(([name, rows]) => `${JSON.stringify(name)}: [\n${[...new Set(rows.map((row) => JSON.stringify(row)))].sort().join(",\n")}\n]`);
  return `{\n${lines.join(",\n")}\n}\n`;
}
