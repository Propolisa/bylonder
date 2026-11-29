// Production check: the built app (dist/) boots in headless Chromium without a page error or console error, runs the
// Blender operators and classes src/coverage/runtime.json lists, its
// topbar menus, the 3D View header menus and the context menus open with items, every workspace tab shows a screen in
// its object mode, the app is cross-origin isolated (Blender's threads) without the server's headers, examples made in
// Blender open with their objects in the scene sync, an #example= link opens its
// example, an exported page draws on WebGPU and the manual (docs.html) shows its feature pages with their media. CI runs it after the build and before
// deploying, since some failures only happen in the production build.
// usage: npm run build && npm run test:prod   (E2E_URL checks a running server instead)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { POSIX, stop } from "../../scripts/process-group.mjs";
import { BOOT, chromium, openApp, runtimeCoverage, startServer } from "./app.mjs";
import { fingers } from "./touch.mjs";
import { strFromU8, unzipSync } from "fflate";

// A page of an exported package: its tenth frame read back, how much of it is lit.
const WEBGPU_PAGE = `<!doctype html><canvas id="c" width="320" height="200" style="display:block"></canvas><script type="module">
import { createEngine, load } from './scene.js';
const engine = await createEngine(document.getElementById('c')), blend = await load(engine);
let frames = 0;
blend.scene.onAfterRenderObservable.add(async () => {
  if (++frames !== 10) return;
  const pixels = await engine.readPixels(0, 0, 320, 200);
  let lit = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 30) lit++;
  window.drawn = { webgpu: !!engine.isWebGPU, lit: lit / (pixels.length / 4) };
});
engine.runRenderLoop(() => blend.scene.render());
</script>`;
// A page of the world-up fixture: once its world has baked, the colour near its sphere's top and bottom (the camera is
// level with the sphere, 6 m away, with a vertical field of 0.8 rad).
const WORLD_UP_PAGE = `<!doctype html><canvas id="c" width="320" height="200" style="display:block"></canvas><script type="module">
import { createEngine, load } from './scene.js';
const engine = await createEngine(document.getElementById('c')), blend = await load(engine);
let frames = 0;
blend.scene.onAfterRenderObservable.add(async () => {
  if (++frames !== 90) return;
  const w = 320, h = 200, r = (1 / 6) / Math.tan(0.4) * (h / 2), pixels = await engine.readPixels(0, 0, w, h);
  // WebGPU reads the canvas in its own format, blue first where that is bgra8unorm.
  const bgra = engine.isWebGPU && navigator.gpu.getPreferredCanvasFormat() === 'bgra8unorm';
  // WebGL reads the canvas's rows bottom first, WebGPU top first.
  const row = (dy) => Math.round(h / 2 + (engine.isWebGPU ? -dy : dy) * r);
  const at = (dy) => { const i = (row(dy) * w + w / 2) * 4, rgb = Array.from(pixels.slice(i, i + 3)); return bgra ? rgb.reverse() : rgb; };
  window.sphere = { webgpu: !!engine.isWebGPU, top: at(0.75), bottom: at(-0.75) };
});
engine.runRenderLoop(() => blend.scene.render());
</script>`;
const TOPBAR = ["TOPBAR_MT_file", "TOPBAR_MT_edit", "TOPBAR_MT_render", "TOPBAR_MT_window", "TOPBAR_MT_help"];
const started = Date.now();
const steps = [];
// A step that hangs fails by its name, as CI would otherwise stop the whole check at its own limit, saying nothing.
const STEP_LIMIT = 10 * 60 * 1000;
const within = (ms, what, work) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};
// A node script in a process of its own, stopped with the processes it started once it runs longer than `ms`; on POSIX
// it first prints node's diagnostic report (its JavaScript stack and open handles), which says where it hung.
const REPORT = ["--report-on-signal", "--report-signal=SIGUSR2", "--report-filename=stdout", "--report-compact"];
function runNode(script, args, ms) {
  const child = spawn(process.execPath, [...(POSIX ? REPORT : []), script, ...args], { stdio: "inherit", detached: POSIX });
  const exited = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => (code === 0 ? resolve() : reject(new Error(`${script} exited with ${code ?? signal}`))));
  });
  return within(ms, script, exited).catch(async (error) => {
    if (child.exitCode !== null) throw error;
    if (POSIX) await new Promise((resolve) => { child.kill("SIGUSR2"); setTimeout(resolve, 3000); });
    stop(child);
    throw error;
  });
}
// Exported pages served from `dir`, in a browser of their own with the harness's flags that start WebGPU (this check's
// is launched with CHROMIUM_ARGS). Each browser call has its own limit, as a wedged GPU process hangs them silently.
const NO_WEBGPU = "the browser has no hardware WebGPU adapter";
async function pageBrowser(dir) {
  const { servePackages } = await import("../export-parity/look.mjs");
  writeFileSync(join(dir, "blank.html"), "<!doctype html>");
  const served = servePackages(dir), gpu = await within(60000, "chromium.launch", chromium.launch());
  const open = async (path) => {
    const page = await within(30000, "browser.newPage", gpu.newPage({ viewport: { width: 320, height: 200 } }));
    await page.goto(served.url(path), { timeout: 60000 });
    return page;
  };
  const closed = (page) => within(10000, "page.close", page.close());
  return {
    // A software adapter (SwiftShader) is none: CI's runners have no GPU, and pages drawing on WebGPU there hung the
    // check; the steps measure a GPU's drawing.
    async hardwareWebGPU() {
      const page = await open("blank.html");
      const hardware = (a) => !!a && !a.isFallbackAdapter && !a.info?.isFallbackAdapter && !/swiftshader/i.test(`${a.info?.vendor} ${a.info?.architecture}`);
      const found = await within(20000, "requestAdapter", page.evaluate(`Promise.race([navigator.gpu?.requestAdapter().then(${hardware}), new Promise((resolve) => setTimeout(resolve, 15000, false))])`));
      await closed(page);
      return found;
    },
    // What the page at `path` sets on window as `name` once drawn.
    async read(path, name) {
      const page = await open(path);
      const value = await (await page.waitForFunction((name) => window[name], name, { timeout: 180000 })).jsonValue();
      await closed(page);
      return value;
    },
    async close() {
      await within(10000, "browser.close", gpu.close()).catch((error) => console.log(`      ${error.message}`));
      served.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
// Whether the machine has a hardware GPU (pageBrowser's check), for steps that only a GPU runs in time.
async function hardwareGPU() {
  const pages = await pageBrowser(mkdtempSync(join(tmpdir(), "bylonder-gpu-")));
  try {
    return await pages.hardwareWebGPU();
  } finally {
    await pages.close();
  }
}
const step = async (name, fn) => {
  const at = Date.now();
  await within(STEP_LIMIT, `step "${name}"`, fn());
  steps.push(name);
  console.log(`ok    ${name} (${Date.now() - at} ms)`);
};

// Where two images (data URLs) differ: a summary, with both and their difference (differing pixels red) saved to
// test-results/<name>-{before,after,diff}.png, which CI keeps when a check fails.
async function pixelDifference(page, before, after, name) {
  const { differing, of, max, box, diff } = await page.evaluate(async ([a, b]) => {
    const load = async (url) => createImageBitmap(await (await fetch(url)).blob());
    const [x, y] = await Promise.all([load(a), load(b)]), { width, height } = x;
    const read = (image) => { const c = new OffscreenCanvas(width, height).getContext("2d"); c.drawImage(image, 0, 0); return c.getImageData(0, 0, width, height).data; };
    const p = read(x), q = read(y), image = new ImageData(width, height), box = [width, height, -1, -1];
    let differing = 0, max = 0;
    for (let i = 0; i < p.length; i += 4) {
      const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
      image.data.set(d ? [255, 0, 0, 255] : [p[i] / 3, p[i + 1] / 3, p[i + 2] / 3, 255], i);
      if (!d) continue;
      const px = (i / 4) % width, py = Math.floor(i / 4 / width);
      differing++; max = Math.max(max, d);
      [box[0], box[1], box[2], box[3]] = [Math.min(box[0], px), Math.min(box[1], py), Math.max(box[2], px), Math.max(box[3], py)];
    }
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d").putImageData(image, 0, 0);
    const blob = await canvas.convertToBlob(), reader = new FileReader();
    return { differing, of: width * height, max, box, diff: await new Promise((done) => { reader.onload = () => done(reader.result); reader.readAsDataURL(blob); }) };
  }, [before, after]);
  mkdirSync("test-results", { recursive: true });
  for (const [kind, url] of [["before", before], ["after", after], ["diff", diff]]) writeFileSync(`test-results/${name}-${kind}.png`, Buffer.from(url.split(",")[1], "base64"));
  return `${differing} of ${of} pixels differ (by up to ${max}) in x ${box[0]}..${box[2]}, y ${box[1]}..${box[3]}; test-results/${name}-*.png`;
}

// How many items the menu a button opens shows.
async function menuItems(where, button) {
  await where.locator(button).first().click();
  const items = where.locator(".bl-menu .bl-menu-item");
  await items.first().waitFor({ timeout: 10000 });
  return items.count();
}

// Hovers every item of the open menu, which runs its poll, and the items of the submenus that opens.
async function hoverItems(where) {
  for (const item of await where.locator(".bl-menu").first().locator(".bl-menu-item").all()) {
    if (!(await item.hover({ timeout: 3000 }).then(() => true, () => false))) continue;
    const submenu = where.locator(".bl-menu.submenu");
    if (await submenu.count()) for (const sub of await submenu.last().locator(".bl-menu-item").all()) await sub.hover({ timeout: 3000 }).catch(() => {});
  }
}

const server = await startServer({ build: false });
// CHROMIUM_ARGS reproduces CI here, e.g. --use-angle=swiftshader for its software rendering.
const browser = await chromium.launch({ args: process.env.CHROMIUM_ARGS?.split(" ") });
let app;
try {
  // The new project's scene, as a first visit opens it.
  await step("boots", async () => { app = await openApp(browser, server.url, BOOT); });
  const { page } = app;
  const noErrors = (what) => assert.deepEqual(app.errors, [], `page errors after ${what}`);
  // The feature pages' coverage counts (docs/features/index.json) are made from the saved run-time list.
  await step("run-time coverage list is saved", async () => {
    const saved = readFileSync(new URL("../../src/coverage/runtime.json", import.meta.url), "utf8");
    assert.ok(JSON.stringify(await runtimeCoverage(app), null, 1) + "\n" === saved, "the run-time coverage list changed: run node scripts/feature-docs.mjs --runtime");
  });
  noErrors("booting");
  // GitHub Pages sends no isolation headers: the site's service worker adds them, so Blender's module runs on threads.
  await step("cross-origin isolated for Blender's threads", async () => assert.ok(await app.frame().evaluate(() => crossOriginIsolated)));
  // Cycles (render/cycles.js) is fetched when the render engine becomes Cycles, so the site must serve it.
  await step("serves Cycles", async () => {
    const assets = readdirSync(new URL("../../dist/assets/", import.meta.url));
    for (const name of ["cycles.wasm", "cycles.zip"]) {
      const [base, extension] = name.split(".");
      const built = assets.find((file) => file.startsWith(`${base}-`) && file.endsWith(`.${extension}`));
      assert.ok(built, `${name} is not in the build: run npm run module before npm run build`);
      assert.ok((await fetch(new URL(`assets/${built}`, server.url), { method: "HEAD" })).ok, `the site does not serve ${built}`);
    }
  });

  for (const id of TOPBAR) {
    await step(`topbar ${id}`, async () => {
      assert.ok(await menuItems(page, `[data-blender="${id}"]`) > 0, `${id} has items`);
      if (id === "TOPBAR_MT_file") {
        // File > New: Blender's submenu of templates.
        await page.locator(".bl-menu .bl-menu-item", { hasText: /^New/ }).first().hover();
        await page.locator(".bl-menu.submenu .bl-menu-item").first().waitFor({ timeout: 10000 });
      }
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      noErrors(id);
    });
  }

  const frame = app.frame();
  const headerMenus = await frame.locator('.bl-pulldown[data-blender^="VIEW3D_MT_"]').evaluateAll((els) => [...new Set(els.map((el) => el.dataset.blender))]);
  assert.ok(headerMenus.length >= 4, `3D View header menus: ${headerMenus}`);
  for (const id of headerMenus) {
    await step(`3D View ${id}`, async () => {
      assert.ok(await menuItems(frame, `.bl-pulldown[data-blender="${id}"]`) > 0, `${id} has items`);
      await hoverItems(frame);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      noErrors(id);
    });
  }

  // Right click opens Blender's context menus through its keymaps: the 3D View's in Object and Edit Mode and the
  // Outliner's on an object's row.
  const contextMenu = async (name, [x, y], before = async () => {}) => {
    await step(`context menu ${name}`, async () => {
      await before();
      await page.mouse.move(x, y);
      await page.mouse.click(x, y, { button: "right" });
      await frame.locator(".bl-menu .bl-menu-item").first().waitFor({ timeout: 10000 });
      await hoverItems(frame);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      noErrors(name);
    });
  };
  const view = await frame.locator(".viewport-canvas").first().boundingBox(), center = [view.x + view.width / 2, view.y + view.height / 2];
  const selected = () => app.bylonder((b) => b.editor.selection.size);
  await step("a left click in the 3D View selects the object under it", async () => {
    await page.mouse.click(view.x + view.width * 0.95, view.y + view.height * 0.9);
    await app.settled();
    assert.equal(await selected(), 0, "a click on empty space deselects");
    await page.mouse.click(...center);
    await app.settled();
    assert.equal(await selected(), 1, "a click on the object selects it");
    noErrors("a 3D View click");
  });
  const selectFirst = () => app.bylonder((b) => { b.editor.selection.replace([b.world.objects.find((n) => n.getTotalVertices?.())]); b.editor.reconcile(); });
  await contextMenu("VIEW3D_MT_object_context_menu", center, selectFirst);
  await contextMenu("VIEW3D_MT_edit_mesh_context_menu", center, async () => {
    await page.mouse.move(...center);
    await page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
  });
  await page.keyboard.press("Tab");
  const outliner = await frame.locator(".bl-outliner-region").boundingBox();
  const row = await app.bylonder((b) => b.world.outliner.area.draw().draw.find((c) => c.op === "text" && c.text === b.world.objects.find((n) => n.getTotalVertices?.()).name).at);
  const rowAt = [outliner.x + row[0] + 5, outliner.y + outliner.height - row[1] - 4];
  await step("Outliner row click selects", async () => {
    await page.mouse.click(...rowAt);
    await app.settled();
    noErrors("an Outliner row click");
  });
  await contextMenu("OUTLINER_MT_object", rowAt);
  const header = await frame.locator(".dock-heading").first().boundingBox();
  await contextMenu("Header", [header.x + header.width - 40, header.y + header.height / 2]);
  await step("OBJECT_MT_move_to_collection", async () => {
    await selectFirst();
    await page.mouse.move(...center);
    await page.keyboard.press("m");
    await frame.locator(".bl-menu .bl-menu-item").first().waitFor({ timeout: 10000 });
    await hoverItems(frame);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    noErrors("OBJECT_MT_move_to_collection");
  });

  // Each workspace tab shows its screen and puts the active mesh in the workspace's object mode where Bylonder has that
  // mode, else leaves it in its mode, as ED_workspace_change does when a mode cannot be entered. A switch is checked
  // once the app has settled: leaving a mode and compiling a view's shaders take a while on a runner without a GPU.
  const MODES = { modeling: "EDIT", sculpting: "SCULPT", "uv-editing": "EDIT", "texture-paint": "TEXTURE_PAINT", animation: "POSE" };
  const meshModes = ["OBJECT", "EDIT", "SCULPT", "TEXTURE_PAINT"];
  let expected = "OBJECT";
  const tabs = await page.locator("#workspace-tabs [data-workspace]").evaluateAll((els) => els.map((el) => el.dataset.workspace));
  assert.ok(tabs.length >= 11, `workspace tabs: ${tabs}`);
  for (const id of [...tabs, "layout"]) {
    await step(`workspace ${id}`, async () => {
      await page.click(`[data-workspace="${id}"]`);
      await page.waitForFunction((id) => document.querySelector(`[data-workspace="${id}"]`)?.classList.contains("active"), id, { timeout: 30000 });
      await app.settled();
      // Its screen draws: editors of a visible size in the workspace.
      await page.waitForFunction(() => [...document.querySelectorAll("#workspace > *")].some((el) => el.offsetWidth > 100 && el.offsetHeight > 100), null, { timeout: 30000 });
      const mode = await app.bylonder((b) => b.editor.selection.nodes.at(-1)?.metadata?.wbMode ?? "OBJECT");
      const wanted = MODES[id] ?? "OBJECT";
      if (meshModes.includes(wanted)) expected = wanted;
      assert.equal(mode, expected, `object mode in ${id}`);
      noErrors(`switching to ${id}`);
    });
  }

  // A lost WebGL context, once the module's memory has grown: its restore draws the scene as before, and Blender's
  // images' textures (a byte and a float buffer) hold their pixels again, uploaded anew from Blender.
  await step("a lost WebGL context is restored from Blender", async () => {
    const texturePixels = () => app.bylonder(async (b) => {
      const read = async (name) => Array.from(await b.modules.imageTextures.imageTexture(b.modules.bpyRna.blendData().images.get(name), b.world.scene).readPixels());
      return [await read("Byte"), await read("Float")];
    });
    await app.bylonder((b) => {
      for (const [name, float] of [["Byte", false], ["Float", true]]) b.modules.bpyRna.blendData().images.new(name, 16, 16, true, float).generated_type = "UV_GRID";
    });
    // The view canvas's own pixels: the harness draws views at reduced resolution, and the browser's CSS upscale of a
    // restored canvas varies where its pixels do not.
    const canvas = frame.locator(".viewport-canvas").first(), pixels = await texturePixels(), viewPixels = () => canvas.evaluate((c) => c.toDataURL());
    await app.bylonder((b) => { b.runOperator("mesh.primitive_grid_add", { x_subdivisions: 500, y_subdivisions: 500 }); b.runOperator("object.delete", {}); });
    await app.settled();
    const drawn = await viewPixels();
    await app.bylonder((b) => new Promise((restored) => {
      const engine = b.world.scene.getEngine(), lose = engine._gl.getExtension("WEBGL_lose_context");
      engine.onContextRestoredObservable.addOnce(() => restored());
      engine.onContextLostObservable.addOnce(() => setTimeout(() => lose.restoreContext(), 0));
      lose.loseContext();
    }));
    await app.settled();
    assert.deepEqual(await texturePixels(), pixels, "the images' textures hold Blender's pixels");
    const after = await viewPixels();
    if (after !== drawn) assert.fail(`the 3D View draws as before: ${await pixelDifference(page, drawn, after, "context-loss")}`);
    noErrors("restoring the WebGL context");
  });

  // An export writes a float image's texture with straight alpha, Blender's pixels, though it is drawn premultiplied.
  await step("an export writes float images straight", async () => {
    const { written, straight, serialized } = await app.bylonder(async (b) => {
      const { blendData } = b.modules.bpyRna, { imageTexture, imageFile } = b.modules.imageTextures;
      const image = blendData().images.new("Half", 4, 4, true, true);
      image.generated_color = [1, 0.5, 0.25, 0.5];
      const texture = imageTexture(image, b.world.scene), data = imageFile(texture);
      const png = Object.assign(new Image(), { src: data }), canvas = Object.assign(document.createElement("canvas"), { width: 4, height: 4 });
      await png.decode();
      canvas.getContext("2d").drawImage(png, 0, 0);
      const buffer = texture._buffer;
      texture._buffer = data;
      const serialized = texture.serialize().base64String === data;
      texture._buffer = buffer;
      return { written: Array.from(canvas.getContext("2d").getImageData(0, 0, 1, 1).data), straight: Array.from(image.pixels).slice(0, 4), serialized };
    });
    assert.ok(serialized, "Texture.serialize writes the data");
    assert.ok(written.every((v, i) => Math.abs(v - straight[i] * 255) <= 2), `Blender's straight pixel ${straight}, written ${written}`);
  });

  // An exported page draws with WebGPU where the browser has it (tools.mjs starts Chromium's): its engine is WebGPU's
  // and its frame shows the scene, as a first frame drawn outside the engine's frame once left every page black there.
  // A browser without a hardware WebGPU adapter (CI's runners have no GPU, where the check hung the deploy) skips it.
  await step("an exported page draws on WebGPU", async () => {
    const [{ openExample }, { exportModule }, { bundledFiles }] = await Promise.all([import("../open-example.js"),
      import("../../src/io_scene_babylon/js-export.js"), import("../export-package.js")]);
    const { world, sync } = openExample("framed-print");
    sync.view();
    const files = { ...(await bundledFiles(await exportModule(world, { live: true, bundle: true }))), "index.html": WEBGPU_PAGE };
    const dir = mkdtempSync(join(tmpdir(), "bylonder-webgpu-"));
    for (const [path, data] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, "page", path)), { recursive: true });
      writeFileSync(join(dir, "page", path), data);
    }
    const pages = await pageBrowser(dir);
    try {
      if (!(await pages.hardwareWebGPU())) return console.log(`      skipped: ${NO_WEBGPU}`);
      const drawn = await pages.read("page/index.html", "drawn");
      assert.ok(drawn.webgpu, "the page's engine is WebGPU's");
      assert.ok(drawn.lit > 0.5, `its frame shows the scene (${(drawn.lit * 100).toFixed(0)}% of pixels lit)`);
    } finally {
      await pages.close();
    }
  });

  // A world lights an exported page's surfaces the right way up, on WebGL 2 and on WebGPU: a white sphere under a world
  // blue above the horizon and grey below takes the blue on its top and the grey on its bottom, as Blender lights it
  // (tests/fixtures/world-up.blend); the probe the world is baked into once swapped them.
  await step("a world lights an exported page the right way up", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bylonder-world-up-"));
    await runNode(fileURLToPath(new URL("./world-up-export.mjs", import.meta.url)), [dir], 5 * 60 * 1000);
    for (const target of ["WEBGL2", "WEBGPU"]) writeFileSync(join(dir, target, "index.html"), WORLD_UP_PAGE);
    const pages = await pageBrowser(dir);
    try {
      for (const target of ["WEBGL2", "WEBGPU"]) {
        if (target === "WEBGPU" && !(await pages.hardwareWebGPU())) { console.log(`      WebGPU skipped: ${NO_WEBGPU}`); continue; }
        const { webgpu, top, bottom } = await pages.read(`${target}/index.html`, "sphere");
        if (target === "WEBGPU" && !webgpu) { console.log("      WebGPU skipped: the browser draws with WebGL"); continue; }
        // Blue's lead over red: the sky's colour on top, the ground's grey below.
        const blueness = ([r, , b]) => b - r;
        assert.ok(blueness(top) > blueness(bottom) + 20, `${target}: the sphere's top takes the sky (top ${top}, bottom ${bottom})`);
      }
    } finally {
      await pages.close();
    }
  });

  // Examples made in Blender open with every object of Main in the scene sync, once (an armature left out of it was
  // invisible to every tool), and without a page error.
  for (const example of ["Rigged Character", "Sea Anemone"]) {
    await step(`example ${example}`, async () => {
      const opened = await openApp(browser, server.url, { example, node: example === "Rigged Character" ? "Rig" : "Tentacles" });
      try {
        await opened.settled();
        const problems = await opened.bylonder((b) => {
          const { scene, objects, mainSync } = b.world, authored = (n) => !n.name.startsWith("__");
          const nodes = [...scene.meshes, ...scene.transformNodes, ...scene.lights, ...scene.cameras].filter(authored);
          const names = nodes.map((n) => n.name);
          return [...objects.filter((n) => !mainSync.objectOf(n)).map((n) => `${n.name}: not in Main's sync`),
            ...[...new Set(names.filter((n, i) => names.indexOf(n) !== i))].map((n) => `${n}: two objects`)];
        });
        assert.deepEqual(problems, [], `${example}: objects`);
        // The rig and the body's shape keys on Babylon (mapped): Babylon morphs and skins the body (docs/runtimes.md).
        if (example === "Rigged Character") {
          const skeleton = await opened.bylonder((b) => {
            const node = (name) => b.world.objects.find((n) => n.name === name);
            b.modules.bpyRna.idStruct(b.world.mainSync.objectOf(node("Rig"))).bylonder.runtime = "MAPPED";
            // Its body's shape keys too, which Babylon morphs before it skins.
            b.modules.bpyRna.idStruct(b.world.mainSync.objectOf(node("Body"))).data.shape_keys.bylonder.runtime = "MAPPED";
            b.world.mainSync.view();
            return node("Body").skeleton?.name ?? null;
          });
          await opened.settled();
          assert.equal(skeleton, "Rig", "Rigged Character: the body skinned by Babylon");
        }
        assert.deepEqual(opened.errors, [], `${example}: page errors`);
      } finally {
        await opened.close();
      }
    });
  }
  // The café played on the exported page in the Export editor's Package mode, as the step below says.
  async function playCafe(opened) {
    await opened.bylonder((b) => { b.dock.show("export"); b.exports.area("export").actions.mode("PACKAGE"); });
    // The Export area alone, as large as the café's camera frames it.
    await opened.bylonder((b) => b.dock.maximize("export"));
    await opened.frame().getByRole("button", { name: "Reload" }).click();
    await opened.frame().locator('[data-section="export"]').getByText("Loaded").waitFor({ timeout: 300000 });
    const view = opened.frame().locator('#export-section iframe[title="Export"]'), page = view.contentFrame();
    await page.locator("canvas").waitFor();
    await page.locator("canvas").evaluate((canvas) => new Promise((resolve) => { const wait = () => (window.blend?.game ? resolve() : setTimeout(wait, 100)); wait(); }));
    const box = await view.boundingBox();
    await opened.page.mouse.click(box.x + box.width / 2, box.y + box.height - 10);
    // The café as the page plays it, read from its game: where a place over the counter (at the hand's height) is on
    // the page, by the page's own camera (the cup, or the near side of the waiting rock's top), whether the hand is over
    // the cup (outlined) or holds it, and the rocks served. Each input waits for the game to reach the state it needs,
    // never for a time, so a slow page plays the same; a rock that leaves meanwhile is followed
    // by the next.
    const cafe = () => page.locator("canvas").evaluate((canvas) => {
      const scene = window.blend.scene, game = window.blend.game.world, instances = [...game.instances.values()];
      const cup = instances.find((i) => i.definition.name === "Cup"), rock = instances.find((i) => i.definition.name === "Rock" && i.state.mood === "waiting");
      const barista = instances.find((i) => i.definition.name === "Barista")?.handlers;
      const engine = scene.getEngine(), w = engine.getRenderWidth(), h = engine.getRenderHeight(), r = canvas.getBoundingClientRect();
      const project = (at) => {
        const p = at.constructor.Project(at, scene.getTransformMatrix().constructor.Identity(), scene.getTransformMatrix(), scene.activeCamera.viewport.toGlobal(w, h));
        return [r.left + (p.x * r.width) / w, r.top + (p.y * r.height) / h];
      };
      const onPage = (instance, nearSide) => {
        if (!instance) return null;
        const { min, max } = instance.entity.node.getHierarchyBoundingVectors(true), V = min.constructor;
        const at = new V((min.x + max.x) / 2, 1.12, (min.z + max.z) / 2);
        if (nearSide) {
          const toward = scene.getTransformNodeByName("Barista DEF-upper_arm.R").getAbsolutePosition().subtract(at);
          toward.y = 0;
          at.addInPlace(toward.normalize().scale(0.2));
        }
        return project(at);
      };
      // The machine's button, from its side and through it: a slap.
      const button = scene.getNodeByName("Machine Button").getAbsolutePosition(), at = (dx) => project(button.add(new button.constructor(dx, 0.02, 0)));
      const doing = instances.find((i) => i.definition.name === "Machine")?.handlers.doing;
      return { cup: onPage(cup), rock: onPage(rock, true), over: !!cup?.entity.node.renderOutline, holding: !!barista?.holding,
        slap: [at(0.25), at(-0.05)], brewing: doing !== "idle" && doing !== "blocked", served: game.game.get({ name: "Shift" })?.save().served ?? 0 };
    });
    const until = async (what, done, act, seconds = 240) => {
      const end = Date.now() + seconds * 1000;
      for (let state = await cafe(); !done(state); state = await cafe()) {
        if (Date.now() > end) throw new Error(`The café's ${what}, not within ${seconds} s: ${JSON.stringify(state)}`);
        await act?.(state);
        await opened.page.waitForTimeout(250);
      }
    };
    const move = async (at) => at && opened.page.mouse.move(box.x + at[0], box.y + at[1], { steps: 5 });
    let swing = 0;
    await until("brew, started by a slap on its button", (s) => s.brewing, async (s) => { await move(s.slap[swing++ % 2]); await opened.page.waitForTimeout(500); });
    await until("cup on the tray, under the hand", (s) => s.over, (s) => move(s.cup));
    await opened.page.mouse.down();
    await until("cup in the hand", (s) => s.holding);
    // The rock admires, spills and leaves, which the shift counts.
    await until("cup set down on a waiting rock", (s) => s.served > 0, async (s) => {
      await move(s.rock);
      // Over the rock, let go; a cup that landed short (a rock gone meanwhile) is taken again.
      if (s.holding && s.rock) { await opened.page.waitForTimeout(1500); await opened.page.mouse.up(); }
      else if (!s.holding && s.over) await opened.page.mouse.down();
      else if (!s.holding) await move(s.cup);
    });
    await opened.page.mouse.up();
  }
  // An exported page plays the project's game as Game mode does (docs/sdk-model.md, Game code): Package mode's
  // page, written by the app's own export with game.js built in the browser, takes the café's mouse; the barista's hand
  // slaps the machine's button, takes the mug it brews onto its tray and sets it down on the waiting rock, which the
  // shift counts.
  await step("an exported page plays the project's game", async () => {
    // Playing it takes a hardware GPU: in software (CI) the page draws too slowly to play within the step's limit, and the
    // headless café test (npm test) plays the game's logic there; the export is checked either way.
    const gpu = await hardwareGPU();
    const opened = await openApp(browser, server.url, { link: "rock-hard-cafe", node: "Rock" });
    try {
      if (!gpu) console.log(`      play skipped: ${NO_WEBGPU}`);
      else await playCafe(opened);
      // A project whose package.json states no licence: File > Export asks for one, writes it there and ships game.js
      // under it.
      await opened.bylonder((b) => { const { files } = b.world.project; files.splice(files.indexOf("package.json"), 1); });
      await opened.page.click('[data-blender="TOPBAR_MT_file"]');
      await opened.page.getByRole("menuitem", { name: /^Export/ }).first().hover();
      await opened.page.getByRole("menuitem", { name: "JavaScript (.zip)" }).click();
      const dialog = opened.frame().locator('[role="dialog"][aria-label^="Export"]');
      await dialog.getByRole("button", { name: "Game Code Licence: Not Stated, inherited" }).click();
      await opened.frame().getByRole("menuitem", { name: "Apache 2.0" }).click();
      const download = opened.page.waitForEvent("download", { timeout: 300000 });
      await dialog.getByRole("button", { name: "Export" }).click();
      const chunks = [];
      for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
      const zip = unzipSync(Buffer.concat(chunks));
      assert.match(strFromU8(zip["game.js"]).split("\n")[0], /licensed Apache-2\.0/, "game.js ships under the chosen licence");
      assert.match(strFromU8(zip["THIRD-PARTY.md"]), /## inkjs/);
      assert.equal(await opened.bylonder((b) => b.world.project.license()), "Apache-2.0", "the licence is written to package.json");
      assert.deepEqual(opened.errors, [], "page errors");
    } finally {
      await opened.close();
    }
  });

  // The docs' Open in Bylonder link (index.html#example=<id>) opens its example without the splash.
  // The café played by touch in the editor's Game area, as on the owner's phone: the window's touch layer leaves the
  // game's canvas its own fingers, so holding the left half lights Grab and holds it, and a drag on the right half moves
  // the hand (before, every finger became the window's mouse: a hold a right click, two fingers a camera gesture).
  await step("the Game area's café plays by touch", async () => {
    const gpu = await hardwareGPU();
    const opened = await openApp(browser, server.url, { link: "rock-hard-cafe", node: "Rock", size: { width: 412, height: 915 }, scale: 2.625, touch: true });
    try {
      if (!gpu) { console.log(`      play skipped: ${NO_WEBGPU}`); return; }
      const touch = fingers(opened.page);
      const center = async (locator) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
      // Play tapped in the Game area's header, as the owner does: the game in Focus Mode.
      await opened.bylonder((b) => { b.dock.show("export"); b.exports.area("export").actions.mode("GAME"); });
      await touch.tap(await center(opened.frame().locator('button[title^="Play the scene"]')));
      await opened.until((b) => b.game.drawing && !!b.game.world, null, 240000);
      const game = () => opened.bylonder((b) => {
        const scene = b.game.blend.scene, grab = scene.textures.find((t) => t.name === "Touch")?.getControlByName("Grab");
        const barista = [...b.game.world.instances.values()].find((i) => i.definition.name === "Barista").handlers;
        return { lit: grab?.background, palm: barista.palm.getAbsolutePosition().asArray() };
      });
      const canvas = () => opened.frame().locator("#export-section canvas").boundingBox();
      // The game's own fingers, with no "Click to play" step on a touch screen: a hold on the left half lights Grab,
      // a drag on the right half moves the hand.
      const plays = async (where) => {
        const box = await canvas(), at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
        assert.equal(await opened.frame().getByText("Click to play").count(), 0, `${where}: no click-to-play step on a touch screen`);
        await touch.tap(at(0.75, 0.75));
        await opened.page.waitForTimeout(500);
        const before = await game();
        await touch.send("touchStart", [[...at(0.2, 0.85), 7]]);
        await opened.page.waitForTimeout(1000);
        assert.notEqual((await game()).lit, before.lit, `${where}: holding the left half lights Grab (no press-and-hold of the window's)`);
        await touch.send("touchEnd", []);
        await touch.drag(at(0.75, 0.75), at(0.6, 0.6), { steps: 12, interval: 30 });
        await opened.page.waitForTimeout(1500);
        const after = await game();
        assert.ok(Math.hypot(after.palm[0] - before.palm[0], after.palm[2] - before.palm[2]) > 0.05, `${where}: a drag on the right half moves the hand: ${before.palm} to ${after.palm}`);
      };
      // An upright phone shows the café from behind the barista, never rolled: the waiting rock up the screen above
      // him, from Play on (the owner saw the view turned against the page). The board's Orientation locks the screen
      // where it can, and else asks to turn the phone.
      const view = () => opened.bylonder((b) => {
        const scene = b.game.blend.scene, camera = scene.activeCamera, engine = scene.getEngine(), V = camera.position.constructor;
        const node = (name) => [...b.game.world.instances.values()].find((i) => i.definition.name === name)?.entity.node;
        const screen = (n) => V.Project(n.getAbsolutePosition(), scene.getTransformMatrix().constructor.Identity(), scene.getTransformMatrix(), camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()));
        const barista = screen(node("Barista")), rock = screen(node("Rock")), up = camera.getDirection(V.Up());
        return { above: barista.y - rock.y, height: engine.getRenderHeight(), roll: Math.abs(up.x) };
      });
      for (let i = 0; i < 4; i++) {
        await opened.page.waitForTimeout(500);
        const { above, height, roll } = await view();
        assert.ok(above > height * 0.05 && roll < 0.01, `an upright phone shows the rock up the screen from the barista, unrolled (${(i + 1) / 2} s after Play): ${above} px above, roll ${roll}`);
      }
      const orientation = (set) => opened.bylonder((b, set) => {
        const handle = b.game.world.game.get({ name: "Orientation" });
        if (set) handle.orientation = set;
        return { orientation: handle.orientation, hinted: handle.hinted };
      }, set);
      for (const [set, hinted] of [["Landscape", true], ["Portrait", false], ["Auto", false]]) {
        await orientation(set);
        await opened.page.waitForTimeout(300);
        assert.deepEqual(await orientation(), { orientation: set, hinted }, `Orientation ${set} ${hinted ? "asks to turn the phone where the screen cannot be locked" : "needs no turn"}`);
      }
      await plays("in Focus Mode");
      // Back to the layout: the area still belongs to the game's fingers.
      await opened.page.evaluate(() => history.back());
      await opened.until((b) => !b.dock.focused);
      await plays("in the layout");
      assert.deepEqual(opened.errors, [], "page errors");
    } finally {
      await opened.close();
    }
  });

  await step("example link #example=lava", async () => {
    const opened = await openApp(browser, server.url, { link: "lava", node: "Sphere" });
    try {
      assert.equal(await opened.page.locator("dialog.bl-splash[open]").count(), 0, "no splash");
      assert.deepEqual(opened.errors, [], "page errors");
    } finally {
      await opened.close();
    }
  });

  // Render Image of the Shader Node Gallery draws the sun's shadows on its floor: the floor band below the spheres is
  // dark where the cube, sphere, rod and torus shade it (a blended caster in the map once hid every shadow there).
  await step("Render Image of the Shader Node Gallery draws its floor shadows", async () => {
    const opened = await openApp(browser, server.url, { link: "shader-gallery", node: null });
    try {
      const result = opened.frame().locator(".render-result");
      await opened.page.click('[data-blender="TOPBAR_MT_render"]');
      await opened.page.getByRole("menuitem", { name: "Render Image" }).click();
      await result.locator("[data-status]").filter({ hasText: /^(Finished|Render failed)/ }).waitFor({ timeout: 120000 });
      const shaded = await opened.frame().evaluate(() => {
        const canvas = document.querySelector(".render-result canvas"), { width, height } = canvas;
        const { data } = canvas.getContext("2d").getImageData(0, Math.round(height * 0.86), width, Math.round(height * 0.11));
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) if (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] < 150) dark++;
        return dark / (data.length / 4);
      });
      // The objects alone darken 7% of the band; with their shadows, 24%.
      assert.ok(shaded > 0.15, `the floor band's dark share ${shaded.toFixed(3)}`);
      assert.deepEqual(opened.errors, [], "page errors");
    } finally {
      await opened.close();
    }
  });

  // Picking Cycles after a render (whose memory the page then reuses) loads it on every thread (port/side-modules.js),
  // and Properties shows its panels without further input.
  await step("Cycles loads after a render and shows its panels", async () => {
    const opened = await openApp(browser, server.url, BOOT);
    try {
      const result = opened.frame().locator(".render-result");
      await opened.page.click('[data-blender="TOPBAR_MT_render"]');
      await opened.page.getByRole("menuitem", { name: "Render Image" }).click();
      await result.locator("[data-status]").filter({ hasText: /^(Finished|Render failed)/ }).waitFor({ timeout: 120000 });
      await result.locator("[data-close]").click();
      await opened.locator('[role="tab"][aria-label="Render"]').click();
      await opened.locator('[data-blender="RENDER_PT_context"]').getByText("EEVEE", { exact: true }).first().click();
      await opened.frame().getByText("Cycles", { exact: true }).last().click();
      await opened.locator('[data-blender="CYCLES_RENDER_PT_sampling"]').first().waitFor({ state: "attached", timeout: 120000 });
      assert.deepEqual(opened.errors, [], "page errors");
    } finally {
      await opened.close();
    }
  });

  // Where to Keep Files > Folder (folder-repository.js), on a folder in OPFS standing in for one on disk: an empty folder takes the
  // project's files and the .blend saved there in Blender's File Browser; edits made in the folder outside the app are taken when the
  // page regains focus; a reload reopens the folder.
  await step("a project opens from a folder on disk and saves to it", async () => {
    const opened = await openApp(browser, server.url, { ...BOOT, persistent: true });
    const { page } = opened;
    const disk = (op, path, text) => page.evaluate(async ([op, path, text]) => {
      const parts = path.split("/"), name = parts.pop();
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Picked", { create: true });
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
      if (op === "list") return [...await Array.fromAsync(dir.keys())];
      const handle = await dir.getFileHandle(name, { create: op === "write" });
      if (op === "read") return (await handle.getFile()).text();
      const writer = await handle.createWritable();
      await writer.write(text);
      await writer.close();
    }, [op, path, text]);
    try {
      await page.evaluate(() => { window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Picked", { create: true }); });
      await page.click("[data-place]");
      await page.getByRole("menuitem", { name: "Where to Keep Files..." }).click();
      await page.locator("dialog.bl-storage-dialog").getByRole("button", { name: "Folder...", exact: true }).click();
      await opened.frame().getByRole("button", { name: "Save As", exact: true }).click();
      await page.locator('[data-place=folder][aria-label="Local Folder: Picked"]').waitFor();
      await page.waitForFunction(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("Picked");
        return (await Array.fromAsync(dir.keys())).some((name) => name.endsWith(".blend"));
      }, null, { timeout: 120000, polling: 500 });
      const names = await disk("list", "x");
      assert.ok(names.includes("index.js") && names.includes("bylonder.json"), `the folder holds the project: ${names}`);
      await disk("write", "content/notes.txt", "written outside");
      const edited = (await disk("read", "index.js")) + "// edited on disk\n";
      await disk("write", "index.js", edited);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      // The new folder shows in the Explorer (its file inside, once the folder is opened).
      await page.locator("#file-tree [role=treeitem]", { hasText: /^content$/ }).waitFor({ state: "attached" });
      // A scene edit (the light, under the view's centre, moved up), then File > Save (wm.save_mainfile).
      // The scene's frame, once it runs: the edit made on disk runs the project again, replacing the frame meanwhile.
      const ready = async () => {
        await page.locator("#run-status", { hasText: "Running" }).waitFor({ timeout: 120000 });
        // Asked of the page, as the 3D Viewport's frame may be gone between the old frame and the new one.
        await page.waitForFunction(() => {
          const b = document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder;
          return !!(b?.editor && b.world.scene.getNodeByName("light"));
        }, null, { timeout: 120000 }).catch(() => { throw Error("the project did not run again with its light within 120 s"); });
      };
      const lightZ = () => opened.bylonder((b) => [...b.rna.objects()].map((ob) => b.rna.pointer("Object", ob)).find((o) => o.name === "light").location[2]);
      await ready();
      // Opened and saved there, the project has nothing unsaved until an edit.
      await page.locator("[data-save-state=saved]").waitFor({ timeout: 30000 });
      await opened.click();
      for (const key of ["g", "z", "2", "Enter"]) await page.keyboard.press(key);
      await opened.settled();
      assert.equal(await lightZ(), 2, "the light moved");
      const blendSaved = () => page.evaluate(async () => {
        for await (const [name, handle] of await (await navigator.storage.getDirectory()).getDirectoryHandle("Picked")) if (name.endsWith(".blend")) return (await handle.getFile()).lastModified;
      });
      const before = await blendSaved();
      await page.evaluate(() => document.getElementById("checkpoint").click());
      await page.locator("[data-save-state=saved]").waitFor();
      while ((await blendSaved()) === before) await page.waitForTimeout(200);
      assert.equal(await disk("read", "index.js"), edited, "Save keeps the edit made on disk");
      await page.reload();
      await page.locator('[data-place=folder][aria-label="Local Folder: Picked"]').waitFor({ timeout: 120000 });
      await ready();
      assert.equal(await lightZ(), 2, "the scene reopens from the folder's .blend");
      assert.deepEqual(opened.errors, [], "page errors");
    } finally {
      await opened.close();
    }
  });

  // The live demos whose packages are release assets (docs/demos/packages.json): each one's package is in the build and
  // its page loads it. A missing package fails here, naming the demo, rather than a page that loads nothing.
  await step("demo packages", async () => {
    const { demoPackages } = await import("../../scripts/module.mjs");
    for (const { demo, dir, asset } of demoPackages()) {
      const response = await fetch(new URL(`${dir}/scene.js`, server.url));
      assert.ok(response.ok, `the ${demo} demo's package (${asset}) is not in the build: run npm run module before npm run build`);
      const page = await browser.newPage(), errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      // The page imports Babylon from the CDN, hundreds of modules that can take minutes on a CI runner; the check
      // serves the same version from node_modules, so it tests the page, not the network.
      await page.route(/cdn\.jsdelivr\.net\/npm\/@babylonjs\/core@[^/]+\//, (route) => {
        const file = new URL(`../../node_modules/@babylonjs/core/${route.request().url().replace(/^.*@babylonjs\/core@[^/]+\//, "")}`, import.meta.url);
        return existsSync(file) ? route.fulfill({ path: fileURLToPath(file), contentType: "text/javascript" }) : route.continue();
      });
      await page.goto(new URL(`docs/demos/${demo}/index.html?step`, server.url).href, { waitUntil: "commit" });
      await page.waitForFunction(() => window.demo, null, { timeout: 5 * 60 * 1000 });
      assert.deepEqual(errors, [], `the ${demo} demo's page errors`);
      await page.close();
    }
  });

  // The manual (docs.html): the features index shows a card per page with its thumbnail, a feature page its GIFs, and
  // its Open in Bylonder link points at this build's app.
  await step("docs", async () => {
    const docs = await browser.newPage();
    const errors = [];
    docs.on("pageerror", (error) => errors.push(error.message));
    const loaded = () => docs.evaluate(() => Promise.all([...document.querySelectorAll("#doc-body img")].map((img) => {
      img.loading = "eager";
      return img.decode().then(() => img.naturalWidth > 0, () => img.src);
    })));
    const features = (await import("../../docs/features/index.json", { with: { type: "json" } })).default;
    await docs.goto(new URL("docs.html#docs/features/README.md", server.url).href);
    await docs.locator(".feature-card").first().waitFor();
    assert.equal(await docs.locator(".feature-card").count(), features.length, "a card per feature");
    assert.ok((await loaded()).every((ok) => ok === true), "every thumbnail loads");
    await docs.goto(new URL(`docs.html#${features[0].page}`, server.url).href);
    await docs.locator(".feature-lead").waitFor();
    assert.ok((await loaded()).every((ok) => ok === true), "every figure loads");
    const open = new URL(await docs.locator(".doc-button.primary").getAttribute("href"), docs.url());
    assert.equal(open.href, new URL(`#example=${features[0].example}`, server.url).href, "Open in Bylonder opens this build");
    assert.deepEqual(errors, [], "docs page errors");
    await docs.close();
  });
  console.log(`Production check passed: ${steps.length} steps in ${Math.round((Date.now() - started) / 1000)} s`);
} catch (error) {
  const shot = `${tmpdir()}/prod-check.png`;
  await app?.page.screenshot({ path: shot }).catch(() => {});
  console.log(`FAIL  ${error.stack}\nPage errors: ${JSON.stringify(app?.errors ?? [], null, 2)}\nScreenshot: ${shot}`);
  process.exitCode = 1;
} finally {
  // A stopped step can leave its work running, or a browser that does not close: the check ends regardless.
  await within(60000, "closing the check", (async () => {
    await app?.close();
    await browser.close();
    await server.close();
  })()).catch((error) => console.log(error.message));
  process.exit();
}
