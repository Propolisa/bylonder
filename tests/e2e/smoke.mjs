// End-to-end smoke tests: core flows in Chromium with real mouse and keyboard input, against the production build.
// Assertions read state through window.__bylonder in the 3D Viewport frame and the status bar's statistics, and
// every check fails on a page error.
// usage: npm run test:e2e [-- name filter]
import { ffmpeg, ffprobe } from "../../tools/media.mjs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { unzipSync, strFromU8 } from "fflate";
import { appSeam, chromium, openApp, startServer } from "./app.mjs";
import { displacedSphere, lavaMaterial } from "./lava.mjs";

const renderStatus = ".render-result [data-status]";
const rendered = () => app.until((b, selector) => /^(Finished|Render failed)/.test(document.querySelector(selector).textContent), renderStatus, 60000);
let app;
// Each sample draws at the output's 1920 x 1080, near half a second on a software renderer (CI), so the default 64 of a
// frame would take most of a minute; the checks of what a render shows and writes need more than one, not all.
const fewSamples = () => app.bylonder((b) => b.world.renderSettings.set("eevee.taaRenderSamples", 8));
// The mean color difference (of 255) each Shader Node Gallery sphere may have from EEVEE's, row by row: the textures
// and converters through an Emission (their edges and fine detail differ by anti-aliasing: Brick's thin mortar most),
// then the shaders lit by Babylon, then the floor's tiles of the sun's shadows (sharper than EEVEE's).
// The shadow floor tiles vary from run to run by a unit or two.
const SHADER_GALLERY_LIMITS = [12, 12, 10, 30, 12, 10, 12, 8, 8, 12, 8, 10, 8, 8, 12, 15, 14, 10, 8, 10, 15, 15, 15, 18];

// Once the views idle: the selection outline's pixels (orange) on a row across the view below its middle, as runs
// ({ x, width }), one per silhouette edge it crosses.
async function selectionOutlineRuns() {
  await app.until((b) => b.views.idle);
  return app.bylonder(async (b) => {
    const { canvas } = b.views.input, { width, height } = canvas;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    context.drawImage(await createImageBitmap(canvas), 0, 0);
    const { data } = context.getImageData(0, Math.round(height * 0.55), width, 1), runs = [];
    for (let x = 0, run = 0; x <= width; x++) {
      const [r, g, b] = data.subarray(x * 4, x * 4 + 3), outline = x < width && r - b > 90 && r > 140 && b < 0.6 * g;
      if (outline) run++;
      else if (run) { runs.push({ x: x - run, width: run }); run = 0; }
    }
    return runs;
  });
}

// The red channel's spread over a part of the page: a drawn scene, not a blank frame, has some.
async function redSpread(size) {
  const shot = await app.page.screenshot({ clip: size });
  return app.page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    let low = 255, high = 0;
    for (let i = 0; i < data.length; i += 4) { low = Math.min(low, data[i]); high = Math.max(high, data[i]); }
    return high - low;
  }, shot.toString("base64"));
}

// An area of Bylonder's own editors that shows the exported scene, in its page's frame (`title`) or on a canvas of its
// own: shown, started, and drawing it (not blank).
// The Export area shown in a mode (PACKAGE or GAME, export-view.js).
const showExport = (mode) => app.bylonder((b, mode) => { b.dock.show("export"); b.exports.area("export").actions.mode(mode); }, mode);
const exportArea = () => app.frame().locator('[data-section="export"]');
const headerButton = (name) => app.locator('[data-blender="EXPORT_mode"]').locator("xpath=..").getByRole("button", { name, exact: true });
const exportedSrc = () => exportArea().locator('iframe[title="Export"]').getAttribute("src");
const exportStatus = () => app.bylonder((b) => b.exports.area("export").view.state.status);
// The page a Package area shows once its first export has loaded.
async function exportedPage() {
  await exportArea().getByText("Loaded").waitFor({ timeout: 300000 });
  return exportedSrc();
}
async function previewDraws(mode, start, status, title) {
  await showExport(mode);
  await start();
  await app.frame().locator('[data-section="export"]').getByText(status).waitFor({ timeout: 120000 });
  const view = app.frame().locator(`#export-section ${title ? `iframe[title="${title}"]` : "canvas"}`), size = await view.boundingBox();
  assert.ok(size.width > 100 && size.height > 50, `the page has a size: ${JSON.stringify(size)}`);
  if (title) await view.contentFrame().locator("canvas").waitFor({ timeout: 60000 });
  await app.page.waitForTimeout(3000);
  const spread = await redSpread(size);
  assert.ok(spread > 40, `the page draws the scene, not a blank frame (red spread ${spread})`);
  return view;
}

const checks = {
  // The new project's scene (sphere and ground), as a first visit shows it.
  "app boots": { open: { example: null, node: "sphere" }, async run() {} },

  // The docs' Open in Bylonder link: index.html#example=<id> opens that example as a new project, without the splash; with
  // &ui=blender in Blender Only (src/windowmanager/blender-only.js), where nothing Bylonder adds shows until the
  // application menu brings it back, each way of showing with its own layout.
  "an #example= link opens the example, with ui=blender as Blender lays it out": {
    open: { link: "rigged-character", node: "Rig", ui: "blender" },
    async run() {
      assert.equal(await app.page.locator("dialog.bl-splash[open]").count(), 0, "no splash");
      assert.equal(await app.page.locator("#project option:checked").textContent(), "Rigged Character");
      const additions = async () => Object.entries(await appSeam(app)).filter(([, { kind, stays }]) => kind === "addition" && !stays).length;
      // What a menu and the operator search list of them, whatever the seam says of itself.
      const listed = async (name) => {
        await app.page.click('[data-blender="TOPBAR_MT_file"]');
        await app.page.getByRole("menuitem", { name: "Open..." }).waitFor();
        const entries = await app.page.getByRole("menuitem", { name: "Share Project Link..." }).count();
        await app.page.keyboard.press("Escape");
        await app.hover(0.3, 0.8);
        await app.page.keyboard.press("F3");
        await app.page.keyboard.type(name);
        await app.settled();
        const found = await app.frame().getByRole("menuitem", { name }).count();
        await app.page.keyboard.press("Escape");
        return [entries, found];
      };
      const marks = '[data-bylonder]:visible, .bl-icon[style*="logo/bylonder"]:visible';
      const marked = async () => (await app.page.locator(marks).count()) + (await app.locator(marks).count());
      const runtime = app.locator('[data-blender="DATA_PT_bylonder_armature_runtime"]:visible');
      await app.bylonder((b) => b.editor.selection.replace([b.world.scene.getNodeByName("Rig")]));
      const dataTab = () => app.locator('[role="tab"][aria-label="Data"]').click();
      await dataTab();
      await app.settled();
      assert.deepEqual([await additions(), await marked(), await runtime.count(), ...(await listed("Torus Knot"))], [0, 0, 0, 0, 0], "nothing of Bylonder's shows");
      // Ctrl Tab takes the active rig into Pose Mode and back, through Blender's own operator in the view.
      for (const mode of ["POSE", "OBJECT"]) {
        await app.page.keyboard.press("Control+Tab");
        await app.until((b, mode) => b.modules.bpyRna.contextStruct().mode === mode, mode);
      }
      await menu("TOPBAR_MT_blender", "Show Bylonder's Features");
      await dataTab();
      await runtime.waitFor();
      assert.ok(await additions() > 40 && await marked() > 0, "all of it shows again");
      assert.ok((await listed("Torus Knot")).every(Boolean), "in the menus and the search too");
      assert.equal(await app.page.evaluate(() => location.hash), "", "the choice made ends the address's");
    },
  },

  async "Render Image shows a rendered frame"() {
    await fewSamples();
    await menu("TOPBAR_MT_render", "Render Image");
    await rendered();
    assert.match(await app.locator(renderStatus).textContent(), /^Finished frame 1/);
    // The result canvas holds the image over a CSS checkerboard: a rendered frame is opaque and not flat.
    const { opaque, colors } = await app.frame().evaluate(() => {
      const canvas = document.querySelector(".render-result canvas");
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const colors = new Set();
      let opaque = 0, samples = 0;
      for (let i = 0; i < data.length; i += 4 * 97, samples++) {
        if (data[i + 3] === 255) opaque++;
        colors.add(((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3));
      }
      return { opaque: opaque / samples, colors: colors.size };
    });
    assert.ok(opaque > 0.99, `opaque fraction ${opaque}`);
    assert.ok(colors > 8, `${colors} distinct colors`);
    // The scene camera is also camera view's: no sample's jittered projection stays on it.
    assert.deepEqual(await app.bylonder((b) => b.world.scene.cameras.filter((c) => c._doNotComputeProjectionMatrix).map((c) => c.name)), []);
  },

  // examples/shader-gallery: Render Image of Blender's common shader nodes against EEVEE's render of the same file
  // (tests/fixtures/shader-gallery-eevee.png, made by shader_gallery.py), as each sphere's mean color difference.
  "Shader Node Gallery renders as EEVEE does": { open: { link: "shader-gallery", node: "Checker" }, async run() {
    await menu("TOPBAR_MT_render", "Render Image");
    await rendered();
    const reference = `data:image/png;base64,${readFileSync(new URL("../fixtures/shader-gallery-eevee.png", import.meta.url)).toString("base64")}`;
    const differences = await app.frame().evaluate(async (reference) => {
      const pixels = (source) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 256, height: 384 }), context = canvas.getContext("2d");
        context.drawImage(source, 0, 0, 256, 384);
        return context.getImageData(0, 0, 256, 384).data;
      };
      const image = new Image();
      image.src = reference;
      await image.decode();
      const [eevee, bylonder] = [pixels(image), pixels(document.querySelector(".render-result canvas"))];
      // Inside each sphere's disk (radius 0.45 of a 64 pixel tile, less its edge), and each tile of the shadow floor.
      return Array.from({ length: 24 }, (_, tile) => {
        let sum = 0, count = 0;
        for (let y = -24; y <= 24; y++) for (let x = -24; x <= 24; x++) {
          if (tile < 20 && x * x + y * y > 24 * 24) continue;
          const i = ((32 + (tile >> 2) * 64 + y) * 256 + 32 + (tile & 3) * 64 + x) * 4;
          for (let k = 0; k < 3; k++) sum += Math.abs(eevee[i + k] - bylonder[i + k]);
          count += 3;
        }
        return Math.round((sum / count) * 10) / 10;
      });
    }, reference);
    console.log(`      mean difference per sphere (of 255): ${differences.join(", ")}`);
    // For tools/blender-reference/shader-gallery-diff.py, a file of this run's own.
    const render = join(mkdtempSync(join(tmpdir(), "shader-gallery-")), "bylonder.png");
    writeFileSync(render, Buffer.from((await app.frame().evaluate(() => document.querySelector(".render-result canvas").toDataURL("image/png"))).split(",")[1], "base64"));
    console.log(`      render: ${render}`);
    const over = differences.map((d, i) => d > SHADER_GALLERY_LIMITS[i] && `tile ${i + 1}: ${d}`).filter(Boolean);
    assert.deepEqual(over, [], "spheres that differ from EEVEE");
  } },

  // A render of one sample, at the gallery's portrait size, after the viewport looked through the same orthographic
  // camera at its landscape aspect: every sphere is drawn where it is, and the background holds nothing else.
  "Render Image shows nothing of a view of another aspect": { open: { link: "shader-gallery", node: "Checker" }, async run() {
    await app.hover();
    await app.page.keyboard.press("Numpad0");
    await app.settled();
    await app.bylonder((b) => { b.world.renderSettings.state.eevee.taaRenderSamples = 1; });
    await menu("TOPBAR_MT_render", "Render Image");
    await rendered();
    const { spheres, background } = await app.frame().evaluate(() => {
      const source = document.querySelector(".render-result canvas");
      const pixels = source.getContext("2d")?.getImageData(0, 0, 256, 384).data ?? (() => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 256, height: 384 }), context = canvas.getContext("2d");
        context.drawImage(source, 0, 0);
        return context.getImageData(0, 0, 256, 384).data;
      })();
      const at = (x, y) => Array.from(pixels.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 3));
      const clear = at(0, 0), off = (x, y) => Math.max(...at(x, y).map((v, k) => Math.abs(v - clear[k])));
      let background = 0;
      for (let y = 0; y < 320; y++) for (let x = 0; x < 256; x++) {
        const dx = (x % 64) - 31.5, dy = (y % 64) - 31.5;
        if (dx * dx + dy * dy > 31 * 31) background = Math.max(background, off(x, y));
      }
      return { spheres: Array.from({ length: 20 }, (_, i) => off(32 + (i & 3) * 64, 32 + (i >> 2) * 64)), background };
    });
    assert.ok(spheres.every((d) => d > 3), `spheres drawn: ${spheres}`);
    assert.ok(background <= 2, `background differs by ${background}`);
  } },

  async "Render Animation renders the frame range"() {
    await fewSamples();
    await app.locator('[role="spinbutton"][aria-label="End"]').click();
    await app.page.keyboard.press("Control+A");
    await app.page.keyboard.type("2");
    await app.page.keyboard.press("Enter");
    await app.until((b) => b.world.animation.time.state.frameEnd === 2);
    const download = app.page.waitForEvent("download", { timeout: 60000 });
    await menu("TOPBAR_MT_render", "Render Animation");
    await rendered();
    assert.match(await app.locator(renderStatus).textContent(), /^Finished 2 frames/);
    assert.ok((await download).suggestedFilename());
  },

  async "File > Export writes the evaluated scene as .babylon, .js and .js with live modifiers"() {
    await app.bylonder((b) => b.world.modifiers.add(b.world.scene.getMeshByName("Cube"), "SUBSURF", { levels: 2 }));
    const exported = async (item) => {
      const download = app.page.waitForEvent("download", { timeout: 60000 });
      await app.page.click('[data-blender="TOPBAR_MT_file"]');
      await app.page.getByRole("menuitem", { name: /^Export/ }).first().hover();
      await app.page.getByRole("menuitem", { name: item }).click();
      await app.frame().locator(`[role="dialog"][aria-label^="Export"]`).getByRole("button", { name: "Export" }).click();
      const chunks = [];
      for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    const json = JSON.parse(await exported("Babylon (.babylon)"));
    assert.deepEqual(json.meshes.map((m) => m.name), ["Cube"]);
    assert.equal(json.activeCameraID, "Camera");
    assert.equal(json.geometries.vertexData[0].indices.length, 96 * 2 * 3, "the subdivided cube");
    const scenePackage = unzipSync(await exported("JavaScript (.zip)"));
    // Bundled by default: scene.js holds the runtime and exports load.
    assert.match(strFromU8(scenePackage["scene.js"]), /export\s*\{[^}]*\bload\b[^}]*\}/);
    assert.ok(scenePackage["scene.bin"].length > 0, "the package holds scene.bin");
    // Live Modifiers: the IR, whose subdivided cube keeps its stack as `modifiers` entities on its settings, their
    // implementation, and modifiers.wasm with its worker beside them.
    const zip = unzipSync(await exported("JavaScript, Live Modifiers (.zip)"));
    const module = strFromU8(zip["scene.ir.json"]);
    assert.match(module, /"implementation":"modifiers"/);
    assert.match(module, /\.modifiers\[\\"[^\\]+\\"\]\.levels/, "the Subdivision's levels as a control by its Blender path");
    assert.ok(zip["bylonder-modifiers/modifiers-worker.js"].length > 0 && zip["bylonder-modifiers/COPYING"]);
    assert.deepEqual(Array.from(zip["bylonder-modifiers/modifiers.wasm"].subarray(0, 4)), [0, 0x61, 0x73, 0x6d], "a WebAssembly module");
  },

  // The page runs in a frame of the isolated app, served by the service worker, so it must be isolated too or it stays blank.
  async "the Export editor's Package mode draws the exported scene in its area"() {
    await previewDraws("PACKAGE", async () => {}, "Loaded", "Export");
  },

  // The Export editor's header (export-view.js), a check per control, each with as few exports as it needs: Controls
  // exports the page with its control panel.
  async "the Export editor's Controls exports the page with its control panel"() {
    await showExport("PACKAGE");
    const area = exportArea(), plain = await exportedPage();
    await headerButton("Controls").click();
    // Exported again with the control panel, then loaded; an export that fails or stalls says where, before the check's
    // own time limit.
    await app.until((b, src) => b.exports.area("export").area.controls && (document.querySelector('[data-section="export"] iframe[title="Export"]')?.getAttribute("src") !== src
      || /^Not exported/.test(b.exports.area("export").view.state.status)), plain, 240000)
      .catch(async (error) => { throw Error(`${error.message.split("\n")[0]}; the area says: ${await exportStatus()}; page errors: ${JSON.stringify(app.errors)}`); });
    assert.notEqual(await exportedSrc(), plain, await exportStatus());
    await area.locator('iframe[title="Export"]').contentFrame().locator('[data-bylonder="control-panel"]').waitFor({ state: "attached", timeout: 120000 });
  },

  // Static holds the page through an edit until Regenerate exports it again.
  async "the Export editor's Static page stays through an edit until Regenerate"() {
    await app.bylonder((b) => b.exports.area("export").actions.live(false));
    await showExport("PACKAGE");
    const held = await exportedPage();
    await app.bylonder((b) => b.runOperator("transform.translate", { value: [1, 0, 0] }));
    await app.page.waitForTimeout(3000);
    assert.equal(await exportedSrc(), held, "a Static page is not loaded again by an edit");
    await headerButton("Regenerate").click();
    await app.until((b, src) => document.querySelector('[data-section="export"] iframe[title="Export"]')?.getAttribute("src") !== src, held, 300000);
  },

  // The mode menu switches a Package area to Game, which plays.
  async "the Export editor's mode menu switches to Game"() {
    await app.bylonder((b) => { b.bylonderPreferences().play_fullscreen = false; });
    await showExport("PACKAGE");
    await app.locator('[data-blender="EXPORT_mode"]').click();
    await app.frame().getByRole("menuitem", { name: "Game", exact: true }).click();
    await app.until((b) => b.exports.area("export").area.mode === "GAME");
    await app.bylonder((b) => b.runOperator("bylonder.game_play"));
    await app.until((b) => b.game?.drawing, null, 120000);
    await app.bylonder((b) => b.runOperator("bylonder.game_stop"));
  },

  // Window pulls the area out into a window of its own, the game's canvas with it; closing the window docks it back.
  async "the Export editor's Window pulls the game out and closing it docks back"() {
    await app.bylonder((b) => { b.bylonderPreferences().play_fullscreen = false; });
    await showExport("GAME");
    await app.bylonder((b) => b.runOperator("bylonder.game_play"));
    await app.until((b) => b.game?.drawing, null, 120000);
    const area = exportArea(), opened = app.page.waitForEvent("popup");
    await headerButton("Window").click();
    const win = await opened;
    await area.getByText("The page is in a window of its own.").waitFor();
    assert.equal(await win.evaluate(() => document.querySelectorAll("canvas").length), 1, "the game's canvas is in the window");
    await win.close();
    await area.getByText("The page is in a window of its own.").waitFor({ state: "detached" });
    await app.until((b) => b.game?.drawing && b.game.engine.getRenderingCanvas().ownerDocument === document);
    await app.bylonder((b) => b.runOperator("bylonder.game_stop"));
  },

  // Window shows a Package area's page at its URL in a window of its own; closing the window docks the area back.
  async "the Export editor's Window shows the page in a window and closing it docks back"() {
    await showExport("PACKAGE");
    const src = await exportedPage(), area = exportArea(), opened = app.page.waitForEvent("popup");
    await headerButton("Window").click();
    const win = await opened;
    await area.getByText("The page is in a window of its own.").waitFor();
    await win.waitForURL((url) => url.href.endsWith(src), { timeout: 60000 });
    await win.locator("canvas").waitFor({ timeout: 120000 });
    await win.close();
    await area.getByText("The page is in a window of its own.").waitFor({ state: "detached" });
    await area.locator('iframe[title="Export"]').waitFor();
  },

  // The Game plays on an engine of its own, of the app's one Babylon; input over the 3D View never reaches the game, over
  // the Game it does; Reset after Reset leaves the 3D View drawing.
  async "the Export editor's Game mode plays the exported scene in its area, apart from the app's views"() {
    // Beside the 3D View, not in Focus Mode.
    await app.bylonder((b) => { b.bylonderPreferences().play_fullscreen = false; });
    const game = await previewDraws("GAME", () => app.bylonder((b) => b.runOperator("bylonder.game_play")), "Playing");
    assert.ok(await app.bylonder((b) => { const game = b.game.blend.scene, app = b.world.scene; return game instanceof app.constructor && game.getEngine() !== app.getEngine(); }),
      "the game runs on its own engine, of the app's one Babylon");
    const area = await app.frame().locator("#viewport-section canvas").first().boundingBox();
    await app.bylonder((b) => { window.gameInput = 0; b.game.blend.scene.onPointerObservable.add(() => window.gameInput++); b.game.blend.scene.onKeyboardObservable.add(() => window.gameInput++); });
    await app.page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await app.page.mouse.down();
    await app.page.mouse.move(area.x + area.width / 2 + 40, area.y + area.height / 2 + 20, { steps: 5 });
    await app.page.mouse.up();
    await app.page.keyboard.press("w");
    assert.equal(await app.frame().evaluate(() => window.gameInput), 0, "input over the 3D View does not reach the game");
    const box = await game.boundingBox();
    await app.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await app.page.keyboard.press("w");
    assert.ok(await app.frame().evaluate(() => window.gameInput) > 0, "input over the Game does");
    // Keys typed into the playing game are the game's: Blender's shortcuts leave Main as it was; over the 3D View they act.
    const main = () => app.bylonder((b) => JSON.stringify({ edit: !!b.world.editMode.active, objects: [...b.modules.bpyRna.blendData().objects]
      .map((o) => [o.name, o.select_get(), [...o.location, ...o.scale].map((v) => +v.toFixed(4))]) }));
    const before = await main();
    for (const key of ["s", "a", "g", "x", "Tab"]) await app.page.keyboard.press(key);
    await app.settled();
    assert.equal(await main(), before, "S, A, G, X and Tab in the Game leave selection, transforms and mode as they were");
    await app.page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await app.page.keyboard.press("Alt+a");
    await app.settled();
    assert.notEqual(await main(), before, "over the 3D View the keys are Blender's: Alt A deselects");
    await app.bylonder((b) => b.runOperator("ed.undo"));
    for (let i = 0; i < 10; i++) {
      await app.bylonder(async (b) => { await b.runOperator("bylonder.game_reset"); });
      await app.until((b) => !!b.game.blend, null, 120000);
      await app.bylonder(async (b) => { b.world.views.wake(); await new Promise((resolve) => setTimeout(resolve, 300)); });
      assert.ok(await redSpread(area) > 40, `the 3D View draws after Reset ${i + 1}`);
    }
  },

  // Play takes the Game area into Focus Mode, in the browser's fullscreen; Esc gives the layout back; the game draws only
  // while its area shows; Stop ends it, its engine disposed.
  async "Play goes fullscreen in Focus Mode, Esc returns the area, Stop frees the game"() {
    const fullscreen = () => app.frame().evaluate(() => !!document.fullscreenElement);
    await app.bylonder(async (b) => { b.bylonderPreferences().play_fullscreen = true; b.dock.show("export"); b.exports.area("export").actions.mode("GAME"); if (b.game.engine) await b.runOperator("bylonder.game_stop"); });
    await app.until((b) => !b.game.engine);
    await app.frame().locator('button[title^="Play the scene"]').click();
    await app.until((b) => b.dock.focusMode && b.dock.focused === "export" && b.game.drawing, null, 120000);
    assert.ok(await fullscreen(), "the page is fullscreen");
    assert.equal(await app.frame().locator('[data-section="export"] .dock-heading').isVisible(), false, "Focus Mode hides the header");
    // Esc leaves the browser's fullscreen (Playwright's Esc does not), which leaves Focus Mode.
    await app.frame().evaluate(() => document.exitFullscreen());
    await app.until((b) => !b.dock.focused);
    assert.equal(await fullscreen(), false);
    assert.ok(await app.frame().locator('[data-section="export"] .dock-heading').isVisible(), "the area is back in the layout");
    await app.bylonder((b) => b.dock.maximize("viewport"));
    await app.until((b) => !b.game.drawing);
    await app.bylonder((b) => b.dock.maximize("viewport"));
    await app.until((b) => b.game.drawing);
    await app.bylonder((b) => b.runOperator("bylonder.game_stop"));
    await app.until((b) => !b.game.engine && !b.game.drawing && !b.game.blend);
    assert.equal(await app.frame().locator("#export-section canvas").count(), 1, "one canvas, the next run's");
  },

  // A failed export says why in its dialog, which stays open to try again, and in Info; it never just downloads nothing.
  async "File > Export reports a failed export in its dialog and in Info"() {
    await app.bylonder(() => { window.savedObjectURL = URL.createObjectURL; URL.createObjectURL = () => { throw Error("no room for the file"); }; });
    await app.page.click('[data-blender="TOPBAR_MT_file"]');
    await app.page.getByRole("menuitem", { name: /^Export/ }).first().hover();
    await app.page.getByRole("menuitem", { name: "Babylon (.babylon)" }).click();
    const dialog = app.frame().locator(`[role="dialog"][aria-label^="Export"]`);
    await dialog.getByRole("button", { name: "Export" }).click();
    await dialog.getByRole("alert").filter({ hasText: "Export failed: no room for the file" }).waitFor({ timeout: 60000 });
    await app.bylonder(() => { URL.createObjectURL = window.savedObjectURL; });
    const download = app.page.waitForEvent("download", { timeout: 60000 });
    await dialog.getByRole("button", { name: "Export" }).click();
    assert.match((await download).suggestedFilename(), /\.babylon$/, "the dialog exports once the error is gone");
    await app.page.click('[data-workspace="scripting"]');
    await app.until(() => /Exportfailed:noroomforthefile/.test(document.querySelector('[data-blender="INFO"]')?.textContent.replace(/\s+/g, "")), null, 10000);
  },

  // Blender's own importer and exporter through Blender's File Browser over the project's place: the files brought in
  // From Disk, then the import in Main and in the view; the export writes its .obj and the .mtl beside it into the place.
  async "File > Import > Wavefront (.obj) and File > Export > Wavefront (.obj) run Blender's importer and exporter"() {
    const fileMenu = async (submenu, item) => {
      await app.page.click('[data-blender="TOPBAR_MT_file"]');
      await app.page.getByRole("menuitem", { name: new RegExp(`^${submenu}`) }).first().hover();
      await app.page.getByRole("menuitem", { name: item }).click();
    };
    await fileMenu("Import", "Wavefront (.obj)");
    await fromDisk(["suzanne.obj", "suzanne.mtl"].map((name) => fileURLToPath(new URL(`../fixtures/io/${name}`, import.meta.url))));
    await app.until((b) => b.world.objects.some((node) => node.name === "Suzanne" && node.getTotalVertices() === 1968));
    await fileMenu("Export", "Wavefront (.obj)");
    await app.frame().getByRole("button", { name: "Export Wavefront OBJ", exact: true }).click();
    const written = () => app.page.evaluate(() => Object.fromEntries(window.bylonderPlace.files().filter(([path]) => /^(?!suzanne).*\.(obj|mtl)$/i.test(path)).map(([path, bytes]) => [path.split(".").pop(), new TextDecoder().decode(bytes)])));
    await app.page.waitForFunction(() => window.bylonderPlace.files().filter(([path]) => /^(?!suzanne).*\.(obj|mtl)$/i.test(path)).length === 2, null, { timeout: 30000 });
    const { obj } = await written();
    assert.match(obj, /^o Suzanne$/m);
    assert.ok(obj.match(/^f /gm).length >= 500, "with Suzanne's faces");
  },

  // Where files are kept (workspace/place.js) is asked at the first save, not before. A browser without the File System
  // Access API keeps them in its own storage (OPFS): the dialog offers that and Upload Folder only, and a folder too big
  // for the free space is refused with the sizes. Browser Storage saves the scene there in Blender's File Browser.
  "the first save asks where to keep files; without file access they stay in the browser": {
    open: { example: null, node: "sphere", place: null, init: [() => { delete window.showDirectoryPicker; delete window.showOpenFilePicker; delete window.showSaveFilePicker; }] },
    async run() {
      const prompt = app.page.locator("dialog.bl-storage-dialog");
      assert.equal(await prompt.count(), 0, "nothing asked before a save");
      await app.page.click("[data-save-state]");
      await prompt.waitFor();
      for (const name of ["Save...", "Folder..."]) assert.equal(await prompt.getByRole("button", { name, exact: true }).count(), 0, `no ${name} without the API`);
      await prompt.getByText("cannot save files on disk").waitFor();
      await app.page.keyboard.press("Escape");
      await prompt.waitFor({ state: "detached" });
      await app.page.evaluate(() => { navigator.storage.estimate = async () => ({ usage: 0, quota: 1024 }); });
      await app.page.click("[data-place]");
      await app.page.getByRole("menuitem", { name: "Where to Keep Files..." }).click();
      const chooser = app.page.waitForEvent("filechooser");
      await prompt.getByRole("button", { name: "Upload Folder..." }).click();
      await (await chooser).setFiles(fileURLToPath(new URL("../../examples/project-files", import.meta.url)));
      await prompt.getByText(/more than the .* browser storage has free/).waitFor();
      await prompt.getByRole("button", { name: "Browser Storage...", exact: true }).click();
      await prompt.waitFor({ state: "detached" });
      await app.frame().getByRole("button", { name: "Save As", exact: true }).click();
      await app.page.locator("[data-place=opfs]").waitFor();
      await app.page.locator("[data-save-state=saved]").waitFor();
    },
  },

  // Upload Folder copies a folder from disk into browser storage as a new project when it fits.
  "Upload Folder opens a folder from disk as a project in browser storage": { open: { example: null, node: "sphere", place: null }, async run() {
    await app.page.click("[data-place]");
    await app.page.getByRole("menuitem", { name: "Where to Keep Files..." }).click();
    const chooser = app.page.waitForEvent("filechooser");
    await app.page.locator("dialog.bl-storage-dialog").getByRole("button", { name: "Upload Folder..." }).click();
    await (await chooser).setFiles(fileURLToPath(new URL("../../examples/project-files", import.meta.url)));
    await app.page.waitForFunction(() => document.title === "project-files - Bylonder", null, { timeout: 60000 });
    await app.page.waitForFunction(() => document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.world?.scene.getNodeByName("Counter"), null, { timeout: 120000 });
    assert.ok(await app.page.evaluate(() => window.bylonderPlace.files().some(([path]) => path === "content/menu.txt")), "the folder's files are the project's");
  } },

  // A folder picked in the dialog (one in OPFS stands in for one on disk) holds the project once its .blend is saved there
  // in Blender's File Browser; the top bar shows its icon and name in the tooltip, and Auto Save writes into the folder's
  // recovery area, not over its .blend.
  "a Folder keeps the project once its .blend is saved there, and Auto Save writes beside it": { open: { example: null, node: "sphere", place: null }, async run() {
    await app.page.evaluate(() => { window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Picked", { create: true }); });
    await app.page.click("[data-save-state]");
    await app.page.locator("dialog.bl-storage-dialog").getByRole("button", { name: "Folder...", exact: true }).click();
    await app.frame().getByRole("button", { name: "Save As", exact: true }).click();
    await app.page.locator('[data-place=folder][aria-label="Local Folder: Picked"]').waitFor({ timeout: 60000 });
    await app.page.waitForFunction(() => document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.recovery, null, { timeout: 120000 });
    await app.bylonder((b) => b.recovery.autosave());
    const recovery = () => app.page.evaluate(async () => {
      const dir = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle("Picked")).getDirectoryHandle(".bylonder")).getDirectoryHandle("recovery");
      return Array.fromAsync(dir.keys());
    }).catch(() => []);
    for (let i = 0; i < 50 && !(await recovery()).length; i++) await app.page.waitForTimeout(200);
    assert.match((await recovery()).join(), /^Untitled_\d+_autosave\.blend$/, "Blender's autosave name in the recovery area");
    await app.page.locator("[data-place]").hover();
    await app.page.getByText("Saved to this folder on your disk").first().waitFor();
  } },

  // The top bar's file name renames the project; its dot shows the save state, and on browser storage the place menu
  // downloads the scene as a .blend of that name.
  "the top bar renames the file, shows it saved and downloads it": { open: { example: null, node: "sphere" }, async run() {
    await app.page.click("[data-file-name]");
    await app.page.keyboard.press("Control+a");
    await app.page.keyboard.type("Counter Scene");
    await app.page.keyboard.press("Enter");
    await app.page.waitForFunction(() => document.title === "Counter Scene - Bylonder");
    await app.page.locator("[data-save-state=unsaved]").waitFor();
    await saveFile();
    // Its tooltip opens on a pointer that comes to it again after the click.
    await app.page.mouse.move(0, 400);
    await app.page.locator("[data-save-state]").hover();
    await app.page.getByText("Everything is saved in this browser.").first().waitFor();
    const download = app.page.waitForEvent("download", { timeout: 60000 });
    await app.page.click("[data-place]");
    await app.page.getByRole("menuitem", { name: "Download .blend" }).click();
    assert.equal((await download).suggestedFilename(), "Counter Scene.blend");
  } },

  // File > Save Copy in Blender's File Browser over the place writes a .blend there, which File > Open then lists. File >
  // Save As asks where the file goes from now on: Browser Storage saves it there under the name given in the File Browser.
  "File > Save Copy writes a .blend into the place, and Save As moves the file to the place chosen": { open: { example: null, node: "sphere" }, async run() {
    await menu("TOPBAR_MT_file", "Save Copy...");
    await app.frame().getByRole("button", { name: "Save As", exact: true }).click();
    await app.page.waitForFunction(() => window.bylonderPlace.files().some(([path]) => path === "Untitled.blend"), null, { timeout: 30000 });
    await menu("TOPBAR_MT_file", "Save As...");
    await app.page.locator("dialog.bl-storage-dialog").getByRole("button", { name: "Browser Storage...", exact: true }).click();
    // The copy is there under the same name.
    await app.frame().getByRole("button", { name: "Overwrite", exact: true }).click();
    await app.page.locator("[data-place=opfs]").waitFor();
    await app.page.locator("[data-save-state=saved]").waitFor();
  } },

  // Auto Save (Preferences > Save & Load) writes the recovery file once edits pause for its Idle Delay, never the
  // project; the quit.blend a session leaves is recovered by File > Recover > Last Session, the scene back as it was
  // when the page was left, unsaved.
  "Auto Save and File > Recover > Last Session bring the scene back": { open: { example: null, node: "sphere", persistent: true }, async run() {
    // The light's height as text (0 too) once the scene's startup, which spreads over frames, has made Main's RNA.
    const lightHeight = () => {
      try {
        const b = document.querySelector('iframe[src*="viewport.html"]').contentWindow.__bylonder;
        const z = [...b.rna.objects()].map((ob) => b.rna.pointer("Object", ob)).find((o) => o.name === "light")?.location[2];
        return z === undefined ? undefined : String(z);
      } catch { return undefined; }
    };
    const lightZ = () => app.page.waitForFunction(lightHeight, null, { timeout: 120000 }).then((h) => h.jsonValue()).then(Number);
    await app.bylonder((b) => { b.userdef.preferences().filepaths.use_auto_save_temporary_files = true; b.bylonderPreferences().auto_save_idle_delay = 1; });
    const recoveryFiles = () => app.page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("bylonder-workspace-v1");
      return Array.fromAsync((await root.getDirectoryHandle("recovery", { create: true })).keys());
    });
    await app.click();
    for (const key of ["g", "z", "2", "Enter"]) await app.page.keyboard.press(key);
    await app.settled();
    assert.equal(await lightZ(), 2, "the light moved");
    await app.page.locator("[data-save-state=unsaved]").waitFor();
    for (let i = 0; i < 60 && !(await recoveryFiles()).some((name) => name.endsWith("_autosave.blend")); i++) await app.page.waitForTimeout(250);
    assert.ok((await recoveryFiles()).some((name) => /^Untitled_\d+_autosave\.blend$/.test(name)), "Auto Save wrote once the edits paused");
    await app.page.locator("[data-save-state=unsaved]").waitFor();
    await app.bylonder((b) => b.recovery.quit());
    await app.page.waitForTimeout(1000);
    await app.page.click('[data-blender="TOPBAR_MT_file"]');
    await app.page.getByRole("menuitem", { name: /^Recover/ }).hover();
    await app.page.getByRole("menuitem", { name: "Auto Save..." }).click();
    await app.page.getByRole("menuitem", { name: /^Untitled_\d+_autosave\.blend$/ }).waitFor();
    await app.page.keyboard.press("Escape");
    // Leaving with unsaved changes asks first, as Blender does; the page is left.
    app.page.once("dialog", (dialog) => dialog.accept());
    await app.page.reload();
    await app.page.waitForFunction(() => document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 120000 });
    await app.page.keyboard.press("Escape");
    assert.notEqual(await lightZ(), 2, "the edit was never saved");
    await menu("TOPBAR_MT_file", /^Recover/);
    await app.page.getByRole("menuitem", { name: "Last Session" }).click();
    // Asked of the page: the scene runs again in a new frame.
    await app.page.waitForFunction(`(${lightHeight})() === "2"`, null, { timeout: 120000 });
  } },

  async "topbar File menu and 3D View Object menu open"() {
    await app.page.click('[data-blender="TOPBAR_MT_file"]');
    await app.page.getByRole("menuitem", { name: /^Open/ }).first().waitFor();
    await app.page.keyboard.press("Escape");
    await app.locator('[data-blender="VIEW3D_MT_object"]').click();
    await app.frame().getByRole("menuitem", { name: /^Delete/ }).first().waitFor();
  },

  // Right click runs Blender's keymaps, whose wm.call_menu opens the mode's context menu.
  async "right click opens Blender's Object and Edit Mode context menus in the 3D View"() {
    await app.click();
    await rightClick(...(await app.point()));
    for (const item of ["Shade Smooth", "Set Origin", "Duplicate Objects"]) await app.frame().getByRole("menuitem", { name: item }).first().waitFor();
    await app.page.keyboard.press("Escape");
    await app.page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
    await rightClick(...(await app.point()));
    for (const item of ["Merge Vertices", "Dissolve Vertices"]) await app.frame().getByRole("menuitem", { name: item }).first().waitFor();
    await app.page.keyboard.press("Escape");
    await app.page.keyboard.press("3");
    await rightClick(...(await app.point()));
    for (const item of ["Inset Faces", "Dissolve Faces"]) await app.frame().getByRole("menuitem", { name: item }).first().waitFor();
  },

  async "right click on an Outliner row opens Blender's Object menu"() {
    const region = app.frame().locator(".bl-outliner-region");
    const box = await region.boundingBox();
    const [x, y] = await app.bylonder((b) => b.world.outliner.area.draw().draw.find((c) => c.op === "text" && c.text === "Cube").at);
    await rightClick(box.x + x + 5, box.y + box.height - y - 4);
    for (const item of ["Delete Hierarchy", "Select Hierarchy"]) await app.frame().getByRole("menuitem", { name: item }).first().waitFor();
  },

  // Menus Blender's code builds in their own popup regions: the material slot's ID selector opens Blender's search of
  // the materials, its choice assigned; sub-menus opened after the editors drew again run their entries, in the 3D View,
  // the Shader Editor and a Properties context menu.
  async "ID selectors search their data-blocks, and nested sub-menus run their entries in every editor"() {
    await app.click();
    const properties = app.locator("#properties-section"), tabs = properties.locator('[data-blender="context"]');
    const browse = properties.getByTitle(/Browse Material/).first();
    for (let i = (await tabs.count()) - 1; i >= 0 && !(await browse.count()); i--) await tabs.nth(i).click();
    await app.bylonder((b) => b.world.materials.newMaterial(b.world.scene.getMeshByName("Cube")));
    await browse.click();
    await app.frame().locator(".bl-menu.searching").getByRole("menuitem", { name: "Material", exact: true }).click();
    await app.until((b) => b.world.scene.getMeshByName("Cube").material.name === "Material");
    await properties.locator('[role="tab"][aria-label="Object"]').click();
    await app.hover();
    await app.locator('[data-blender="VIEW3D_MT_add"]').first().click();
    await app.frame().getByRole("menuitem", { name: "Mesh" }).first().hover();
    await app.frame().getByRole("menuitem", { name: "Cone" }).click();
    await expectStats((s) => s.Objects[1] === 4);
    await rightClick(...(await center(app.locator('#properties-section [role="spinbutton"]').first())));
    await app.frame().getByRole("menuitem", { name: "Reset All to Default Values" }).first().click();
    await app.page.click('[data-workspace="shading"]');
    await app.locator('.dock-heading [data-blender="material.new"]').click();
    const editor = app.frame().locator(".bl-node-editor");
    await editor.waitFor();
    const box = await editor.boundingBox();
    await app.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await app.page.keyboard.press("Shift+A");
    await app.frame().getByRole("menuitem", { name: "Input" }).first().hover();
    const count = await app.frame().locator("[data-node]").count();
    await app.frame().getByRole("menuitem", { name: "Texture Coordinate" }).click();
    await app.frame().locator("[data-node]").nth(count).waitFor();
  },

  // A knife cut across the cube in Edit Mode, then back to Object Mode: the mesh Blender wrote back is drawn.
  async "a Knife cut in Edit Mode reaches Object Mode"() {
    await app.click();
    await app.page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
    const [x0, y0] = await app.point(0.3, 0.45), [x1, y1] = await app.point(0.7, 0.55);
    await app.page.mouse.move(x0, y0);
    await app.page.keyboard.press("k");
    await app.page.mouse.down();
    for (let i = 1; i <= 10; i++) await app.page.mouse.move(x0 + ((x1 - x0) * i) / 10, y0 + ((y1 - y0) * i) / 10);
    await app.page.mouse.up();
    await app.page.keyboard.press("Enter");
    await expectStats((s) => s.Verts[1] > 8);
    await app.page.keyboard.press("Tab");
    await app.until((b) => !b.world.editMode.active);
    await expectStats((s) => s.Verts > 8);
  },

  // Camera view at the view's camera zoom (Blender's camera border): Home (view3d.view_center_camera) fills the view
  // with the camera's frame, and Frame Selected (Numpad .) leaves camera view as Blender's navigation does.
  "camera view zooms with Home and Frame Selected leaves it": { open: { link: "tin-cans", node: "Tomato" }, async run() {
    const border = () => app.frame().evaluate(() => { const b = document.querySelector(".camera-border"), r = b.getBoundingClientRect(), c = document.querySelector(".viewport-canvas").getBoundingClientRect(); return b.hidden ? null : r.width / c.width; });
    await app.hover();
    await app.page.keyboard.press("Numpad0");
    await app.until((b) => b.views.input.state.cameraView);
    const before = await border();
    assert.ok(before > 0.45 && before < 0.55, `the frame at half the view: ${before}`);
    await app.bylonder((b) => b.world.view3dInvoke(b.views.input, "view3d.view_center_camera", {}));
    await app.settled();
    assert.ok((await border()) > 0.95, `Home: the frame fills the view: ${await border()}`);
    await app.hover();
    await app.page.keyboard.press("NumpadDecimal");
    await app.until((b) => !b.views.input.state.cameraView);
    assert.match(await app.frame().locator(".view-label").textContent(), /^User Perspective/);
  } },

  // At a display's 2.625 pixel ratio the UI unit is Blender's U.widget_unit there, whole device pixels: round(18 * 2.625)
  // plus a 2 pixel line width on each side, 51 pixels (Blender's own UI at that scale measures the same).
  "the UI unit is whole device pixels at a fractional pixel ratio": { open: { scale: 2.625 }, async run() {
    for (const frame of [app.page.mainFrame(), app.frame()]) {
      const row = await frame.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bl-row")));
      assert.ok(Math.abs(row * 2.625 - 51) < 1e-3, `${row} CSS pixels`);
    }
  } },

  // The interface draws its text in Blender's own UI font (Inter, from Blender's datafiles), as wide as Blender's.
  async "menus draw in Blender's Inter"() {
    await app.locator('[data-blender="VIEW3D_MT_object"]').first().click();
    const width = await app.frame().locator(".bl-menu .bl-menu-label", { hasText: "Duplicate Objects" }).first().evaluate(async (label) => {
      await document.fonts.ready;
      const text = document.createRange();
      text.selectNodeContents(label);
      return [...document.fonts].some((f) => f.family === "Inter" && f.status === "loaded") && text.getBoundingClientRect().width;
    });
    // Blender 5.2.3 draws "Duplicate Objects" 93 pixels wide at UI scale 1.
    assert.ok(Math.abs(width - 93) < 3, `Inter loaded and the label ${width} pixels wide`);
    await app.page.keyboard.press("Escape");
  },

  // A menu's separator is Blender's space at the scale in whole device pixels (Layout::separator, 7 at scale 1): at a
  // 2.625 pixel ratio 18, as Blender's Object menu measures between Snap and Duplicate Objects.
  "menu separators are Blender's space at a fractional pixel ratio": { open: { scale: 2.625 }, async run() {
    await app.locator('[data-blender="VIEW3D_MT_object"]').first().click();
    const space = await app.frame().locator(".bl-menu .bl-menu-sep").first().evaluate((sep) => sep.getBoundingClientRect().height * 2.625);
    assert.ok(Math.abs(space - 18) < 0.1, `${space} device pixels`);
    await app.page.keyboard.press("Escape");
  } },

  // A menu's sub-menu shows the shortcut that opens it, as Blender's (ui_menu_block_set_keymaps): Object > Apply, Ctrl A.
  async "a sub-menu shows its shortcut"() {
    await app.locator('[data-blender="VIEW3D_MT_object"]').first().click();
    const apply = app.frame().locator(".bl-menu .bl-menu-item", { hasText: "Apply" }).first();
    assert.equal(await apply.locator("kbd").textContent(), "Ctrl A");
    await app.page.keyboard.press("Escape");
  },

  // Looking through the camera, its own frame wire lies on the near plane, hidden under the camera border as Blender's
  // is (BKE_camera_view_frame_ex do_clip): the pixels just inside the border are the scene's, no dark line.
  "camera view draws no camera wire inside its border": { open: { link: "tin-cans", node: "Tomato" }, async run() {
    await app.hover();
    await app.page.keyboard.press("Numpad0");
    await app.until((b) => b.views.input.state.cameraView);
    await app.page.mouse.move(5, 500);
    await app.settled();
    const border = await app.frame().locator(".camera-border").boundingBox();
    const shot = await app.page.screenshot({ clip: { x: border.x + 1, y: border.y + border.height / 2, width: 6, height: 1 } });
    const column = await app.page.evaluate(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(0, 0, image.width, 1).data].filter((_, i) => i % 4 === 0);
    }, shot.toString("base64"));
    assert.ok(Math.max(...column) - Math.min(...column) < 24, `the pixels inside the border: ${column}`);
  } },

  // The Properties editor's tabs as Blender 5.2.3 draws them at UI scale 1 (measured from its screenshot): a 29 pixel
  // bar, tabs 27 by 28 flush with the main region, the first 8 pixels down, groups 8 pixels apart, the active tab in
  // the main region's color.
  async "the Properties editor's tabs have Blender's navigation bar metrics"() {
    const properties = app.locator("#properties-section");
    await properties.locator('[role="tab"][aria-label="Object"]').click();
    const { bar, tabs, active } = await properties.locator(".bl-navigation-bar").evaluate((bar) => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right }; };
      const selected = bar.querySelector('[role="tab"][aria-selected="true"]');
      return { bar: box(bar), tabs: [...bar.querySelectorAll('[role="tab"]')].map(box), active: getComputedStyle(selected).backgroundColor };
    });
    assert.equal(bar.width, 29);
    for (const tab of tabs) assert.deepEqual([tab.width, tab.height, tab.right], [27, 28, bar.right]);
    assert.deepEqual(tabs.slice(0, 3).map((tab) => tab.y - bar.y), [8, 44, 72], "Tool, then Render after a group gap");
    assert.equal(active, "rgb(48, 48, 48)");
  },

  // The region's focus on pointer enter must not take the keyboard back from the text field a click opens.
  async "a click on a Properties number field edits its text"() {
    await app.click();
    await app.locator('#properties-section [role="spinbutton"]').first().click();
    await app.locator("#properties-section input:focus").waitFor({ timeout: 3000 });
    await app.page.keyboard.press("Escape");
  },

  async "right click on a property opens Blender's button context menu"() {
    await app.click();
    await rightClick(...(await center(app.locator('#properties-section [role="spinbutton"]').first())));
    for (const item of ["Insert Keyframes", "Reset All to Default Values", "Copy Data Path"]) await app.frame().getByRole("menuitem", { name: item }).first().waitFor();
  },

  // docs/model.md 7: I over a material's color in the Properties editor (Viewport Display's Color, diffuse_color)
  // keys it in Main with the button operator on the button under the pointer, at the frames the Timeline sets.
  // (Drawing the evaluated albedo waits for Main-owned materials: Babylon's albedo follows the Principled BSDF's Base
  // Color, which the Surface panel shows once Main's node trees are Blender's own; tests/animate-material.test.js.)
  async "I over a material's color in the Properties editor keys it at the Timeline's frames"() {
    await app.click();
    const properties = app.locator("#properties-section"), tabs = properties.locator('[data-blender="context"]');
    const viewport = properties.locator('[data-blender="MATERIAL_PT_viewport"]');
    for (let i = (await tabs.count()) - 1; i >= 0 && !(await viewport.count()); i--) await tabs.nth(i).click();
    await viewport.locator("header").click();
    const color = properties.locator('[data-blender="diffuse_color"]').first();
    const keyAt = async (frame) => {
      await typeInto('[role="spinbutton"][aria-label="Current Frame"]', String(frame));
      await color.hover();
      await app.page.keyboard.press("i");
    };
    await keyAt(1);
    await keyAt(21);
    const keys = await app.bylonder((b) => b.world.animation.anim.fcurves(b.world.mainSync.materialOf(b.world.scene.getMeshByName("Cube").material))
      .map((f) => `${f.rna_path}[${f.array_index}] ${f.keys.map((k) => k.co[0]).join(",")}`));
    assert.deepEqual(keys, [0, 1, 2, 3].map((i) => `diffuse_color[${i}] 1,21`));
  },

  // The HUD region's panel draws the operator's RNA properties; a change re-runs it.
  // Blender's material panels over Main's node tree: the slot list's rows, the Surface panel's Principled BSDF and its
  // Base Color, which the Babylon material draws.
  async "the Material tab shows the slot list and the Principled BSDF, whose Base Color reaches the material"() {
    await app.click();
    const properties = app.locator("#properties-section"), tabs = properties.locator('[data-blender="context"]');
    const surface = properties.locator('[data-blender="EEVEE_MATERIAL_PT_surface"]');
    for (let i = (await tabs.count()) - 1; i >= 0 && !(await surface.count()); i--) await tabs.nth(i).click();
    const row = properties.locator(".bl-overlap").first(), [select, name] = [row.locator("> *").first(), row.locator("> *").nth(1)];
    const [a, b] = [await select.boundingBox(), await name.boundingBox()];
    assert.ok(Math.abs(a.y - b.y) < 2 && a.width > b.width / 2, "a slot's name lies over its row");
    await surface.getByRole("button", { name: "Principled BSDF" }).waitFor();
    await surface.locator('input[type="color"]').first().evaluate((e) => {
      e.value = "#ff0000";
      for (const type of ["input", "change"]) e.dispatchEvent(new Event(type, { bubbles: true }));
    });
    await app.until((b) => { const c = b.world.scene.getMeshByName("Cube").material.albedoColor; return c.r > 0.99 && c.g < 0.01; });
  },

  // Blender's particle systems from its Particles tab: one added emits points the view draws, its Cache panel's Bake runs
  // as Blender's job to its end in the module, and the system goes again.
  async "the Particles tab adds a particle system that emits, and its cache bakes"() {
    const properties = app.locator("#properties-section");
    await app.locator('[role="tab"][aria-label="Particles"]').click();
    await properties.getByRole("button", { name: "Add a particle system" }).click();
    for (const frame of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) await app.bylonder((b, f) => b.world.animation.time.configure({ frameCurrent: f }), frame);
    await app.until((b) => b.world.scene.meshes.some((m) => m.name.startsWith("__instances") && m.thinInstanceCount > 10));
    const cache = properties.locator('[data-blender="PARTICLE_PT_cache"]');
    await cache.locator("header").click();
    // Three times, the later ones from its cache: a bake works on Main on a thread of its own, which the page leaves to it.
    for (let i = 0; i < 3; i++) {
      await cache.getByRole("button", { name: "Bake", exact: true }).click();
      await cache.getByRole("button", { name: "Delete Bake" }).waitFor();
      await cache.getByRole("button", { name: "Delete Bake" }).click();
      await cache.getByRole("button", { name: "Bake", exact: true }).waitFor();
    }
    await properties.getByRole("button", { name: "Remove the selected particle system" }).click();
    await app.until((b) => !b.world.scene.meshes.some((m) => m.name.startsWith("__instances")));
    await typeInto('[role="spinbutton"][aria-label="Current Frame"]', "1");
  },

  // anim.change_frame runs as Blender's modal operator: the frame follows the pointer until the button is released. Drags
  // in a row are one undo step.
  async "dragging across the Timeline's frame numbers scrubs the frame"() {
    const box = await app.locator('.dock-content[data-section="timeline"] .bl-area-main').boundingBox(), frame = () => app.bylonder((b) => b.world.animation.time.frame);
    const y = box.y + 8, before = await frame();
    await app.page.mouse.click(box.x + 200, y);
    await app.page.mouse.move(box.x + 100, y);
    await app.page.mouse.down();
    const start = await frame();
    await app.page.mouse.move(box.x + 400, y, { steps: 8 });
    const dragging = await frame();
    await app.page.mouse.up();
    assert.ok(dragging > start + 10, `the frame follows the drag: ${start} to ${dragging}`);
    await app.page.keyboard.press("Control+z");
    await app.until((b, was) => b.world.animation.time.frame === was, before);
    await typeInto('[role="spinbutton"][aria-label="Current Frame"]', "1");
  },

  async "Add > Cylinder shows Adjust Last Operation, whose Vertices rebuild it"() {
    await app.click(0.3, 0.3);
    await app.page.keyboard.press("Shift+a");
    await app.frame().getByRole("menuitem", { name: "Mesh" }).first().click();
    await app.frame().getByRole("menuitem", { name: "Cylinder" }).first().click();
    const hud = app.locator("#redo-panel");
    await hud.getByText("Add Cylinder").click();
    for (const name of ["Vertices", "Radius", "Align", "Location X", "Rotation X"]) await hud.getByText(name, { exact: true }).first().waitFor();
    const vertices = () => app.bylonder((b) => b.editor.selection.nodes[0].getTotalVertices());
    const before = await vertices();
    await hud.locator("[role=spinbutton]").first().dblclick();
    await app.page.keyboard.press("Control+A");
    await app.page.keyboard.type("8");
    await app.page.keyboard.press("Enter");
    await app.until((b, n) => b.editor.selection.nodes[0].getTotalVertices() < n, before);
  },

  async "M opens Blender's Move to Collection menu, whose collection takes the object"() {
    await app.bylonder((b) => b.world.collections.create({ name: "Props" }));
    await app.click();
    await app.page.keyboard.press("m");
    await app.frame().locator(".bl-menu-item", { hasText: /^New Collection/ }).first().waitFor();
    await app.frame().locator(".bl-menu-item", { hasText: /^Collection/ }).first().click();
    await app.frame().locator(".bl-menu-item", { hasText: /^Props/ }).first().click();
    await app.until((b) => b.world.collections.all().find((c) => c.name === "Props").objects.length === 1);
  },

  async "right click on an area header opens Blender's Header menu, whose Vertical Split splits it"() {
    const areas = await app.frame().locator(".dock-leaf").count();
    const box = await app.frame().locator(".dock-heading").first().boundingBox();
    await rightClick(box.x + box.width - 40, box.y + box.height / 2);
    await app.frame().locator(".bl-menu-item", { hasText: /^Vertical Split/ }).click();
    await app.until((b, n) => document.querySelectorAll(".dock-leaf").length === n + 1, areas);
  },

  async "middle mouse orbits and Shift middle mouse pans"() {
    const view = () => app.frame().evaluate(() => { const c = window.__bylonder.views.input.editorCamera; return { alpha: c.position.x, x: c.target.x }; });
    const drag = async (shift) => {
      await app.hover(0.5, 0.5);
      if (shift) await app.page.keyboard.down("Shift");
      await app.page.mouse.down({ button: "middle" });
      const [x, y] = await app.point(0.6, 0.55);
      await app.page.mouse.move(x, y, { steps: 6 });
      await app.page.mouse.up({ button: "middle" });
      if (shift) await app.page.keyboard.up("Shift");
    };
    const start = await view();
    await drag(false);
    const orbited = await view();
    assert.notEqual(orbited.alpha, start.alpha, "orbit");
    await drag(true);
    assert.notEqual((await view()).x, orbited.x, "pan");
  },

  async "numpad 7 views from top, A selects all, X asks and deletes, Ctrl Z undoes"() {
    await app.click(0.3, 0.8);
    await app.page.keyboard.press("Numpad7");
    await app.until(() => /Top/.test(document.querySelector(".view-name").textContent));
    await app.page.keyboard.press("a");
    await app.until((b) => b.editor.selection.size === b.world.objects.length);
    const { Objects: [, total] } = await app.stats();
    // Over the Properties editor X is that editor's key, which has none.
    await app.locator(".bl-properties").hover();
    await app.page.keyboard.press("x");
    await app.hover(0.3, 0.8);
    assert.equal(await app.frame().getByRole("menuitem", { name: "Delete" }).count(), 0);
    await app.page.keyboard.press("x");
    await app.frame().getByRole("menuitem", { name: "Delete" }).click();
    await expectStats(({ Objects }) => Objects[1] === 0);
    await app.page.keyboard.press("Control+z");
    await expectStats(({ Objects }) => Objects[1] === total);
    // Drawn again, not only back in Main.
    await app.until((b, total) => b.world.objects.filter((n) => n.isEnabled(false)).length === total, total);
  },

  async "Outliner: click selects, drag moves into a collection, X deletes, Ctrl Z undoes"() {
    const region = app.frame().locator(".bl-outliner-region");
    const box = await region.boundingBox();
    // A row's place on the page, over its name, from the Outliner's own draw (region pixels, y up).
    const row = async (name) => {
      const [x, y] = await app.bylonder((b, name) => b.world.outliner.area.draw().draw.find((c) => c.op === "text" && c.text === name).at, name);
      return [box.x + x + 5, box.y + box.height - y - 4];
    };
    // Its icons are painted where Blender places them: the first collection icon's square, as the page shows it, has
    // the icon's light pixels.
    const at = await app.bylonder((b) => b.world.outliner.area.draw().draw.find((c) => c.op === "icon" && c.icon === "OUTLINER_COLLECTION").at);
    const shot = await app.page.screenshot({ clip: { x: box.x + at[0], y: box.y + box.height - at[1] - 16, width: 16, height: 16 } });
    const bright = await app.page.evaluate(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, image.width, image.height).data.some((value, i) => i % 4 === 0 && value > 120);
    }, shot.toString("base64"));
    assert.ok(bright, "the Outliner's collection icon is drawn");
    const cube = await row("Cube");
    await app.page.mouse.click(...cube);
    await app.until((b) => b.editor.selection.nodes.map((n) => n.name).join() === "Cube");
    const before = await app.bylonder((b) => b.world.collections.state.scene.objects.length);
    // A press soon after the click would be a double click (U.dbl_click_time), which renames instead of dragging.
    await app.page.waitForTimeout(400);
    await app.page.mouse.move(...cube);
    await app.page.mouse.down();
    await app.page.mouse.move(...(await row("Scene Collection")), { steps: 8 });
    await app.page.mouse.up();
    await app.until((b, n) => b.world.collections.state.scene.objects.length === n + 1, before);
    await app.page.mouse.move(...(await row("Cube")));
    await app.page.keyboard.press("x");
    await app.until((b) => !b.world.objects.some((n) => n.name === "Cube" && !n.metadata?.wbDeleted));
    await app.page.keyboard.press("Control+z");
    await app.until((b) => b.world.objects.some((n) => n.name === "Cube" && !n.metadata?.wbDeleted));
  },

  // Filter > Restriction Toggles > Selectable shows the arrow column; turned off for an object, a click on it in the 3D
  // Viewport selects nothing (object.hide_select).
  async "Outliner: the Selectable restriction toggle makes an object unselectable in the viewport"() {
    const header = app.frame().locator(".bl-outliner-header");
    await header.locator('[data-blender="OUTLINER_PT_filter"]').click();
    const popover = app.frame().locator(".bl-popover-block");
    await popover.locator('[data-blender="show_restrict_column_select"]').first().click();
    await app.page.keyboard.press("Escape");
    const region = app.frame().locator(".bl-outliner-region");
    const box = await region.boundingBox();
    const toggle = await app.bylonder((b) => {
      const { draw } = b.world.outliner.area.draw();
      const cube = draw.find((c) => c.op === "text" && c.text === "Cube");
      return draw.find((c) => c.op === "icon" && c.icon === "RESTRICT_SELECT_OFF" && Math.abs(c.at[1] + 3 - cube.at[1]) <= 2)?.at;
    });
    assert.ok(toggle, "the Cube's row has the Selectable toggle");
    await app.page.mouse.click(box.x + toggle[0] + 8, box.y + box.height - toggle[1] - 8);
    await app.until((b) => b.world.scene.getNodeByName("Cube").metadata?.wbLocked === true);
    await app.bylonder((b) => b.editor.selection.replace([]));
    await app.click();
    await app.page.waitForTimeout(500);
    assert.deepEqual(await app.bylonder((b) => b.editor.selection.nodes.map((n) => n.name)), [], "a click on the Cube selects nothing");
  },

  // Rows below the Outliner's fold: the wheel scrolls to them and a click picks them, Ctrl click adds and Shift click
  // selects the range, as outliner.item_activate does; the scroll-bar shows only as the mouse nears it.
  async "Outliner: the wheel scrolls to rows below the fold, and clicks pick a light and a camera there"() {
    await app.bylonder((b) => { for (let i = 0; i < 20; i++) b.runOperator("object.empty_add"); });
    await app.until((b) => b.world.objects.filter((n) => n.name.startsWith("Empty") && !n.metadata?.wbDeleted).length === 20);
    const region = app.frame().locator(".bl-outliner-region");
    const box = await region.boundingBox();
    const drawn = () => app.bylonder((b) => b.world.outliner.area.draw().draw);
    const row = async (name) => {
      const text = (await drawn()).find((c) => c.op === "text" && c.text === name);
      return text && text.at[1] > 4 && text.at[1] < box.height - 4 && [box.x + text.at[0] + 5, box.y + box.height - text.at[1] - 4];
    };
    assert.equal(await row("Light"), undefined, "Light is below the fold");
    await app.page.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
    // The scroll-bar's thumb opacity: Blender keeps it faint while the mouse is away.
    const bar = async () => (await drawn()).filter((c) => c.op === "roundbox" && c.rect[0] > box.width - 16).map((c) => c.inner[3]).at(-1);
    assert.ok(await bar() <= 0.5, "the scroll-bar is faint while the mouse is away from it");
    for (let i = 0; i < 20 && !(await row("Light")); i++) await app.page.mouse.wheel(0, 100);
    await app.page.waitForTimeout(500);
    await app.page.mouse.click(...(await row("Light")));
    await app.until((b) => b.editor.selection.nodes.map((n) => n.name).join() === "Light");
    await app.page.waitForTimeout(400);
    for (let i = 0; i < 20; i++) await app.page.mouse.wheel(0, -100);
    await app.page.waitForTimeout(500);
    await app.page.keyboard.down("Control");
    await app.page.mouse.click(...(await row("Camera")));
    await app.page.keyboard.up("Control");
    await app.until((b) => b.editor.selection.nodes.map((n) => n.name).sort().join() === "Camera,Light");
    await app.page.waitForTimeout(400);
    await app.page.mouse.click(...(await row("Camera")));
    await app.page.waitForTimeout(400);
    await app.page.keyboard.down("Shift");
    await app.page.mouse.click(...(await row("Empty")));
    await app.page.keyboard.up("Shift");
    await app.until((b) => b.editor.selection.nodes.map((n) => n.name).sort().join() === "Camera,Cube,Empty");
    await app.page.mouse.move(box.x + box.width - 6, box.y + box.height / 2);
    assert.ok(await bar() > 0.8, "the scroll-bar shows under the mouse");
  },

  async "Edit Mode: Tab, select all, extrude and confirm"() {
    await app.click();
    await app.page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
    await app.page.keyboard.press("a");
    const { Verts: [, before] } = await expectStats(({ Verts }) => Verts[0] > 0 && Verts[0] === Verts[1]);
    await app.page.keyboard.press("e");
    await app.hover(0.6, 0.3);
    await app.click(0.6, 0.3);
    await expectStats(({ Verts }) => Verts[1] > before);
    assert.equal(await app.bylonder((b) => !!b.world.wm.modal), false);
  },

  // Edit Mode on a curve or a text object is Blender's on Main's own object, whose evaluation the view draws: a Bézier
  // curve's points extrude, undo and redo, a box selects them and Numpad . (view3d.view_selected) frames them, and a text
  // takes typed characters.
  async "Edit Curve extrudes, undoes, box selects and frames a Bézier curve's points, Edit Text types into a text object"() {
    const editing = (on) => app.until((b, on) => (b.editor.selection.active?.metadata.wbMode === "EDIT") === on, on);
    const named = (prefix) => app.bylonder((b, prefix) => {
      const node = b.world.objects.find((n) => n.name.startsWith(prefix) && !n.metadata?.wbDeleted);
      return node && { points: node.metadata.wbCreation.curve.splines?.flatMap((s) => s.bezier_points ?? s.points).length, body: node.metadata.wbCreation.curve.text?.body,
        drawn: node.getTotalVertices() + node.getChildMeshes(true).reduce((n, c) => n + c.getTotalVertices(), 0) };
    }, prefix);
    await app.bylonder((b) => b.runOperator("curve.primitive_bezier_curve_add"));
    await app.until((b) => b.world.objects.some((n) => n.name.startsWith("BézierCurve")));
    await app.hover();
    await app.page.keyboard.press("Tab");
    await editing(true);
    await app.page.keyboard.press("a");
    await expectStats(({ Verts }) => Verts?.[0] === 2 && Verts[1] === 2);
    await app.page.keyboard.press("e");
    await app.hover(0.6, 0.3);
    await app.click(0.6, 0.3);
    // Both selected ends extrude, as in Blender.
    await expectStats(({ Verts }) => Verts?.[1] === 4);
    await app.page.keyboard.press("Control+z");
    await expectStats(({ Verts }) => Verts?.[1] === 2);
    await app.page.keyboard.press("Control+Shift+z");
    await expectStats(({ Verts }) => Verts?.[1] === 4);
    await app.page.keyboard.press("Alt+a");
    await expectStats(({ Verts }) => Verts?.[0] === 0);
    await app.page.keyboard.press("b");
    await app.hover(0.1, 0.1);
    await app.page.mouse.down();
    await app.hover(0.9, 0.9);
    await app.page.mouse.up();
    await expectStats(({ Verts }) => Verts?.[0] === 4);
    const eye = () => app.bylonder((b) => b.views.input.camera.position.asArray()), before = await eye();
    await app.page.keyboard.press("NumpadDecimal");
    await app.until((b, p) => b.views.input.camera.position.asArray().some((v, i) => Math.abs(v - p[i]) > 0.1), before);
    await app.page.keyboard.press("Tab");
    await editing(false);
    const curve = await named("BézierCurve");
    assert.equal(curve.points, 4, "the extruded points are the curve's");
    assert.ok(curve.drawn > 0, "the curve is drawn");
    await app.bylonder((b) => b.runOperator("object.text_add"));
    await app.until((b) => b.world.objects.some((n) => n.name.startsWith("Text")));
    const { drawn } = await named("Text");
    await app.page.keyboard.press("Tab");
    await editing(true);
    await app.page.keyboard.type("X");
    await app.page.keyboard.press("Tab");
    await editing(false);
    const text = await named("Text");
    assert.equal(text.body, "TextX");
    assert.ok(text.drawn > drawn, `the new letter is drawn: ${drawn} to ${text.drawn}`);
  },

  // Blender's Add Light makes an Area light Babylon draws as its rectangular area light, of Blender's size.
  async "Add Light > Area draws a rectangular area light"() {
    await app.bylonder((b) => b.runOperator("object.light_add", { type: "AREA" }));
    await app.until((b) => b.world.scene.lights.some((l) => l.getClassName() === "RectAreaLight"));
    await app.settled();
    const size = await app.bylonder((b) => { const l = b.world.scene.lights.find((l) => l.getClassName() === "RectAreaLight"); return [l.width, l.height]; });
    assert.deepEqual(size, [1, 1], "Blender's default size");
  },

  // A click in Edit Mode is Blender's view3d.select on Main's edit mesh, picking as in X-ray.
  async "Edit Mode: a click selects the face under it"() {
    await app.click();
    await app.page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
    await app.page.keyboard.press("3");
    await app.page.keyboard.press("Alt+a");
    await expectStats(({ Faces }) => Faces?.[0] === 0);
    await app.click();
    await expectStats(({ Faces }) => Faces?.[0] === 1);
  },

  // The header and tool settings draw again when Blender's listeners tag them: a mode switch, a tool change and a header
  // toggle show at once, and a selection leaves them as they were.
  async "the 3D View's header follows the mode, the tool and its toggles"() {
    const header = app.locator(".bl-view3d-header").first(), toolHeader = app.locator(".bl-tool-header").first();
    const shows = (locator, text) => app.until((b, [selector, text]) => document.querySelector(selector)?.innerText.includes(text), [locator, text]);
    await app.hover();
    await app.page.keyboard.press("Tab");
    await shows(".bl-view3d-header", "Edit Mode");
    await app.click();
    assert.match(await header.innerText(), /Edit Mode/);
    await app.bylonder((b) => b.runOperator("wm.tool_set_by_id", { name: "builtin.move" }));
    await shows(".bl-tool-header", "Orientation");
    await app.bylonder((b) => b.runOperator("wm.tool_set_by_id", { name: "builtin.select_box" }));
    await app.until(() => !document.querySelector(".bl-tool-header")?.innerText.includes("Orientation"));
    const proportional = header.locator('[data-blender="use_proportional_edit"]');
    await proportional.click();
    assert.equal(await proportional.getAttribute("aria-pressed"), "true");
    await proportional.click();
    assert.equal(await proportional.getAttribute("aria-pressed"), "false");
    assert.ok(await toolHeader.isVisible());
    await app.hover();
    await app.page.keyboard.press("Tab");
    await shows(".bl-view3d-header", "Object Mode");
  },

  // The header's mode menu (object.mode_set's enum, by Blender's object_mode_set_itemf) lists a mesh's modes once.
  async "the mode menu lists each mode once, and its Edit Mode enters Edit Mode"() {
    await app.click();
    await app.frame().locator("button", { hasText: "Object Mode" }).first().click();
    const items = await app.frame().getByRole("menuitem").allTextContents();
    assert.deepEqual(items.filter((item, i) => items.indexOf(item) !== i), [], `listed twice: ${items}`);
    await app.frame().getByRole("menuitem", { name: "Edit Mode" }).click();
    await app.until((b) => b.world.editMode.active);
    await app.page.keyboard.press("Tab");
    await app.until((b) => !b.world.editMode.active);
  },

  async "Add Modifier > Subdivision Surface subdivides the cube"() {
    await app.click();
    const { Verts: before } = await app.stats();
    await app.locator('[role="tab"][aria-label="Modifiers"]').click();
    await app.frame().getByRole("button", { name: "Add Modifier" }).click();
    await app.frame().getByRole("menuitem", { name: "Generate" }).hover();
    await app.frame().getByRole("menuitem", { name: "Subdivision Surface" }).click();
    await expectStats(({ Verts }) => Verts > before);
  },

  async "3D View draws Workbench shading and overlay extras, and an empty selects by its axes"() {
    const drawn = await app.bylonder((b) => {
      const { scene } = b.world, camera = b.views.input.camera;
      return {
        solid: scene.getMeshByName("Cube").getMaterialForRenderPass(camera.renderPassId)?.name,
        extras: scene.meshes.filter((m) => m.name.startsWith("__extra ")).map((m) => m.name.slice(8)).sort(),
      };
    });
    // With the object ids its Outline reads, which Blender's startup file has on.
    assert.equal(drawn.solid, "__workbenchSolidId");
    for (const shape of ["camera_frame", "camera_tria", "light_point_lines", "ground_line"]) assert.ok(drawn.extras.includes(shape), shape);
    // A Plain Axes empty at Blender's (3, -3, 0): clicking its Z axis selects it.
    const [fx, fy] = await app.bylonder((b) => {
      const empty = new BABYLON.TransformNode("Empty", b.world.scene);
      empty.position.set(3, 0, -3);
      b.world.objects.push(empty);
      const view = b.views.input, { width, height } = view.canvas;
      const p = BABYLON.Vector3.Project(new BABYLON.Vector3(3, 0.6, -3), BABYLON.Matrix.Identity(), view.camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
      return [p.x / width, p.y / height];
    });
    await app.click(fx, fy);
    await app.until((b) => b.editor.selection.nodes.some((n) => n.name === "Empty"));
  },

  // The object follows the mouse from the first G on: its projection moves as far as the mouse did.
  "G moves the object with the mouse, from the first G": { open: { example: null, node: "sphere" }, async run() {
    const screen = () => app.bylonder((b) => {
      const node = b.world.objects.find((o) => o.name === "sphere"), view = b.views.input, { width, height } = view.canvas;
      const p = BABYLON.Vector3.Project(node.getAbsolutePosition(), BABYLON.Matrix.Identity(), view.camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
      const scale = view.canvas.getBoundingClientRect().width / width;
      return [p.x / width, p.y / height, p.x * scale, p.y * scale];
    });
    const [fx, fy] = await screen();
    await app.click(fx, fy);
    await app.until((b) => b.editor.selection.nodes.map((n) => n.name).join() === "sphere");
    for (const dx of [60, -40]) {
      const [gx, gy, x0, y0] = await screen(), [x, y] = await app.point(gx, gy);
      await app.page.mouse.move(x + 5, y + 5, { steps: 5 });
      await app.page.waitForTimeout(150);
      await app.page.keyboard.press("g");
      await app.page.mouse.move(x + 5 + dx, y + 5, { steps: 10 });
      await app.page.mouse.click(x + 5 + dx, y + 5);
      await app.until((b) => !b.world.wm.modal);
      const [, , x1, y1] = await screen();
      assert.ok(Math.abs(x1 - x0 - dx) < 2 && Math.abs(y1 - y0) < 2, `moved by ${[x1 - x0, y1 - y0]} px for ${dx} px`);
    }
  } },

  // A number field's drag changes the value by the pixels moved from the first move on: the End frame, an integer, by
  // one frame per two pixels; a second drag back undoes it. Inside the window the pointer stays unlocked, so no lock's
  // first move (Chromium's jump from the lock's origin) reaches the value.
  async "dragging a number field changes it by the pixels moved"() {
    const end = app.locator('[role="spinbutton"][aria-label="End"]');
    for (const [dx, expected] of [[40, "270"], [-40, "250"]]) {
      const box = await end.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      await app.page.mouse.move(x, y);
      await app.page.mouse.down();
      await app.page.mouse.move(x + dx, y, { steps: 10 });
      assert.equal(await app.frame().evaluate(() => !!document.pointerLockElement), false);
      await app.page.mouse.up();
      assert.equal(await end.getAttribute("aria-valuenow"), expected);
    }
  },

  "a hemispheric light selects where it is drawn and moves with G X 2": { open: { example: null, node: "sphere" }, async run() {
    // The new project's light has a direction and no position of its own in Babylon.
    const at = () => app.bylonder((b) => {
      const light = b.world.objects.find((o) => o.getClassName?.() === "HemisphericLight");
      light.position.set(1, 0.5, 3);
      const view = b.views.input, { width, height } = view.canvas;
      const p = BABYLON.Vector3.Project(light.getAbsolutePosition(), BABYLON.Matrix.Identity(), view.camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
      return [p.x / width, p.y / height];
    });
    const [fx, fy] = await at();
    await app.click(fx, fy);
    await app.until((b) => b.editor.selection.nodes.map((n) => n.getClassName?.()).join() === "HemisphericLight");
    await app.page.keyboard.press("g");
    await app.page.keyboard.press("x");
    await app.page.keyboard.type("2");
    await app.page.keyboard.press("Enter");
    await app.until((b) => Math.abs(b.editor.selection.nodes[0].position.x - 3) < 1e-4);
  } },

  async "Cursor tool places the 3D cursor on the cube's surface"() {
    await app.locator('[data-tool="builtin.cursor"]').click();
    await app.click(0.5, 0.45);
    // On the surface up to the depth margin's few pixels (ED_view3d_autodist takes the nearest depth around the mouse).
    await app.until((b) => Math.abs(Math.max(...b.world.sceneSettings.state.cursor.location.map(Math.abs)) - 1) < 0.1);
  },

  async "Inset Faces tool insets the cube from its handle"() {
    await app.click();
    await app.page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
    await app.page.keyboard.press("a");
    await app.locator('[data-tool="builtin.inset_faces"]').click();
    // Each face on its own, as a closed cube has no region boundary to inset.
    await app.frame().getByText("Individual", { exact: true }).first().click();
    // From the edge of the handle (36 pixels around the selection's center) toward the center, which insets more.
    const [x, y] = await app.point();
    await app.page.mouse.move(x + 30, y);
    await app.page.mouse.down();
    await app.page.mouse.move(x + 2, y, { steps: 10 });
    await app.page.mouse.up();
    await app.until((b) => b.world.editMode.mesh.faces_num === 30);
  },

  async "Loop Cut tool cuts the ring under the pointer and slides it"() {
    await editMeshTool("builtin.loop_cut");
    const [x, y] = await screenOf([1, 1, 0]);
    await app.page.mouse.move(x, y, { steps: 4 });
    await app.page.mouse.down();
    await app.page.mouse.move(x + 20, y - 15, { steps: 6 });
    await app.page.mouse.up();
    await app.until((b) => b.world.editMode.mesh.faces_num === 10);
  },

  async "Spin tool's gizmo button spins the cube about Z"() {
    await editMeshTool("builtin.spin");
    // The Z axis' first button: from the 3D cursor, the gizmo radius (2.3 times 75 pixels) along Y turned 45 degrees.
    const [fx, fy] = await app.bylonder((b) => {
      const view = b.views.input, { width, height } = view.canvas, cssScale = view.canvas.getBoundingClientRect().width / width;
      const project = (v) => BABYLON.Vector3.Project(v, BABYLON.Matrix.Identity(), view.camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
      const origin = project(BABYLON.Vector3.Zero()), right = project(view.camera.getDirection(BABYLON.Vector3.Right()));
      const pixelsPerUnit = Math.hypot(right.x - origin.x, right.y - origin.y) * cssScale;
      const button = project(new BABYLON.Vector3(-Math.SQRT1_2, 0, Math.SQRT1_2).scale((2.3 * 75) / pixelsPerUnit));
      return [button.x / width, button.y / height];
    });
    await app.hover(fx, fy);
    await app.page.mouse.down();
    await app.page.mouse.up();
    await app.until((b) => b.world.editMode.mesh.faces_num === 78);
  },

  async "Knife tool cuts across the cube's faces"() {
    await editMeshTool("builtin.knife");
    const [x, y] = await app.point();
    await app.page.mouse.move(x - 120, y + 10);
    await app.page.mouse.down();
    await app.page.mouse.move(x + 120, y - 10, { steps: 12 });
    await app.page.mouse.up();
    await app.page.keyboard.press("Enter");
    await app.until((b) => b.world.editMode.mesh.faces_num > 6);
  },

  async "Bisect tool cuts the cube along the dragged line"() {
    await editMeshTool("builtin.bisect", { group: "builtin.knife", label: "Bisect" });
    const [x, y] = await app.point();
    await app.page.mouse.move(x - 150, y - 60);
    await app.page.mouse.down();
    await app.page.mouse.move(x + 150, y + 70, { steps: 10 });
    await app.page.mouse.up();
    await app.until((b) => b.world.editMode.mesh.faces_num > 6);
  },

  // On a closed mesh no vertex is on a boundary, so the tool's preselection is the vertex nearest the pointer, which a
  // drag moves (gizmo_preselect_elem_test_select).
  async "Poly Build tool moves the vertex under the pointer"() {
    await editMeshTool("builtin.poly_build");
    const positions = () => app.bylonder((b) => Array.from(b.world.editMode.mesh.vert_positions).join());
    const before = await positions();
    const [x, y] = await screenOf([1, 1, 0]);
    await app.page.mouse.move(x, y, { steps: 4 });
    await app.page.mouse.down();
    await app.page.mouse.move(x + 40, y + 30, { steps: 6 });
    await app.page.mouse.up();
    await app.until((b, before) => b.world.editMode.mesh.verts_num === 8 && Array.from(b.world.editMode.mesh.vert_positions).join() !== before, before);
  },

  async "Annotate tool draws a stroke, Measure tool a ruler"() {
    const tools = app.locator("#viewport-section .bl-toolbar");
    await tools.locator('[data-tool="builtin.annotate"]').click();
    const [x, y] = await app.point(0.3, 0.3);
    await app.page.mouse.move(x, y);
    await app.page.mouse.down();
    await app.page.mouse.move(x + 120, y + 40, { steps: 12 });
    await app.page.mouse.up();
    await app.until((b) => b.world.annotations.layers.some((l) => !l.ruler && l.frames?.some((f) => f.strokes.length)));
    await tools.locator('[data-tool="builtin.measure"]').click();
    await app.page.mouse.move(x, y + 200);
    await app.page.mouse.down();
    await app.page.mouse.move(x + 150, y + 220, { steps: 10 });
    await app.page.mouse.up();
    await app.until((b) => b.world.annotations.rulerLayer()?.frames?.some((f) => f.strokes.length));
  },

  // The outline is drawn in screen space (overlay-outline.js): scaling the cube leaves its width in pixels as it was.
  // Its pixels are the view's own at full resolution: at the harness's reduced one a pixel wide outline blends away.
  "the selection outline keeps its pixel width when the cube is scaled by 3": { open: { fullResolution: true }, async run() {
    await app.click();
    const width = async () => {
      const runs = await selectionOutlineRuns();
      assert.equal(runs.length, 2, `outline runs ${runs.map(({ width }) => width)}`);
      return (runs[0].width + runs[1].width) / 2;
    };
    const unscaled = await width();
    await app.hover(0.25, 0.75);
    for (const key of ["s", "3", "Enter"]) await app.page.keyboard.press(key);
    await app.until((b) => Math.abs(b.world.scene.getMeshByName("Cube").scaling.x - 3) < 1e-6);
    const scaled = await width();
    assert.ok(unscaled >= 1 && unscaled <= 4, `outline ${unscaled} px wide`);
    assert.ok(Math.abs(scaled - unscaled) <= 0.5, `outline ${unscaled} px wide at scale 1, ${scaled} px at scale 3`);
  } },

  // Overlays follow the view when Solid's Outline pass draws first (its input is the view's targets): View Selected
  // moves the selection outline out to the framed cube's silhouette.
  // Solid's Outline (Viewport Shading) is on from the start, as in Blender.
  async "the selection outline follows View Selected with Solid's Outline on"() {
    await app.click();
    await app.hover(0.25, 0.75);
    const span = async () => {
      const runs = await selectionOutlineRuns();
      assert.equal(runs.length, 2, `outline runs at ${runs.map(({ x }) => x)}`);
      return runs[1].x - runs[0].x;
    };
    const before = await span();
    await app.page.keyboard.press("NumpadDecimal");
    await app.settled();
    const after = await span();
    assert.ok(after > before * 1.5, `outline ${before} px across before View Selected, ${after} px after`);
  },

  // Rendered keeps the overlays, drawn over the view transform's result as Blender's draw manager does: the selection
  // outline shows in the colors it has in Solid.
  async "Rendered shading keeps the overlays in their own colors"() {
    await app.click();
    const outline = async (shading) => {
      await app.bylonder((b, type) => b.views.input.setShading(type), shading);
      await app.until((b) => b.views.idle);
      // Outline pixels (orange) on a row across the cube below its origin, and the brightest one's color.
      return app.bylonder(async (b) => {
        const { canvas } = b.views.input, { width, height } = canvas;
        const context = new OffscreenCanvas(width, height).getContext("2d");
        context.drawImage(await createImageBitmap(canvas), 0, 0);
        const { data } = context.getImageData(0, Math.round(height * 0.55), width, 1), pixels = [];
        for (let x = 0; x < width; x++) {
          const [r, g, b] = data.subarray(x * 4, x * 4 + 3);
          if (r - b > 90 && r > 140 && b < 0.6 * g) pixels.push([r, g, b]);
        }
        return { count: pixels.length, color: pixels.sort((p, q) => q[0] + q[1] - p[0] - p[1])[0] };
      });
    };
    const solid = await outline("solid"), rendered = await outline("rendered");
    await outline("solid");
    assert.ok(rendered.count >= 2, `outline pixels in Rendered: ${rendered.count}`);
    assert.ok(solid.color.every((c, i) => Math.abs(c - rendered.color[i]) <= 24), `outline ${rendered.color} in Rendered, ${solid.color} in Solid`);
  },

  // A face turned away from the light is lit from behind, as EEVEE lights back faces: a floor upside down under the
  // light shows as the floor the right way up, not self-shadowed.
  async "Rendered shading lights a floor upside down as the right way up"() {
    const floor = async (rotation) => {
      await app.bylonder((b, rotation) => b.runOperator("mesh.primitive_plane_add", { size: 40, location: [0, 0, -1], rotation }), rotation);
      await app.settled();
      await app.bylonder((b) => b.views.input.setShading("rendered"));
      // The film's samples, all of them (a view that compiles its shaders slowly may converge before a frame count).
      await app.until((b) => b.world.scene.isReady() && b.world.renderSettings.converged(), null, 60000);
      const mean = await app.bylonder(async (b) => {
        const { canvas } = b.views.input, { width, height } = canvas, scene = b.world.scene;
        b.views.wake();
        await new Promise((done) => scene.onAfterRenderObservable.addOnce(done));
        const context = new OffscreenCanvas(width, height).getContext("2d");
        context.drawImage(await createImageBitmap(canvas), 0, 0);
        const { data } = context.getImageData(0, Math.round(height * 0.8), width, Math.round(height * 0.15));
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
        return sum / (data.length * 0.75);
      });
      await app.bylonder((b) => b.views.input.setShading("solid"));
      await app.page.keyboard.press("Control+z");
      await app.settled();
      return mean;
    };
    const up = await floor([0, 0, 0]), down = await floor([Math.PI, 0, 0]);
    assert.ok(Math.abs(up - down) < 4, `the floor's mean ${up.toFixed(1)} the right way up, ${down.toFixed(1)} upside down`);
  },

  // The scene's compositor shows in Rendered shading only as Viewport Shading > Compositor says
  // (View3DShading.use_compositor, Disabled by default as in Blender); on or off, the view draws its overlays over its
  // render, as Blender's draw manager draws them after the compositor.
  "Rendered shading composites only when the view's Compositor is on": { open: { example: null, node: "sphere" }, async run() {
    await app.bylonder((b) => b.world.compositor.setEnabled(true));
    const view = (use_compositor) => app.bylonder(async (b, use_compositor) => {
      const v = b.views.input;
      v.setShading("rendered");
      v.setCompositor(use_compositor);
      await new Promise((done) => b.world.scene.onAfterRenderObservable.addOnce(done));
      return { composites: v.wantsCompositor, grid: b.world.scene.meshes.some((m) => m.metadata?.gridIter !== undefined && m.isEnabled()) };
    }, use_compositor);
    assert.deepEqual(await view("DISABLED"), { composites: false, grid: true });
    assert.deepEqual(await view("ALWAYS"), { composites: true, grid: true });
    await view("DISABLED");
  } },

  // Screen Trace reflects every glossy surface, as EEVEE's does: a dielectric's reflectivity (0.04, Blender's default
  // IOR) is traced, not skipped as Babylon's threshold would, so wet ground mirrors the lights in a Rendered view.
  "Screen Trace reflects a dielectric surface": { open: { example: null, node: "sphere" }, async run() {
    const threshold = await app.bylonder(async (b) => {
      b.world.renderSettings.set("eevee.useRaytracing", true);
      b.views.input.setShading("rendered");
      for (let i = 0; i < 5; i++) { b.views.wake?.(); await Promise.race([new Promise((done) => b.world.scene.onAfterRenderObservable.addOnce(done)), new Promise((done) => setTimeout(done, 100))]); }
      const trace = b.world.scene.postProcessRenderPipelineManager.supportedPipelines.find((p) => p._name.includes("screenTrace"));
      b.world.renderSettings.set("eevee.useRaytracing", false);
      b.views.input.setShading("solid");
      return trace?.reflectivityThreshold;
    });
    assert.ok(threshold < 0.04, `the Rendered view's Screen Trace skips a dielectric's 0.04 reflectivity (threshold ${threshold})`);
  } },

  // A muted node passes its image through, as Blender's muting does: a Rendered view compositing as the tree is edited
  // (a muted Glare, Color Balance with its Lift far off and a Mix whose other color is a mask, added while it shows the
  // composite) shows the render as it is, and a node after the muted ones reads the render through them.
  "a muted compositor node passes the view's render through": { open: { example: null, node: "sphere" }, async run() {
    const pixels = (use_compositor) => app.bylonder(async (b, use_compositor) => {
      const v = b.views.input;
      v.state.overlays = false;
      v.setShading("rendered");
      v.setCompositor(use_compositor);
      // Twenty frames, the views kept drawing, or two seconds (a view that stops drawing shows what it last drew).
      for (let i = 0; i < 20; i++) { b.views.wake?.(); await Promise.race([new Promise((done) => b.world.scene.onAfterRenderObservable.addOnce(done)), new Promise((done) => setTimeout(done, 100))]); }
      const { canvas } = v, context = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
      context.drawImage(await createImageBitmap(canvas), 0, 0);
      return Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
    }, use_compositor);
    const edit = (fn) => app.bylonder(async (b, source) => {
      const c = b.world.compositor, g = c.group, socket = (sockets, id) => [...sockets].find((s) => s.identifier === id);
      (0, eval)(source)(g, socket);
      b.world.mainSync.view();
      await c.edit();
    }, String(fn));
    const differs = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
    await app.bylonder((b) => b.world.compositor.setEnabled(true));
    const plain = await pixels("DISABLED");
    await pixels("ALWAYS");
    await edit((g, socket) => {
      const glare = g.nodes.new("CompositorNodeGlare"), balance = g.nodes.new("CompositorNodeColorBalance");
      const mask = g.nodes.new("CompositorNodeEllipseMask"), mix = g.nodes.new("ShaderNodeMix");
      mix.data_type = "RGBA";
      balance.inputs.get("Color Lift").default_value = [0, 0, 4, 1];
      g.links.new(g.nodes.get("Render Layers").outputs.get("Image"), glare.inputs.get("Image"));
      g.links.new(glare.outputs.get("Image"), balance.inputs.get("Image"));
      g.links.new(balance.outputs.get("Image"), socket(mix.inputs, "A_Color"));
      g.links.new(mask.outputs.get("Mask"), socket(mix.inputs, "B_Color"));
      g.links.new(socket(mix.outputs, "Result_Color"), g.nodes.get("Group Output").inputs[0]);
      glare.mute = balance.mute = mix.mute = true;
    });
    const muted = await pixels("ALWAYS");
    // Color Balance at its defaults after the muted Glare leaves the render as it is.
    await edit((g) => {
      const balance = g.nodes.get("Color Balance");
      balance.mute = false;
      balance.inputs.get("Color Lift").default_value = [1, 1, 1, 1];
    });
    const after = await pixels("ALWAYS");
    await app.bylonder((b) => { b.views.input.setCompositor("DISABLED"); b.views.input.state.overlays = true; });
    assert.ok(differs(muted, plain) < 3, `the muted nodes' composite differs from the render by ${differs(muted, plain).toFixed(1)} on average`);
    assert.ok(differs(after, plain) < 3, `a node after a muted one differs from the render by ${differs(after, plain).toFixed(1)} on average`);
  } },
  // A Render Image of one sample draws what one of many does, its light's shadows too: the cube's shadow on a floor
  // under it from the startup scene's point light.
  async "Render Image of one sample draws the light's shadows"() {
    await app.bylonder((b) => { b.runOperator("mesh.primitive_plane_add", { size: 20, location: [0, 0, -1] }); b.world.renderSettings.set("render.resolutionX", 320); b.world.renderSettings.set("render.resolutionY", 180); });
    await app.settled();
    const render = async (samples) => {
      await app.bylonder((b, samples) => b.world.renderSettings.set("eevee.taaRenderSamples", samples), samples);
      await app.page.click('[data-blender="TOPBAR_MT_render"]');
      await app.page.getByRole("menuitem", { name: "Render Image" }).click();
      await rendered();
      const pixels = await app.bylonder(() => {
        const canvas = document.querySelector(".render-result canvas"), context = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
        context.drawImage(canvas, 0, 0);
        return Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
      });
      await app.frame().locator(".render-result [data-close]").click();
      return pixels;
    };
    const one = await render(1), four = await render(4);
    const mean = one.reduce((sum, v, i) => sum + Math.abs(v - four[i]), 0) / one.length;
    await app.page.keyboard.press("Control+z");
    assert.ok(mean < 4, `one sample differs from four by ${mean.toFixed(1)} on average`);
  },
  // Render Image renders whatever the output format, as Blender's does: one the browser cannot write (OpenEXR) saves
  // the still as PNG and says so.
  async "Render Image of a scene set to OpenEXR renders and saves a PNG"() {
    await app.bylonder((b) => { b.mainScene.render.image_settings.file_format = "OPEN_EXR"; b.world.renderSettings.set("render.resolutionX", 160); b.world.renderSettings.set("render.resolutionY", 90); });
    await app.page.click('[data-blender="TOPBAR_MT_render"]');
    await app.page.getByRole("menuitem", { name: "Render Image" }).click();
    await rendered();
    const status = await app.frame().evaluate((selector) => document.querySelector(selector).textContent, renderStatus);
    await app.frame().locator(".render-result [data-close]").click();
    await app.bylonder((b) => { b.mainScene.render.image_settings.file_format = "PNG"; });
    assert.match(status, /^Finished .*\.png.*saved as PNG: the browser cannot write OPEN_EXR files/);
  },
  // Render Image composites on Blender's CPU compositor and shows the composite at the render's size: Render Layers
  // straight into the Group Output gives the render as it is (a composite written at another size shows as stripes).
  // A material whose shader does not compile fails the render, named in the render window and Info, instead of
  // leaving it waiting.
  "Render Image reports a material whose shader does not compile": { open: { example: null, node: "sphere" }, async run() {
    await app.bylonder((b) => {
      const { ShaderMaterial } = globalThis.BABYLON, scene = b.world.scene;
      const broken = new ShaderMaterial("broken", scene, { vertexSource: "precision highp float;\nattribute vec3 position;\nuniform mat4 worldViewProjection;\nvoid main() { gl_Position = worldViewProjection * vec4(position, 1.0); }", fragmentSource: "precision highp float;\nvoid main() { gl_FragColor = undefined_color; }" }, { attributes: ["position"], uniforms: ["worldViewProjection"] });
      scene.getMeshByName("sphere").material = broken;
    });
    await app.page.click('[data-blender="TOPBAR_MT_render"]');
    await app.page.getByRole("menuitem", { name: "Render Image" }).click();
    await rendered();
    const status = await app.frame().evaluate((selector) => document.querySelector(selector).textContent, renderStatus);
    assert.match(status, /^Render failed: the shader of material "broken" did not compile/);
    await app.page.click('[data-workspace="scripting"]');
    // Info's lines wrap where the area ends.
    await app.until(() => /Renderfailed:theshaderofmaterial"broken"/.test(document.querySelector('[data-blender="INFO"]')?.textContent.replace(/\s+/g, "")), null, 10000);
    // Babylon logs the broken shader's code and error as errors of the page.
    app.errors.length = 0;
  } },

  "Render Image shows the composite at the render's size": { open: { example: null, node: "sphere" }, async run() {
    await app.bylonder((b) => { b.world.renderSettings.set("render.resolutionX", 1280); b.world.renderSettings.set("render.resolutionY", 720); });
    const render = async () => {
      await app.page.click('[data-blender="TOPBAR_MT_render"]');
      await app.page.getByRole("menuitem", { name: "Render Image" }).click();
      await rendered();
      return app.bylonder(() => {
        const canvas = document.querySelector(".render-result canvas"), context = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
        context.drawImage(canvas, 0, 0);
        return Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
      });
    };
    const plain = await render();
    await app.bylonder((b) => b.world.compositor.setEnabled(true));
    const composited = await render();
    const mean = composited.reduce((sum, v, i) => sum + Math.abs(v - plain[i]), 0) / composited.length;
    assert.ok(mean < 3, `the composite differs from the render by ${mean.toFixed(1)} on average`);
  } },
  // The Volumes example's light shafts draw in Rendered: its volume passes compile and fill the film (on WebGPU too).
  // Light Probe > Bake Light Cache: the Irradiance Volume bakes what each point sees, so the sky no longer lights the pot
  // in the room's corner (EEVEE's volume probes, draw/light-probes.js). Blender 5.2.3's EEVEE renders the pot 0.224 before
  // the bake and 0.150 after it at the example's resolution, 0.187 at the check's; the walls and ceiling, just outside the
  // volume, keep the world's light there too.
  "a baked Irradiance Volume shades the corner the sky does not reach": { open: { link: "light-probes", node: "Room Volume" }, async run() {
    // The pointer over the view first: a software GPU (CI) holds the page while it compiles Rendered's shaders.
    await app.hover();
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await app.page.keyboard.press("Numpad0");
    await app.until((b) => b.world.scene.isReady() && b.world.renderSettings.converged(), null, 90000);
    const pot = async () => {
      const [x, y] = await screenOf([1.8, 1.42, 0.3]);
      const shot = await app.page.screenshot({ clip: { x: x - 8, y: y - 8, width: 16, height: 16 } });
      return app.page.evaluate(async (png) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, image.width, image.height).data;
        return data.reduce((sum, value, i) => sum + (i % 4 === 3 ? 0 : value), 0) / (data.length * 0.75);
      }, shot.toString("base64"));
    };
    const before = await pot();
    // A quarter of the example's samples, so a software GPU (CI) bakes in time.
    await app.bylonder((b) => {
      b.editor.selection.replace([b.world.scene.getNodeByName("Room Volume")]);
      for (const [axis, value] of [["x", 6], ["y", 5], ["z", 4]]) b.runOperator("wm.context_set_int", { data_path: `object.data.resolution_${axis}`, value });
    });
    await app.settled();
    await app.bylonder((b) => b.runOperator("object.lightprobe_cache_bake", { subset: "ALL" }));
    await app.settled();
    await app.until((b) => b.world.renderSettings.converged(), null, 90000);
    const after = await pot();
    assert.ok(after < before * 0.9, `the pot's mean value before the bake ${before}, after ${after}`);
  } },

  // The bake's capture sees what is around each sample: inside a closed box (tests/fixtures/lightprobe-box.blend) no
  // direction meets the sky, so no sample keeps any visibility of it, and every sample sees front faces (valid).
  "an Irradiance Volume baked in a closed box sees no sky": { open: { example: null, node: null }, async run() {
    await openFile(fileURLToPath(new URL("../fixtures/lightprobe-box.blend", import.meta.url)));
    await app.until((b) => b.lightProbeCaches("Volume").length === 1, null, 60000);
    await app.bylonder((b) => b.runOperator("object.lightprobe_cache_bake", { subset: "ALL" }));
    await app.settled();
    const [cache] = await app.bylonder((b) => b.lightProbeCaches("Volume").map((c) => ({ visibility: Array.from(c.visibility[0]), validity: Array.from(c.validity) })));
    assert.ok(cache.visibility.every((v) => Math.abs(v) < 0.05), `visibility of the sky per sample: ${cache.visibility.map((v) => v.toFixed(2))}`);
    assert.ok(cache.validity.every((v) => v > 250), `validity per sample: ${cache.validity}`);
  } },

  "Volumes draw in Rendered shading": { open: { link: "volumes", node: null }, async run() {
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await app.until((b) => b.world.scene.isReady() && b.world.renderSettings.converged(), null, 90000);
    assert.ok(await app.bylonder((b) => b.world.scene.activeCamera._postProcesses.some((p) => p?.name === "__volumeResolve")), "the volumes resolve over the render");
  } },

  // An idle view does nothing, as Blender redraws and evaluates only on change: an opened .blend's Rendered view
  // neither evaluates Main nor saves it again once it settled.
  "an idle Rendered view of an opened .blend evaluates and saves nothing": { open: { link: "bouncing-ball", node: null }, async run() {
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await app.page.waitForTimeout(2000);
    const idle = await app.bylonder(async (b) => {
      const sync = b.world.mainSync, write = sync.projectBlend;
      let evaluated = 0, saved = 0;
      sync.projectBlend = () => { saved++; return write(); };
      const stop = sync.onEvaluated(() => evaluated++);
      await new Promise((done) => setTimeout(done, 3000));
      stop();
      sync.projectBlend = write;
      return { evaluated, saved };
    });
    assert.deepEqual(idle, { evaluated: 0, saved: 0 });
  } },
  // ... and, once its film holds all its samples, draws nothing: Bylonder's and Babylon's own render observers (a sun's
  // cascaded shadow) keep no view drawing.
  "an idle Rendered view of an opened .blend draws no frame": { open: { link: "bouncing-ball", node: null }, async run() {
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await quiet().catch(() => {});
    const drawn = await app.bylonder(async (b) => {
      const { engine } = b.world;
      let frames = 0;
      const counting = engine.onEndFrameObservable.add(() => { if (engine.views.some((view) => view.enabled)) frames++; });
      await new Promise((done) => setTimeout(done, 3000));
      engine.onEndFrameObservable.remove(counting);
      return { frames, converged: b.world.renderSettings.converged() };
    });
    assert.deepEqual(drawn, { frames: 0, converged: true });
  } },

  // The startup scene's too: its point light has no sun's cascade settings, which the scene sync wrote into Main at every
  // flush, so Main evaluated again and again.
  async "the startup scene's idle Rendered view evaluates nothing and draws no frame"() {
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await quiet().catch(() => {});
    const idle = await app.bylonder(async (b) => {
      const { engine, mainSync } = b.world;
      let evaluated = 0, frames = 0;
      const stop = mainSync.onEvaluated(() => evaluated++);
      const counting = engine.onEndFrameObservable.add(() => { if (engine.views.some((view) => view.enabled)) frames++; });
      await new Promise((done) => setTimeout(done, 3000));
      stop();
      engine.onEndFrameObservable.remove(counting);
      return { evaluated, frames };
    });
    assert.deepEqual(idle, { evaluated: 0, frames: 0 });
  },
  // A menu redraws its own region, as Blender's do: hovering its items draws no frame of the 3D View under it.
  async "hovering a menu's items draws no view frame"() {
    await app.locator('.bl-pulldown[data-blender="VIEW3D_MT_object"]').first().click();
    await app.locator(".bl-menu .bl-menu-item").first().waitFor();
    await quiet();
    await app.bylonder((b) => { const { engine } = b.world; b.viewFrames = 0; b.counting = engine.onEndFrameObservable.add(() => { if (engine.views.some((v) => v.enabled)) b.viewFrames++; }); });
    for (const item of (await app.locator(".bl-menu").first().locator(".bl-menu-item").all()).slice(0, 10)) await item.hover({ timeout: 3000 }).catch(() => {});
    const drawn = await app.bylonder((b) => { b.world.engine.onEndFrameObservable.remove(b.counting); return b.viewFrames; });
    await app.page.keyboard.press("Escape");
    assert.equal(drawn, 0, `view frames while hovering a menu: ${drawn}`);
  },
  // Reading the system clipboard asks the user for permission, so entering a view must not read it.
  async "hovering a view reads nothing from the clipboard"() {
    await app.frame().evaluate(() => { window.clipboardReads = 0; navigator.clipboard.readText = async () => { window.clipboardReads++; return ""; }; });
    await app.hover(0.2, 0.2);
    await app.hover(0.6, 0.6);
    await app.frame().evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    await app.settled();
    assert.equal(await app.frame().evaluate(() => window.clipboardReads), 0);
  },
  // Navigating changes where the view looks and its name, not its header: Blender redraws the window region only, so
  // orbiting draws no header or tool settings again.
  async "navigating the view redraws its name, not its header"() {
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("Numpad6");
    await app.settled();
    await quiet();
    await app.bylonder((b) => { const regions = b.views.input.regions, draw = regions.draw; b.headerDraws = 0; regions.draw = () => { b.headerDraws++; draw(); }; });
    for (const key of ["Numpad4", "Numpad8", "Numpad1"]) await app.page.keyboard.press(key);
    await app.until((b) => b.views.input.section.querySelector(".view-name").textContent === "Front Orthographic").catch(() => {});
    const after = await app.bylonder((b) => ({ draws: b.headerDraws, name: b.views.input.section.querySelector(".view-name").textContent }));
    assert.deepEqual(after, { draws: 0, name: "Front Orthographic" });
  },

  // Material Preview accumulates its samples through a film as EEVEE's viewport does, then goes idle; where nothing is
  // drawn it shows the view's own background (the theme's), not the color-managed world.
  async "Material Preview converges through its film over the view's background"() {
    await app.bylonder((b) => b.views.input.setShading("material"));
    await app.until((b) => b.views.idle, null, 30000).catch(() => {});
    const view = await app.bylonder(async (b) => {
      const { canvas, camera } = b.views.input, context = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
      context.drawImage(await createImageBitmap(canvas), 0, 0);
      return { film: !!b.world.renderSettings.film(camera), converged: b.world.renderSettings.converged(), idle: b.views.idle, corner: Array.from(context.getImageData(4, canvas.height - 4, 1, 1).data.slice(0, 3)) };
    });
    await app.bylonder((b) => b.views.input.setShading("solid"));
    const theme = await app.bylonder(async (b) => {
      await new Promise((done) => b.world.scene.onAfterRenderObservable.addOnce(done));
      const { canvas } = b.views.input, context = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
      context.drawImage(await createImageBitmap(canvas), 0, 0);
      return Array.from(context.getImageData(4, canvas.height - 4, 1, 1).data.slice(0, 3));
    });
    assert.deepEqual({ ...view, corner: undefined }, { film: true, converged: true, idle: true, corner: undefined });
    assert.ok(view.corner.every((c, i) => Math.abs(c - theme[i]) <= 2), `the background ${view.corner}, the theme's ${theme}`);
  },
  // A curve drawn as lines (a curve without bevel, a modifier's loose edges): the lines' own Babylon material stays out
  // of Main, so the idle view evaluates nothing and draws no frame, as with the startup scene.
  async "an idle view of a curve drawn as lines evaluates nothing and draws no frame"() {
    await app.bylonder((b) => { b.runOperator("curve.primitive_bezier_curve_add", {}); b.runOperator("object.modifier_add", { type: "ARRAY" }); });
    await app.settled();
    await app.bylonder((b) => b.views.input.setShading("material"));
    await quiet().catch(() => {});
    const idle = await app.bylonder(async (b) => {
      const { engine, mainSync } = b.world;
      let evaluated = 0, frames = 0;
      const stop = mainSync.onEvaluated(() => evaluated++);
      const counting = engine.onEndFrameObservable.add(() => { if (engine.views.some((view) => view.enabled)) frames++; });
      await new Promise((done) => setTimeout(done, 3000));
      stop();
      engine.onEndFrameObservable.remove(counting);
      return { evaluated, frames, lineMaterialsInMain: b.world.materials.all().filter((m) => m.name === "colorShader").length };
    });
    assert.deepEqual(idle, { evaluated: 0, frames: 0, lineMaterialsInMain: 0 });
  },
  // A Dithered surface's shadow is drawn by its own shader (ShadowDepthWrapper), whose world position a point light's
  // shadow reads as worldPos: the wrapper names the variable the material's vertex shader holds it in. Unnamed, the
  // shadow's shader failed to compile and was compiled again every frame (bike_ride: 3.5 frames/s in Rendered).
  "a Dithered material's shadow reads its world position by the name its shader gives it": { open: { link: "shader-gallery", node: "Checker" }, async run() {
    await app.bylonder((b) => {
      b.editor.selection.replace([b.world.scene.getNodeByName("Half Transparent")]);
      b.runOperator("wm.context_set_enum", { data_path: "object.active_material.surface_render_method", value: "DITHERED" });
    });
    await app.settled();
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await app.until((b) => b.views.idle, null, 60000);
    const named = await app.bylonder((b) => {
      const mesh = b.world.scene.getNodeByName("Half Transparent"), [from, to] = mesh.material.shadowDepthWrapper?._options?.remappedVariables ?? [];
      // The material's own pass, the view's camera's.
      const vertex = mesh.subMeshes[0]._drawWrappers[b.views.input.camera.renderPassId]?.effect?.vertexSourceCode ?? "";
      return { from, declared: !!to && vertex.includes(` ${to} = `) };
    });
    assert.deepEqual(named, { from: "worldPos", declared: true });
  } },
  // The Texture tab's preview is the texture evaluated over the preview (render_preview.cc shader_preview_texture):
  // Clouds, a field of grays, not one color.
  async "the Texture tab previews the displaced sphere's Clouds texture"() {
    await displacedSphere(app);
    const image = app.locator('[data-blender="TEXTURE_PT_preview"] .bl-preview img').first();
    const preview = () => image.evaluate(async (img) => {
      await img.decode();
      const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext("2d");
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data;
      let min = 255, max = 0, chroma = 0;
      for (let i = 0; i < d.length; i += 4) { min = Math.min(min, d[i]); max = Math.max(max, d[i]); chroma = Math.max(chroma, Math.abs(d[i] - d[i + 1]), Math.abs(d[i + 1] - d[i + 2])); }
      return { spread: max - min, chroma };
    }, null, { timeout: 30000 });
    // The preview of the texture's first type (Image or Movie, black without an image) shows until Clouds' is made.
    let { spread, chroma } = await preview();
    for (const until = Date.now() + 30000; spread <= 60 && Date.now() < until; ({ spread, chroma } = await preview())) await app.page.waitForTimeout(250);
    assert.ok(chroma <= 2, `a grayscale texture previews in grays (channels apart by up to ${chroma})`);
    assert.ok(spread > 60, `the clouds' values spread over ${spread} of 255`);
  },

  // The selection outline keeps its list of outlined meshes while the selection stays: refilling it at every frame made
  // Babylon mark every mesh's lights dirty, so every material resolved its shader again each frame.
  async "the selection outline leaves materials alone from frame to frame"() {
    await app.click();
    await app.settled();
    const marked = await app.bylonder(async (b) => {
      const { engine, scene } = b.world;
      let marks = 0;
      const meshes = scene.meshes.filter((m) => m._markSubMeshesAsLightDirty);
      for (const mesh of meshes) { const mark = mesh._markSubMeshesAsLightDirty.bind(mesh); mesh._markSubMeshesAsLightDirty = (...args) => { marks++; return mark(...args); }; }
      const waking = engine.onBeginFrameObservable.add(() => b.views.wake());
      await new Promise((done) => setTimeout(done, 1000));
      engine.onBeginFrameObservable.remove(waking);
      for (const mesh of meshes) delete mesh._markSubMeshesAsLightDirty;
      return { outlined: b.editor.selection.size, marks };
    });
    assert.deepEqual(marked, { outlined: 1, marks: 0 });
  },
  // The floor grid fades through geometry on its plane, as Blender's four offset iterations draw it: a plane at z 0 keeps
  // the X axis showing over it.
  async "the floor grid's axes show over a plane on the floor"() {
    await app.bylonder((b) => b.runOperator("mesh.primitive_plane_add", { size: 40 }));
    await app.settled();
    await app.until((b) => b.views.idle);
    const axis = await app.bylonder(async (b) => {
      const { canvas } = b.views.input, { width, height } = canvas;
      const context = new OffscreenCanvas(width, height).getContext("2d");
      context.drawImage(await createImageBitmap(canvas), 0, 0);
      const { data } = context.getImageData(0, Math.round(height * 0.6), width, Math.round(height * 0.35));
      let red = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] > data[i + 1] + 40 && data[i] > data[i + 2] + 40) red++;
      return red;
    });
    await app.page.keyboard.press("Control+z");
    await app.settled();
    assert.ok(axis > 20, `X axis pixels over the plane: ${axis}`);
  },

  // Display As > Wire draws an object as its edges in Solid, its surface left to renders, as in Blender.
  async "an object displayed as wire shows its edges in Solid"() {
    await app.bylonder((b) => b.runOperator("wm.context_set_enum", { data_path: "object.display_type", value: "WIRE" }));
    await app.settled();
    await app.until((b) => b.views.idle);
    const drawn = await app.bylonder((b) => { const cube = b.world.scene.getMeshByName("Cube"); return { surface: cube.isVisible, edges: !!b.world.scene.getMeshByName("__wire Cube")?.isVisible }; });
    await app.bylonder((b) => b.runOperator("wm.context_set_enum", { data_path: "object.display_type", value: "TEXTURED" }));
    await app.settled();
    assert.deepEqual(drawn, { surface: false, edges: true });
  },

  async "split a 3D Viewport and switch its shading"() {
    // Drag the corner of the area under the 3D Viewport (the viewport is laid over its area) inward.
    const leaf = await app.frame().evaluate(() => {
      const view = document.querySelector(".viewport-area").getBoundingClientRect();
      return [...document.querySelectorAll(".dock-leaf")].findIndex((leaf) => {
        const r = leaf.getBoundingClientRect();
        return r.left <= view.left && r.right >= view.right && r.top <= view.top && r.bottom >= view.bottom;
      });
    });
    const corner = await app.locator(".dock-leaf").nth(leaf).locator(".dock-corner").boundingBox();
    const x = corner.x + corner.width / 2, y = corner.y + corner.height / 2;
    await app.page.mouse.move(x, y);
    await app.page.mouse.down();
    await app.page.mouse.move(x - 200, y, { steps: 8 });
    await app.page.mouse.up();
    await app.until((b) => b.views.all.filter((v) => v.nav).length === 2);
    await app.locator('.bl-view3d-header [data-value="WIREFRAME"]').nth(1).click();
    assert.deepEqual(await app.bylonder((b) => b.views.all.filter((v) => v.nav).map((v) => v.state.shading).sort()), ["solid", "wire"]);
  },

  // docs/lava-material.md: a UV sphere displaced by a Clouds texture, then a lava material made from Blender's nodes in
  // the Shading workspace's Shader Editor, shown in Material Preview.
  async "Displace with a Clouds texture, and a lava material from the Shader Editor's nodes in Material Preview"() {
    await displacedSphere(app);
    // Displaced by the clouds: the subdivided sphere's radius varies from point to point.
    await app.until((b) => {
      const p = b.world.scene.getMeshByName("Sphere").getVerticesData("position"), r = [];
      for (let i = 0; i < p.length; i += 3) r.push(Math.hypot(p[i], p[i + 1], p[i + 2]));
      return p.length > 7000 * 3 && Math.max(...r) - Math.min(...r) > 0.1;
    }, null, 30000);
    await lavaMaterial(app);
    const FUNCTIONS = ["node_noise_tex_fbm_4d", "valtorgb_opti_linear", "node_bump", "bl_tex_coord"];
    await app.until((b, functions) => {
      const m = b.world.scene.getMeshByName("Sphere").material, code = m._fragmentCompilationState?._builtCompilationString ?? "";
      return !m._buildIsInProgress && functions.every((f) => code.includes(f));
    }, FUNCTIONS, 60000);
    const links = await app.bylonder((b) => b.world.scene.getMeshByName("Sphere").material.attachedBlocks.flatMap((block) => block.inputs
      .filter((i) => i.connectedPoint && block.declared?.(i.name)).map((i) => `${i.connectedPoint.ownerBlock.getClassName()} ${i.connectedPoint.name} > ${block.getClassName()} ${i.name}`)));
    assert.deepEqual(links.sort(), ["ShaderNodeBsdfPrincipled BSDF > ShaderNodeOutputMaterial Surface", "ShaderNodeBump Normal > ShaderNodeBsdfPrincipled Normal", "ShaderNodeTexCoord Object > ShaderNodeTexNoise Vector",
      "ShaderNodeTexCoord Object > ShaderNodeTexNoise Vector", "ShaderNodeTexNoise Fac > ShaderNodeBsdfPrincipled Emission Strength", "ShaderNodeTexNoise Fac > ShaderNodeBump Height",
      "ShaderNodeTexNoise Fac > ShaderNodeValToRGB Fac", "ShaderNodeValToRGB Color > ShaderNodeBsdfPrincipled Emission Color"]);
    // Material Preview draws the sphere glowing: without overlays, the middle of it is redder than blue (a plain white
    // one is neither).
    await app.bylonder((b) => { b.views.input.state.overlays = false; b.views.wake(); });
    await app.until((b) => b.views.idle, null, 60000);
    const redder = await app.bylonder(async (b) => {
      // The view's canvas as the page shows it (WebGPU's readPixels gives its swap chain's BGRA bytes).
      const { canvas, camera } = b.views.input, context = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
      b.views.wake();
      await new Promise((resolve) => b.world.scene.onAfterRenderObservable.addOnce(resolve));
      context.drawImage(await createImageBitmap(canvas), 0, 0);
      const { centerWorld, radiusWorld } = b.world.scene.getMeshByName("Sphere").getBoundingInfo().boundingSphere;
      const at = (point) => BABYLON.Vector3.Project(point, BABYLON.Matrix.Identity(), camera.getTransformationMatrix(), { x: 0, y: 0, width: canvas.width, height: canvas.height });
      const center = at(centerWorld), half = Math.round(BABYLON.Vector3.Distance(center, at(centerWorld.add(camera.getDirection(BABYLON.Vector3.Up()).scale(radiusWorld / 2)))));
      const pixels = context.getImageData(Math.round(center.x) - half, Math.round(center.y) - half, 2 * half, 2 * half).data;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] - pixels[i + 2];
      return (4 * sum) / pixels.length;
    });
    assert.ok(redder > 10, `the sphere's red is ${redder} above its blue`);
  },

  // The Scripting workspace's Python Console is Blender's own over the module's CPython, and the Text Editor runs a
  // script; Info reports the operator.
  async "Scripting: the console adds a cube, a script moves the object"() {
    await app.page.click('[data-workspace="scripting"]');
    const pythonConsole = app.locator('[data-blender="CONSOLE"]'), textEditor = app.locator('[data-blender="TEXT_EDITOR"]');
    await pythonConsole.waitFor();
    await app.until(() => /PYTHON\s*INTERACTIVE\s*CONSOLE/.test(document.querySelector('[data-blender="CONSOLE"]').textContent), null, 180000);
    const before = await app.bylonder((b) => b.world.objects.length);
    await pythonConsole.hover();
    await app.page.keyboard.type("bpy.ops.mesh.primitive_cube_add()");
    await app.page.keyboard.press("Enter");
    await app.until((b, n) => b.world.objects.length > n, before);
    await app.until(() => /bpy\.ops\.mesh\.primitive_cube_add\(/.test(document.querySelector('[data-blender="INFO"]').textContent));
    await textEditor.hover();
    await app.page.keyboard.press("Alt+n");
    await app.page.keyboard.type("import bpy\nbpy.context.object.location.x = 2\n");
    await app.page.keyboard.press("Alt+p");
    await app.until((b) => Math.abs(b.editor.selection.nodes.at(-1).position.x - 2) < 1e-6, null, 60000);
    // Back in Layout, the hidden Text Editor takes no key of the 3D View's.
    const texts = () => app.bylonder((b) => [...b.modules.bpyRna.blendData().texts].map((text) => text.as_string()));
    const written = await texts();
    await app.page.click('[data-workspace="layout"]');
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("g");
    await app.page.keyboard.press("Escape");
    await app.settled();
    assert.deepEqual(await texts(), written);
  },

  // Camera view looks through the scene camera in the view's own Solid shading, with its overlays (the bones).
  "camera view keeps Solid shading and overlays": { open: { example: "Rigged Character", node: "Rig" }, async run() {
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("Numpad0");
    await app.until((b) => b.views.input.state.cameraView);
    const view = await app.bylonder((b) => { const v = b.views.input; return { rendered: v.rendered, shading: b.world.workbench.shading(v.camera), overlaysOff: v.section.classList.contains("overlays-off") }; });
    assert.deepEqual(view, { rendered: false, shading: "solid", overlaysOff: false });
  } },

  // An orthographic scene camera frames the scene through Numpad 0 by its Orthographic Scale, as in Blender.
  "an orthographic camera shows the scene through Numpad 0": { open: {}, async run() {
    await app.bylonder((b) => b.runOperator("wm.context_set_enum", { data_path: "scene.camera.data.type", value: "ORTHO" }));
    await app.settled();
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("Numpad0");
    await app.until((b) => b.views.input.state.cameraView);
    const cube = await app.bylonder((b) => {
      const { camera } = b.views.input, engine = b.world.engine, w = engine.getRenderWidth(), h = engine.getRenderHeight();
      const p = BABYLON.Vector3.Project(b.world.scene.getMeshByName("Cube").getAbsolutePosition(), BABYLON.Matrix.Identity(), camera.getTransformationMatrix(), { x: 0, y: 0, width: w, height: h });
      return { ortho: camera.mode === BABYLON.Camera.ORTHOGRAPHIC_CAMERA, x: p.x / w, y: p.y / h, width: camera.orthoRight - camera.orthoLeft };
    });
    assert.ok(cube.ortho, "the camera is orthographic");
    assert.ok(cube.width > 1 && cube.width < 100, `ortho bounds from the scale, not pixels: ${cube.width}`);
    assert.ok(cube.x > 0.1 && cube.x < 0.9 && cube.y > 0.1 && cube.y < 0.9, `the cube is in view: ${cube.x}, ${cube.y}`);
  } },

  // Align Active Camera to View (Ctrl Alt Numpad 0) moves the scene camera to the view's eye and looks through it.
  "Align Active Camera to View moves the camera to the view": { open: { example: "Rigged Character", node: "Rig" }, async run() {
    await app.hover(0.5, 0.5);
    const eye = await app.bylonder((b) => b.views.input.camera.computeWorldMatrix(true).getTranslation().asArray());
    await app.page.keyboard.press("Control+Alt+Numpad0");
    await app.until((b) => b.views.input.state.cameraView);
    const camera = await app.bylonder((b) => b.views.input.camera.computeWorldMatrix(true).getTranslation().asArray());
    camera.forEach((v, i) => assert.ok(Math.abs(v - eye[i]) < 1e-3, `camera ${camera} at the view's eye ${eye}`));
  } },

  // A sculpt stroke is one undo step (Blender's sculpt undo pushes it): Ctrl Z takes it back and stays in Sculpt Mode.
  // A smaller window shows the cube larger, under the whole brush.
  "Ctrl Z undoes a sculpt stroke in Sculpt Mode": { open: { size: { width: 1280, height: 720 } }, async run() {
    const state = () => app.bylonder((b) => ({ mode: b.world.mainModes.mode(), size: b.world.scene.getMeshByName("Cube").getVerticesData("position").reduce((sum, v) => sum + Math.abs(v), 0) }));
    await app.bylonder((b) => b.runOperator("object.mode_set", { mode: "SCULPT" }));
    await app.settled();
    const before = await state();
    const [x, y] = await app.point(0.5, 0.5);
    await app.page.mouse.move(x - 60, y);
    await app.page.mouse.down();
    for (let i = 1; i <= 30; i++) await app.page.mouse.move(x - 60 + i * 4, y + i);
    await app.page.mouse.up();
    await app.until((b, size) => Math.abs(b.world.scene.getMeshByName("Cube").getVerticesData("position").reduce((sum, v) => sum + Math.abs(v), 0) - size) > 1e-3, before.size);
    await app.page.keyboard.press("Control+z");
    await app.settled();
    assert.deepEqual(await state(), before);
  } },

  // The UV Editor shows its toolbar and tool settings, not its Sidebar, as Blender's UV Editing does, and N shows and
  // hides the Sidebar (wm.context_toggle and Blender's region animation, screen.region_blend).
  async "UV Editor: N shows and hides the Sidebar"() {
    await app.page.click('[data-workspace="modeling"]');
    await app.hover(0.2, 0.5);
    // Ctrl Page Down to the UV Editing workspace, whose UV Editor the resting pointer is over then.
    for (const workspace of ["sculpting", "uv-editing"]) {
      await app.page.keyboard.press("Control+PageDown");
      await app.page.locator(`[data-workspace="${workspace}"].active`).waitFor();
      await app.settled();
    }
    const regions = () => app.bylonder(() => {
      const editor = document.querySelector('[data-blender="IMAGE_EDITOR"]');
      return { sidebar: !!editor.querySelector(".bl-sidebar"), toolHeader: !!editor.querySelector(".bl-tool-header") };
    });
    assert.deepEqual(await regions(), { sidebar: false, toolHeader: true });
    for (const sidebar of [true, false]) {
      await app.page.keyboard.press("n");
      await app.until((b, shown) => !!document.querySelector('[data-blender="IMAGE_EDITOR"] .bl-sidebar') === shown, sidebar);
    }
  },

  // Texture Paint: a stroke on Suzanne in the 3D Viewport and one in the Image Editor paint her image, Ctrl Z takes a
  // stroke back, and the UV Editing workspace shows her UVs over it.
  "Texture Paint paints in the 3D Viewport and the Image Editor": { open: { link: "texture-paint", node: "Vase" }, async run() {
    const painted = () => app.bylonder((b) => {
      const pixels = b.modules.bpyRna.blendData().images.get("Vase Paint").pixels;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 401) sum += pixels[i];
      return sum;
    });
    const stroke = async (box, [x0, y0], [x1, y1]) => {
      await app.page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
      await app.page.mouse.down();
      for (let i = 1; i <= 20; i++) await app.page.mouse.move(box.x + box.width * (x0 + (x1 - x0) * i / 20), box.y + box.height * (y0 + (y1 - y0) * i / 20));
      await app.page.mouse.up();
      await app.settled();
    };
    await app.page.click('[data-workspace="texture-paint"]');
    await app.settled();
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("NumpadDecimal");
    await app.settled();
    const view = await app.frame().locator(".viewport-canvas").first().boundingBox();
    const before = await painted();
    await stroke(view, [0.4, 0.45], [0.6, 0.5]);
    const stroked = await painted();
    assert.notEqual(stroked, before, "the 3D stroke paints the image");
    await app.page.keyboard.press("Control+z");
    await app.settled();
    assert.equal(await painted(), before, "Ctrl Z takes the stroke back");
    await stroke(await app.frame().locator("#image-section").boundingBox(), [0.2, 0.7], [0.5, 0.4]);
    assert.notEqual(await painted(), before, "the Image Editor stroke paints the image");
    await app.page.click('[data-workspace="uv-editing"]');
    await app.settled();
    assert.ok(await app.frame().locator("#image-section canvas.bl-image-view").isVisible(), "the UV Editor draws");
  } },

  // Grease Pencil: the Bouncing Ball's drawings draw as GreasedLine and fill meshes; a drag in Draw Mode draws a stroke
  // (one undo step), and the Fill tool's Pixel solver, rendered on Babylon, fills a closed shape.
  "Grease Pencil draws, fills and undoes a stroke": { open: { link: "bouncing-ball", node: "Bouncing Ball" }, async run() {
    const curves = () => app.bylonder((b) => b.world.mainSync.blender.greasePencil({ repack: true }).filter((d) => !d.onion).reduce((n, d) => n + d.curves.length / 5, 0));
    assert.ok(await app.bylonder((b) => b.world.scene.meshes.some((m) => m.getClassName() === "GreasedLineMesh" && m.getTotalVertices())), "strokes draw as GreasedLine");
    await app.bylonder((b) => b.runOperator("object.mode_set", { mode: "PAINT_GREASE_PENCIL" }));
    await app.settled();
    const before = await curves();
    const drag = async (points) => {
      await app.page.mouse.move(...(await app.point(...points[0])));
      await app.page.mouse.down();
      for (let s = 1; s < points.length; s++) for (let k = 1; k <= 10; k++) {
        const [[x0, y0], [x1, y1]] = [points[s - 1], points[s]];
        await app.page.mouse.move(...(await app.point(x0 + (x1 - x0) * k / 10, y0 + (y1 - y0) * k / 10)));
      }
      // Held still past the moves' redraws: the release alone must draw the finished stroke.
      await app.page.waitForTimeout(800);
      const rendered = await app.bylonder((b) => b.world.scene.getRenderId());
      await app.page.mouse.up();
      await app.settled();
      await app.until((b, id) => b.world.scene.getRenderId() > id, rendered);
    };
    await drag([[0.35, 0.3], [0.65, 0.3], [0.65, 0.55], [0.35, 0.55], [0.35, 0.3]]);
    assert.equal(await curves(), before + 1, "the drag drew a stroke");
    await app.bylonder((b) => b.runOperator("brush.asset_activate", { asset_library_type: "ESSENTIALS", relative_asset_identifier: "brushes/essentials_brushes-gp_draw.blend/Brush/Fill" }));
    await app.bylonder((b) => { b.modules.bpyRna.contextStruct().tool_settings.gpencil_paint.brush.gpencil_settings.fill_solver = "PIXEL"; });
    await app.click(0.5, 0.42);
    await app.settled();
    assert.equal(await curves(), before + 2, "the Pixel solver filled the square");
    await app.page.keyboard.press("Control+z");
    await app.settled();
    assert.equal(await curves(), before + 1, "Ctrl Z undoes the fill");
  } },

  // Looking through a .blend's camera, a drag in Draw Mode draws a stroke and leaves the camera where it is.
  "Grease Pencil draws through a .blend's camera without turning it": { open: { link: "bouncing-ball", node: "Bouncing Ball" }, async run() {
    const curves = () => app.bylonder((b) => b.world.mainSync.blender.greasePencil({ repack: true }).filter((d) => !d.onion).reduce((n, d) => n + d.curves.length / 5, 0));
    const view = () => app.bylonder((b) => Array.from(b.views.input.camera.getViewMatrix().m).map((v) => +v.toFixed(5)));
    await app.hover();
    await app.page.keyboard.press("Numpad0");
    await app.bylonder((b) => b.runOperator("object.mode_set", { mode: "PAINT_GREASE_PENCIL" }));
    await app.settled();
    const [before, looking] = [await curves(), await view()];
    await app.page.mouse.move(...(await app.point(0.3, 0.3)));
    await app.page.mouse.down();
    for (let k = 1; k <= 12; k++) await app.page.mouse.move(...(await app.point(0.3 + 0.4 * k / 12, 0.3 + 0.1 * k / 12)));
    await app.page.mouse.up();
    await app.settled();
    assert.equal(await curves(), before + 1, "the drag drew a stroke");
    assert.deepEqual(await view(), looking, "the camera did not turn");
  } },

  // Properties > Data of a Grease Pencil object: its layers panel, whose buttons include unbounded ranges.
  "Grease Pencil's Data properties open": { open: { link: "bouncing-ball", node: "Bouncing Ball" }, async run() {
    await app.bylonder((b) => b.editor.selection.replace([b.world.objects.find((o) => o.name === "Bouncing Ball")]));
    await app.locator('#properties-section [role="tab"][aria-label="Data"]').click();
    await app.locator('#properties-section').getByText("Layers").first().waitFor();
  } },

  // A pen in Draw Mode: one move event carrying coalesced moves draws them all, and the pen's eraser end erases. The
  // events are the page's own PointerEvents, as a tablet gives them (pressure, tilt, coalesced moves, button 5).
  "Grease Pencil takes a pen's coalesced moves and its eraser end": { open: { link: "grease-pencil", node: "Dusk Lake" }, async run() {
    const points = () => app.bylonder((b) => b.world.mainSync.blender.greasePencil({ repack: true }).filter((d) => !d.onion).reduce((n, d) => n + d.points.length / 14, 0));
    await app.bylonder((b) => b.runOperator("object.mode_set", { mode: "PAINT_GREASE_PENCIL" }));
    await app.settled();
    const pen = (strokes, { button = 0, buttons = 1 } = {}) => app.bylonder((b, [strokes, button, buttons]) => {
      const canvas = b.views.input.canvas, rect = canvas.getBoundingClientRect();
      const at = ([fx, fy], pressure) => ({ clientX: rect.left + rect.width * fx, clientY: rect.top + rect.height * fy, pointerType: "pen", pointerId: 2, pressure, tiltX: 30, tiltY: -10, bubbles: true });
      for (const path of strokes) {
        // A pen hovers where it then touches down, as a tablet's pen does.
        canvas.dispatchEvent(new PointerEvent("pointermove", { ...at(path[0], 0), buttons: 0 }));
        canvas.dispatchEvent(new PointerEvent("pointerdown", { ...at(path[0], 0.5), button, buttons }));
        const moves = path.slice(1).map((p, i) => new PointerEvent("pointermove", { ...at(p, 0.5 + 0.4 * i / path.length), buttons }));
        canvas.dispatchEvent(new PointerEvent("pointermove", { ...at(path.at(-1), 0.9), buttons, coalescedEvents: moves }));
        canvas.dispatchEvent(new PointerEvent("pointerup", { ...at(path.at(-1), 0), button, buttons: 0 }));
      }
    }, [strokes, button, buttons]);
    const wave = Array.from({ length: 40 }, (_, i) => [0.3 + i * 0.01, 0.35 + 0.08 * Math.sin(i / 4)]);
    const before = await points();
    await pen([wave]);
    await app.settled();
    const drawn = await points() - before;
    assert.ok(drawn > 10, `one event's coalesced moves drew a stroke of ${drawn} points`);
    await pen([[[0.28, 0.25], [0.5, 0.45], [0.72, 0.25]]], { button: 5, buttons: 32 });
    await app.settled();
    assert.ok(await points() < before + drawn, "the eraser end erased");
  } },

  // Shade Flat after Shade Smooth draws flat again (every face sharp is stored as one value of sharp_face).
  "Shade Flat after Shade Smooth draws flat faces": { open: {}, async run() {
    const normal = () => app.bylonder((b) => Array.from(b.world.scene.getMeshByName("Cube").getVerticesData("normal").slice(0, 3), (v) => Math.round(Math.abs(v) * 100) / 100));
    for (const op of ["object.shade_smooth", "object.shade_flat"]) {
      await app.bylonder((b, op) => b.runOperator(op, {}), op);
      await app.settled();
    }
    assert.equal((await normal()).filter((v) => v === 1).length, 1, `a face normal: ${await normal()}`);
  } },

  // The Shader Editor edits the active object's active material for any object type with materials: a Curves object's.
  "the Shader Editor edits a Curves object's material": { open: { example: "Sea Anemone", node: "Tentacles" }, async run() {
    await app.bylonder((b) => { b.editor.selection.replace([b.world.scene.getNodeByName("Tentacles")]); b.world.openNodeEditor("shader"); });
    await app.locator("#nodes-section [data-node]").first().waitFor();
  } },

  // The Geometry Nodes workspace's screen: the 3D Viewport, the Geometry Node Editor and the Timeline, the Outliner and
  // the Properties editor.
  async "the Geometry Nodes workspace shows the Geometry Node Editor"() {
    await app.page.click('[data-workspace="geometry-nodes"]');
    for (const id of ["viewport", "nodes", "timeline", "objects", "properties"]) await app.locator(`.dock-content[data-section="${id}"]`).waitFor();
    assert.equal(await app.locator('.dock-content[data-section="info"]').isVisible(), false);
    await app.locator('.dock-heading [data-blender="node.new_geometry_nodes_modifier"]').waitFor();
  },

  // The Compositing workspace's screen, as Blender's: the Image Editor beside the Properties editor, over the Compositor
  // and the Timeline.
  async "the Compositing workspace shows the Compositor"() {
    await app.page.click('[data-workspace="compositing"]');
    for (const id of ["image", "properties", "nodes", "timeline"]) await app.locator(`.dock-content[data-section="${id}"]`).waitFor();
    assert.equal(await app.locator('.dock-content[data-section="viewport"]').isVisible(), false);
    await app.locator('[data-blender="node.new_compositing_node_group"]').waitFor();
    await app.page.click('[data-workspace="layout"]');
  },

  // Opening the Video Sequencer on an empty edit offers to set it up; Remember keeps the choice in Bylonder's Preferences.
  "opening the Video Sequencer offers to set it up for video": { open: { example: "Volcanic Island", node: "Island" }, async run() {
    await app.bylonder((b) => b.world.animation.time.configure({ frameEnd: 48 }));
    // The Timeline's header is Blender's: its Editor Type is the area's ui_type.
    await app.locator(".dock-heading").filter({ has: app.frame().getByRole("button", { name: "Marker", exact: true }) }).locator('[data-blender="ui_type"]').click();
    await app.frame().getByRole("menuitem", { name: "Video Sequencer" }).click();
    const dialog = app.frame().getByRole("dialog", { name: "Set Up for Video Editing" });
    await dialog.getByRole("checkbox").last().click();
    await dialog.getByRole("button", { name: "Set Up" }).click();
    await app.until((b) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length === 2, null, 30000);
    const out = await app.bylonder((b) => {
      const { items, tracks } = b.world.sequenceEditor.state.edit.timeline, { image_settings, ffmpeg } = b.mainScene.render;
      return { strips: items.map((i) => [i.type, i.from, i.durationInFrames, tracks.find((t) => t.id === i.trackId).kind]),
        output: [image_settings.file_format, ffmpeg.format, ffmpeg.codec, ffmpeg.audio_codec], remembered: ["ask_sequencer_setup", "sequencer_setup_video", "sequencer_setup_scene", "sequencer_setup_audio"].map((name) => b.bylonderPreferences()[name]),
        live: b.sceneAudio.live(b.scenes[0].id) };
    });
    assert.deepEqual(out.strips, [["scene", 1, 48, "video"], ["audio", 1, 48, "audio"]]);
    assert.deepEqual(out.output, ["FFMPEG", "MPEG4", "H264", "AAC"]);
    assert.deepEqual(out.remembered, [false, true, true, true]);
    assert.ok(out.live, "the scene plays its sound live, so its strip is silent in the preview");
  } },

  // Output > Frame Rate runs Blender's preset scripts (scripts/presets/framerate); new scenes start at 60 fps.
  async "Frame Rate presets set the scene's fps"() {
    const fps = () => app.bylonder((b) => [b.mainScene.render.fps, +b.mainScene.render.fps_base.toFixed(3), +(b.world.animation.time.state.fps / b.world.animation.time.state.fpsBase).toFixed(2)]);
    assert.deepEqual(await fps(), [60, 1, 60]);
    await app.locator('[role="tab"][aria-label="Output"]').click();
    const choose = async (current, preset) => {
      await app.frame().locator('section[data-blender="RENDER_PT_format"]').getByRole("button", { name: current }).click();
      await app.frame().getByRole("menuitem", { name: preset, exact: true }).click();
    };
    await choose("60", "29.97");
    await app.until((b) => b.mainScene.render.fps === 30);
    assert.deepEqual(await fps(), [30, 1.001, 29.97]);
    await choose("29.97", "24");
    await app.until((b) => b.mainScene.render.fps === 24);
    assert.deepEqual(await fps(), [24, 1, 24]);
  },

  // Video with sound renders its frames in the live scene while the scene's sound mixes in a render context of its own:
  // frames come in from the start, with no mixing beforehand, the video has the sound, and Cancel stops it at once.
  "Render Animation to video mixes the scene's sound along with its frames": { open: { example: "Volcanic Island", node: "Island" }, async run() {
    await app.bylonder((b) => {
      b.world.animation.time.configure({ frameEnd: 24 });
      Object.assign(b.mainScene.render.image_settings, { media_type: "VIDEO", file_format: "FFMPEG" });
      Object.assign(b.mainScene.render.ffmpeg, { format: "WEBM", codec: "WEBM", audio_codec: "OPUS" });
    });
    const statuses = [];
    const download = app.page.waitForEvent("download", { timeout: 300000 });
    await menu("TOPBAR_MT_render", "Render Animation");
    while (true) {
      const status = await app.frame().evaluate((selector) => document.querySelector(selector).textContent, renderStatus);
      if (statuses.at(-1) !== status) statuses.push(status);
      if (/^(Finished|Render failed|Render cancelled)/.test(status)) break;
      await app.page.waitForTimeout(100);
    }
    assert.match(statuses.at(-1), /^Finished 24 frames/);
    const firstFrame = statuses.findIndex((s) => s.startsWith("Frame "));
    assert.ok(firstFrame >= 0 && !statuses.slice(0, firstFrame).some((s) => s.startsWith("Mixing")), `no mix before the frames: ${statuses.join(" / ")}`);
    assert.match(statuses.find((s) => !s.startsWith("Preparing")), /^Frame \d+ \|/);
    const file = `${tmpdir()}/smoke-render.webm`;
    await (await download).saveAs(file);
    const streams = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_streams", "-of", "json", file])).streams;
    const audio = streams.find((stream) => stream.codec_type === "audio");
    assert.ok(audio, "the video has a sound track");
    const { stderr } = spawnSync(ffmpeg, ["-hide_banner", "-i", file, "-map", "0:a", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
    const mean = Number(stderr.match(/mean_volume: (-?[\d.]+) dB/)?.[1]);
    assert.ok(mean > -60, `the sound track carries the scene's sound (mean ${mean} dB)`);
    await app.bylonder((b) => b.world.animation.time.configure({ frameEnd: 400 }));
    await menu("TOPBAR_MT_render", "Render Animation");
    await app.until((b, selector) => /^Frame \d+/.test(document.querySelector(selector).textContent), renderStatus, 60000);
    // Forced: Playwright's stability wait counts animation frames, which a software renderer (CI) spends on the render.
    await app.locator(".render-result [data-cancel]").click({ force: true });
    await app.until((b, selector) => document.querySelector(selector).textContent === "Render cancelled", renderStatus, 5000);
  } },

  // The video edit is saved with the action: once saved, it survives a reload, a project ZIP's
  // export and import, and a .blend's save and open.
  // The splash lists Blender's demo files (src/workspace/blender-demo-files.json); one downloads from the site's copy
  // only once confirmed, and opens as File > Open does.
  "the splash lists Blender's demo files and opens one once its download is confirmed": { open: { example: null, node: "sphere" }, async run() {
    await app.page.route("**/blender-demo-files/gizmo_array.blend", (route) => route.fulfill({ body: readFileSync(new URL("../fixtures/io/no-camera.blend", import.meta.url)) }));
    await menu("TOPBAR_MT_help", "Splash Screen");
    const splash = app.page.locator("dialog.bl-splash");
    await splash.getByRole("button", { name: "Blender Demo Files…" }).click();
    const { files } = JSON.parse(readFileSync(new URL("../../src/workspace/blender-demo-files.json", import.meta.url), "utf8"));
    for (const { title } of files) assert.equal(await splash.getByRole("button", { name: title, exact: true }).count(), 1, title);
    await splash.getByRole("button", { name: "Gizmo Array", exact: true }).click();
    const confirm = app.page.locator("dialog.workbench-dialog[open]");
    await confirm.getByText("MB from https://mirror.blender.org/demo/geometry-nodes/gizmo_array.blend").waitFor();
    await confirm.getByRole("button", { name: "Download and Open" }).click();
    await app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.world?.scene.getNodeByName("Cube"), null, { timeout: 120000 });
  } },

  // The splash's examples list the newest first, in a box taller than nine rows that darkens at its lower edge while more
  // rows are below (its bottom background scrolls with the rows, so it shows the hint until they end).
  "the splash's example list shows the newest first and hints that it scrolls": { open: { example: null, node: "sphere" }, async run() {
    await menu("TOPBAR_MT_help", "Splash Screen");
    const splash = app.page.locator("dialog.bl-splash");
    await splash.getByRole("button", { name: "Examples…" }).click();
    const list = splash.locator(".bl-splash-columns > div").first();
    const titles = await list.getByRole("button").allTextContents();
    // examples.js lists the examples newest first; the splash leaves out the application templates.
    const examples = readFileSync(new URL("../../src/workspace/examples.js", import.meta.url), "utf8");
    const newest = [...examples.matchAll(/\{ id: "[^"]+", title: "([^"]+)"(?!, template: true)/g)].slice(0, 2).map(([, title]) => title);
    assert.deepEqual(titles.slice(0, 2).map((t) => t.trim()), newest);
    const { client, scroll, rows } = await list.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight, rows: el.clientHeight / el.querySelector("button").offsetHeight }));
    assert.ok(scroll > client && rows > 10, `${rows} rows show of a list that scrolls`);
    assert.match(await list.evaluate((el) => getComputedStyle(el).backgroundAttachment), /local.*scroll/, "the edge's shade scrolls away with the rows");
  } },

  // Shading switched while Dithered node materials rebuild for the new lights (point, spot, area, with shadows): their
  // shadows and surfaces draw once rebuilt, with no shader or binding errors (on WebGPU too).
  "Dithered node materials draw with their lights' shadows from Material Preview to Rendered": { open: { example: null, node: "sphere" }, async run() {
    await openFromDisk(fileURLToPath(new URL("../fixtures/io/dithered-lights.blend", import.meta.url)));
    await app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.world?.scene.getNodeByName("Cube.003"), null, { timeout: 120000 });
    // A software renderer (CI) takes minutes over these shaders and their shadow maps, seconds per sample: a few do.
    await app.bylonder((b) => b.world.renderSettings.set("eevee.taaSamples", 4));
    for (const shading of ["material", "rendered"]) {
      await app.bylonder((b, shading) => b.views.input.setShading(shading), shading);
      await app.until((b) => b.world.scene.isReady(), null, 180000);
    }
    // All the film's samples, each drawing the shadows anew.
    await app.until((b) => b.world.renderSettings.converged(), null, 180000);
    assert.equal(await app.bylonder((b) => b.world.scene.lights.filter((l) => l.getShadowGenerator()).length), 4, "three lights and Material Preview's sun cast shadows");
  } },

  // The views stop drawing once an example settles: every render observer of the app's is registered
  // (runtime/app-observers.js), and one that is not keeps them drawing every frame. Island's own sun turns each frame,
  // a project's observer, so its views draw on.
  "Views go idle once an example settles, and draw on for a project's own render observer": { open: { link: "texture-paint", node: null }, async run() {
    for (const link of ["texture-paint", "city", "shader-gallery", "volumes", "neon-sign", "lava", "island"]) {
      if (link !== "texture-paint") {
        await app.page.evaluate((link) => {
          document.querySelector('iframe[src*="viewport.html"]').contentWindow.stale = true;
          location.hash = `#example=${link}`;
        }, link);
        await app.page.waitForFunction(() => {
          const w = document.querySelector('iframe[src*="viewport.html"]')?.contentWindow;
          return !!(w && !w.stale && w.__bylonder?.editor);
        }, null, { timeout: 180000 });
      }
      await app.settled();
      assert.equal(await app.bylonder((b) => b.views.idle), link !== "island", `${link}: views idle once settled`);
    }
  } },

  // A .blend whose scene has no camera (Blender's demo files often have none) opens into a working 3D Viewport.
  "File > Open of a .blend without a camera shows its scene": { open: { example: null, node: "sphere" }, async run() {
    await openFromDisk(fileURLToPath(new URL("../fixtures/io/no-camera.blend", import.meta.url)));
    await app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.world?.scene.getNodeByName("Cube"), null, { timeout: 120000 });
    await app.settled();
    assert.equal(await app.bylonder((b) => b.world.scene.getNodeByName("Camera")), null);
    // The file dialog closed over the 3D Viewport: the pointer already over it gives it the keys, as Blender's area under
    // the mouse takes them.
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("n");
    await app.until((b) => b.views.input.state.show_region_ui);
    // Without a camera, Numpad 0 keeps the user's view.
    await app.page.keyboard.press("Numpad0");
    await app.settled();
    assert.equal(await app.bylonder((b) => b.views.input.state.cameraView), false, "no camera view without a camera");
  } },

  // Add > Camera into the active collection while an object instances it (Pizza Delivery's pavement): the camera is
  // added and the outliner and Properties go on drawing. The status bar counts it and its instance, as Blender's does.
  async "Add > Camera into an instanced collection adds the camera"() {
    await app.bylonder((b) => {
      const C = b.modules.bpyRna.contextStruct(), set = C.blend_data.collections.new("Set");
      C.scene.collection.children.link(set);
      const instancer = C.blend_data.objects.new("Instancer", null);
      Object.assign(instancer, { instance_type: "COLLECTION", instance_collection: set });
      C.scene.collection.objects.link(instancer);
      C.view_layer.active_layer_collection = C.view_layer.layer_collection.children.get("Set");
    });
    await app.settled();
    // The status bar updates every 250 ms.
    await app.page.waitForTimeout(500);
    const cameras = await app.bylonder((b) => b.world.scene.cameras.length), { Objects: [, total] } = await app.stats();
    await app.hover();
    await app.page.keyboard.press("Shift+A");
    await app.frame().getByRole("menuitem", { name: "Camera", exact: true }).click();
    await app.until((b, count) => b.world.scene.cameras.length > count, cameras);
    await expectStats(({ Objects }) => Objects[0] === 1 && Objects[1] === total + 2);
    const name = await app.bylonder((b) => b.editor.selection.active.name);
    await app.until((b, name) => b.world.outliner.area.draw().draw.some((c) => c.op === "text" && c.text === name), name);
    await app.locator('#properties-section [role="tab"][aria-label="Object"]').click();
    await app.until(() => /Transform/.test(document.querySelector("#properties-section").textContent));
  },

  async "The Video Sequencer's edit survives a reload, a project ZIP and a .blend"() {
    const strips = () => app.bylonder((b) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length ?? 0);
    const ready = () => app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 120000 });
    await app.bylonder(async (b) => { await (await b.sequencer.menus()).Add.find((entry) => entry.label === "Scene").items()[0].run(); });
    await app.until((b) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length === 1);
    await saveFile();
    await app.page.reload();
    await ready();
    await app.until((b) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length === 1, null, 30000);

    const zip = app.page.waitForEvent("download", { timeout: 60000 });
    await app.page.evaluate(() => document.getElementById("export").click());
    const zipFile = `${tmpdir()}/smoke-vse.zip`;
    await (await zip).saveAs(zipFile);
    // Its scene runs in a window of its own: not the one still open while the ZIP is read.
    await app.bylonder((b) => { b.beforeImport = true; });
    await app.page.setInputFiles("#import-input", zipFile);
    await app.page.waitForFunction(() => { const b = document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder; return b?.editor && !b.beforeImport; }, null, { timeout: 120000 });
    await app.until((b) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length === 1, null, 30000);

    const blend = app.page.waitForEvent("download", { timeout: 60000 });
    await app.page.click("[data-place]");
    await app.page.getByRole("menuitem", { name: "Download .blend" }).click();
    const blendFile = `${tmpdir()}/smoke-vse.blend`;
    await (await blend).saveAs(blendFile);
    await openFromDisk(blendFile);
    await app.page.waitForTimeout(2000);
    await ready();
    await app.until((b) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length === 1, null, 30000);
    assert.equal(await strips(), 1);
  },

  // Help > Reset App deletes what the app keeps in this browser and restarts with one fresh project.
  async "Help > Reset App restarts clean"() {
    const projects = () => app.page.evaluate(() => document.getElementById("project").options.length);
    await app.page.evaluate(() => { localStorage.setItem("bylonder-reset-marker", "1"); localStorage.setItem("other-site", "1"); document.getElementById("new-project").click(); });
    await app.page.getByRole("button", { name: "OK" }).click();
    await app.page.waitForFunction(() => document.getElementById("project").options.length >= 2, null, { timeout: 60000 });
    await app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 120000 });
    // The menus come from the new project's scene window once it has loaded.
    const reset = app.page.getByRole("menuitem", { name: "Reset App..." });
    for (let i = 0; i < 30 && !(await reset.count()); i++) {
      await app.page.keyboard.press("Escape");
      await app.page.click('[data-blender="TOPBAR_MT_help"]');
      await app.page.waitForTimeout(1000);
    }
    await reset.click();
    const dialog = app.page.getByRole("dialog", { name: "Reset App" });
    await dialog.getByRole("checkbox").click();
    await dialog.getByRole("button", { name: "Reset App" }).click();
    await app.page.waitForFunction(() => !localStorage.getItem("bylonder-reset-marker") && localStorage.getItem("other-site") && document.getElementById("project")?.options.length === 1, null, { timeout: 120000 });
    await app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 120000 });
    assert.equal(await projects(), 1);
  },

  // The island makes its sound with Babylon's audio; a Scene Audio strip carries it into the sequencer's mix.
  "Add > Scene Audio puts the scene's sound in the edit": { open: { example: "Volcanic Island", node: "Island" }, async run() {
    const out = await app.bylonder(async (b) => {
      b.world.animation.time.configure({ frameEnd: 48 });
      b.world.animation.seek(1);
      const add = (await b.sequencer.menus()).Add.find((entry) => entry.label === "Scene Audio");
      await add.items()[0].run();
      const { items, tracks } = b.world.sequenceEditor.state.edit.timeline, strip = items.find((i) => i.scene);
      const compositor = await b.sequencer.openCompositor({ frameStart: 1, frameEnd: 48, width: 64, height: 36 });
      const { samples, sampleRate } = await compositor.audio();
      compositor.dispose();
      const rms = (c) => Math.sqrt(c.reduce((sum, v) => sum + v * v, 0) / c.length);
      return { strip: { type: strip.type, from: strip.from, durationInFrames: strip.durationInFrames, src: strip.src, channel: tracks.find((t) => t.id === strip.trackId).kind },
        seconds: samples[0].length / sampleRate, channels: samples.length, rms: rms(samples[0]) };
    });
    assert.deepEqual(out.strip, { type: "audio", from: 1, durationInFrames: 48, src: "", channel: "audio" });
    assert.equal(out.seconds, 2);
    assert.equal(out.channels, 2);
    assert.ok(out.rms > 0.01, `the scene's sound is in the mix (rms ${out.rms})`);
  } },

  // A strip whose media is gone from the library renders without it, named in the result, with no endless retries.
  "Sequencer media missing after a reload is reported, not waited for": { open: { persistent: true }, async run() {
    await addClipStrip();
    await reloadWithEdit();
    await app.bylonder(async () => { await (await navigator.storage.getDirectory()).removeEntry("clip.webm"); });
    const statuses = await renderStatuses("Render Animation");
    assert.match(statuses.at(-1), /^Finished 12 frames .*Strip "clip\.webm" has missing media/);
    // The media library logs the missing file as an error.
    app.errors.splice(0, app.errors.length, ...app.errors.filter((error) => !/clip\.webm|requested file or directory could not be found/.test(error)));
  } },
  // Edit > Preferences: Blender's Preferences editor in its window, its sections Blender's own, what Bylonder does not
  // honor greyed out (never hidden), Bylonder's own settings in their panel.
  async "Preferences show Blender's sections with greyed and live settings"() {
    const prefs = await openPreferences();
    await section(prefs, "Input");
    assert.ok(await setting(prefs, EMULATE_3_BUTTON).isEnabled(), "a live setting");
    assert.ok(await setting(prefs, EMULATE_NUMPAD).isEnabled());
    await section(prefs, "System");
    assert.ok(await prefs.locator("[data-blender=USERPREF_PT_bylonder]").count() || await prefs.getByText("Keep Scenes Loaded").count(), "Bylonder's panel");
    await section(prefs, "File Paths");
    const disabled = await prefs.locator("button:disabled, input:disabled, [aria-disabled=true]").count();
    assert.ok(disabled > 0, "greyed settings");
  },

  // Add-ons starts Python, lists the add-ons Blender ships, and Install from Disk installs one from the browser's file
  // dialog; enabled, its operator is in the 3D Viewport's Add menu.
  async "Add-ons: Install from Disk installs and enables an add-on"() {
    const prefs = await openPreferences();
    await section(prefs, "Add-ons");
    const region = prefs.locator(".bl-preferences-region");
    for (const name of ["Bylonder", "Pose Library", "Node Wrangler"]) await region.getByText(name).first().waitFor({ timeout: 180000 });
    await prefs.locator('[data-blender="USERPREF_MT_addons_settings"]').first().click();
    await app.frame().getByRole("menuitem", { name: "Install from Disk..." }).first().click();
    // The operator's options (Enable on Install) in the File Browser's sidebar, then the file From Disk.
    const enable = app.frame().locator('[data-blender="FILE_BROWSER"]').getByRole("checkbox", { name: "Enable on Install" });
    await enable.check();
    await app.until(() => document.querySelector('[data-blender="FILE_BROWSER"] input[aria-label="Enable on Install"]')?.checked);
    await fromDisk(fileURLToPath(new URL("../../examples/python/scatter_cubes.py", import.meta.url)));
    await region.getByText("Scatter Cubes").first().waitFor({ timeout: 30000 });
    await app.until((b) => b.modules.bpyRna.contextStruct().preferences.addons.get("scatter_cubes"), null, 30000);
    await prefs.getByRole("button", { name: "Close" }).click();
    await app.hover(0.5, 0.5);
    await app.page.keyboard.press("Shift+A");
    await app.frame().getByRole("menuitem", { name: "Scatter Cubes" }).first().waitFor();
    await app.page.keyboard.press("Escape");
  },

  // Laptops: the number row as the numpad, the left button with Alt as the middle one, two-finger trackpad scrolling.
  async "Emulate Numpad: 1, 3 and 7 on the number row view front, right and top"() {
    await setInput(EMULATE_NUMPAD);
    await app.click(0.3, 0.8);
    for (const [key, name] of [["Digit1", "Front"], ["Digit3", "Right"], ["Digit7", "Top"]]) {
      await app.page.keyboard.press(key);
      await app.until((b, n) => document.querySelector(".view-name").textContent.startsWith(n), name);
    }
  },

  async "Emulate 3 Button Mouse: Alt and left drag orbits"() {
    await setInput(EMULATE_3_BUTTON);
    const before = await cameraPosition();
    await app.hover(0.5, 0.5);
    await app.page.keyboard.down("Alt");
    await app.page.mouse.down();
    const [x, y] = await app.point(0.6, 0.55);
    await app.page.mouse.move(x, y, { steps: 6 });
    await app.page.mouse.up();
    await app.page.keyboard.up("Alt");
    assert.notDeepEqual(await cameraPosition(), before, "orbited");
    assert.equal(await app.bylonder((b) => b.editor.selection.size), 1, "the cube stays selected: no click");
  },

  async "a trackpad's two-finger drag orbits the view"() {
    const before = await cameraPosition();
    await app.hover(0.5, 0.5);
    for (let i = 0; i < 6; i++) await app.page.mouse.wheel(12, 7);
    await app.until((b, p) => b.views.input.editorCamera.position.x !== p[0], before);
  },

  // Closing an editor frees its area in Blender's window; the other areas keep theirs.
  async "Preferences opened and closed three times leave the app working"() {
    for (let i = 0; i < 3; i++) {
      const prefs = await openPreferences();
      await section(prefs, i % 2 ? "Keymap" : "Input");
      await prefs.getByRole("button", { name: "Close" }).click();
    }
    await app.click(0.9, 0.9);
    await expectStats(({ Objects }) => Objects[0] === 0);
    await app.click();
    await expectStats(({ Objects }) => Objects[0] === 1);
    await app.page.keyboard.press("Tab");
    await app.until((b) => b.world.editMode.active);
    await app.page.keyboard.press("Tab");
    await app.until((b) => !b.world.editMode.active);
  },

  async "a rebound key runs its operator, and the Preferences are kept over a reload"() {
    await setInput(EMULATE_NUMPAD);
    // Keymap: Object Mode's Delete on X rebound to Y in its key field.
    const prefs = await openPreferences();
    await section(prefs, "Keymap");
    const search = prefs.locator(".bl-preferences-region input").first();
    await search.fill("object.delete");
    await search.press("Enter");
    await prefs.locator('button[data-blender="type"]', { hasText: /^X$/ }).first().click();
    await app.page.keyboard.press("y");
    await prefs.locator('button[data-blender="type"]', { hasText: /^Y$/ }).first().waitFor();
    await prefs.getByRole("button", { name: "Save Preferences" }).click();
    await prefs.getByRole("button", { name: "Close" }).click();
    await app.click(0.3, 0.8);
    await app.page.keyboard.press("a");
    await app.page.keyboard.press("y");
    await app.frame().getByRole("menuitem", { name: "Delete" }).click();
    await expectStats(({ Objects }) => Objects[1] === 0);
    await app.page.reload();
    await app.page.waitForFunction(() => document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 180000 });
    assert.equal(await app.frame().evaluate(() => window.__bylonder.userdef.preferences().inputs.use_emulate_numpad), true, "kept over a reload");
  },

};

// A one-second clip with sound imported into the Sequencer's media library (the origin's private file system) and
// placed at frame 1.
async function addClipStrip() {
  const file = `${tmpdir()}/smoke-clip.webm`;
  execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=24:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libvpx", "-c:a", "libopus", "-shortest", file]);
  await app.bylonder(async (b, bytes) => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("clip.webm", { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array(bytes));
    await writable.close();
    const [media] = await b.sequencer.importMedia([handle]);
    await b.sequencer.addMediaStrip(media.id, { frame: 1 });
  }, [...readFileSync(file)]);
}

// Reloads the page once the edit is saved, waits until it has the same strips again and sets the output to frames
// 1 to 12 of WebM video with Opus sound.
async function reloadWithEdit() {
  const strips = await app.bylonder((b) => b.world.sequenceEditor.state.edit.timeline.items.length);
  await saveFile();
  await app.page.reload();
  await app.page.waitForFunction(() => !!document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 120000 });
  await app.until((b, n) => b.world.sequenceEditor.state?.edit?.timeline?.items?.length === n, strips, 30000);
  await app.bylonder((b) => {
    b.world.animation.time.configure({ frameStart: 1, frameEnd: 12 });
    b.world.animation.seek(1);
    Object.assign(b.mainScene.render.image_settings, { media_type: "VIDEO", file_format: "FFMPEG" });
    Object.assign(b.mainScene.render.ffmpeg, { format: "WEBM", codec: "WEBM", audio_codec: "OPUS" });
  });
}

// Runs a Render menu entry and returns the render window's statuses until it ends; fails if it takes over 2 minutes.
async function renderStatuses(entry) {
  const statuses = [], until = Date.now() + 120000;
  await menu("TOPBAR_MT_render", entry);
  while (!/^(Finished|Render failed|Render cancelled)/.test(statuses.at(-1))) {
    assert.ok(Date.now() < until, `${entry} never ended: ${statuses.join(" / ")}`);
    const status = await app.frame().evaluate((selector) => document.querySelector(selector).textContent, renderStatus);
    if (statuses.at(-1) !== status) statuses.push(status);
    await app.page.waitForTimeout(100);
  }
  return statuses;
}

// Edit Mode on the cube with everything selected, and a tool from the toolbar: one in a group from the flyout its
// button opens when held.
async function editMeshTool(tool, { group, label } = {}) {
  await app.click();
  await app.page.keyboard.press("Tab");
  await app.until((b) => b.world.editMode.active);
  await app.page.keyboard.press("a");
  if (!group) return app.locator(`[data-tool="${tool}"]`).click();
  await app.locator(`[data-tool="${group}"]`).hover();
  await app.page.mouse.down();
  const item = app.frame().getByText(label, { exact: true }).last();
  await item.waitFor();
  await app.page.mouse.up();
  await item.click();
  await app.until((b, name) => b.world.toolsystem.active("EDIT_MESH").idname === name, tool);
}

const openFromDisk = (path) => app.openFromDisk(path), openFile = (path) => app.openFile(path);

// A point of the scene in Blender's axes, in page coordinates of the 3D Viewport.
async function screenOf([bx, by, bz]) {
  const [fx, fy] = await app.bylonder((b, [x, y, z]) => {
    const view = b.views.input, { width, height } = view.canvas;
    const p = BABYLON.Vector3.Project(new BABYLON.Vector3(x, z, y), BABYLON.Matrix.Identity(), view.camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
    return [p.x / width, p.y / height];
  }, [bx, by, bz]);
  return app.point(fx, fy);
}

// Edit > Preferences, its window.
async function openPreferences() {
  await menu("TOPBAR_MT_edit", "Preferences...");
  const prefs = app.frame().locator("[data-blender=PREFERENCES_WINDOW]");
  await prefs.waitFor();
  return prefs;
}
async function section(prefs, name) {
  await prefs.locator("[data-blender=USERPREF_PT_navigation_bar]").getByText(name, { exact: true }).click();
}
// A setting's checkbox, by its RNA description (in its tooltip, after the name of one whose label is beside it).
const EMULATE_NUMPAD = "Main 1 to 0 keys act as the numpad ones", EMULATE_3_BUTTON = "Emulate Middle Mouse with Alt+Left Mouse";
const setting = (prefs, description) => prefs.locator(`label[title*="${description}"] input`);
// An Input preference turned on in the Preferences editor.
async function setInput(description) {
  const prefs = await openPreferences();
  await section(prefs, "Input");
  if (!(await setting(prefs, description).isChecked())) await prefs.locator(`label[title*="${description}"]`).click();
  await prefs.getByRole("button", { name: "Close" }).click();
}
const cameraPosition = () => app.bylonder((b) => b.views.input.editorCamera.position.asArray());

async function typeInto(selector, value) {
  await app.locator(selector).first().click();
  await app.page.keyboard.press("Control+A");
  await app.page.keyboard.type(value);
  await app.page.keyboard.press("Enter");
}

async function rightClick(x, y) {
  await app.page.mouse.move(x, y);
  await app.page.mouse.click(x, y, { button: "right" });
}

async function center(locator) {
  const box = await locator.boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
}

// File > Save, as the top bar's dot does it, until this save is done (a file already saved shows saved before it).
async function saveFile() {
  const before = await app.page.locator("[data-save-state]").getAttribute("data-saved-at");
  await app.page.click("[data-save-state]");
  await app.page.waitForFunction((before) => {
    const dot = document.querySelector("[data-save-state]");
    return dot.dataset.saveState === "saved" && dot.dataset.savedAt !== before;
  }, before, { timeout: 30000 });
}

// Blender's File Browser over the project's place (windowmanager/wm-place.js): files from disk brought in with From
// Disk, which runs the operator with them.
async function fromDisk(paths) {
  const chooser = app.page.waitForEvent("filechooser");
  await app.frame().locator("[data-from-disk]").click();
  await (await chooser).setFiles(paths);
}

async function menu(id, item) {
  await app.page.click(`[data-blender="${id}"]`);
  await app.page.getByRole("menuitem", { name: item }).click();
}

// Waits until the views have stayed idle for `ms`: under load a view can go idle for a frame and wake again (a shader
// compiled late), which a frame count started then would see.
async function quiet(ms = 1000, timeout = 30000) {
  await app.bylonder((b) => { b.quietSince = 0; });
  await app.until((b, ms) => {
    if (!b.views.idle) return (b.quietSince = 0);
    b.quietSince ||= performance.now();
    return performance.now() - b.quietSince >= ms;
  }, ms, timeout);
}

async function expectStats(test, timeout = 10000) {
  const until = Date.now() + timeout;
  let stats;
  while (Date.now() < until) {
    stats = await app.stats();
    if (test(stats)) return stats;
    await app.page.waitForTimeout(100);
  }
  assert.fail(`status bar never matched ${test}: ${JSON.stringify(stats)}`);
}

// A check's pending wait (a file chooser, a download) that rejects after the check failed is that check's failure, not
// the run's: it is logged and the next check runs.
process.on("unhandledRejection", (error) => console.log(`late rejection: ${error?.message?.split("\n")[0]}`));
const filter = process.argv[2];
// A check that hangs (a wait that never settles) fails after this long instead of holding the whole run.
const CHECK_TIMEOUT = 300000;
const timeout = (ms, what) => new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} took over ${ms / 1000} s`)), ms).unref());
// SHARD=i/n runs every n-th check from the i-th (scripts/gates.mjs runs shards in parallel).
const [shard, shards] = (process.env.SHARD ?? "0/1").split("/").map(Number);
// SMOKE_CHECKS: the names of the checks to run, one a line (scripts/gates.mjs).
const only = process.env.SMOKE_CHECKS && new Set(process.env.SMOKE_CHECKS.split("\n"));
const server = await startServer();
const browser = await chromium.launch();
let failed = 0;
try {
  for (const [name, check] of Object.entries(checks).filter(([name]) => !only || only.has(name)).filter((_, i) => i % shards === shard)) {
    if (filter && !name.includes(filter)) continue;
    const started = Date.now();
    try {
      await Promise.race([timeout(CHECK_TIMEOUT, "the check"), (async () => {
        app = await openApp(browser, server.url, check.open);
        await (check.run ?? check)();
      })()]);
      assert.deepEqual(app.errors, [], "page errors");
      console.log(`ok    ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      failed++;
      // In test-results/, which CI keeps for a failed run.
      mkdirSync("test-results", { recursive: true });
      const shot = join("test-results", `e2e-${name.replace(/\W+/g, "-")}.png`);
      await app?.page.screenshot({ path: shot }).catch(() => {});
      console.log(`FAIL  ${name}\n${error.stack}\nScreenshot: ${shot}`);
    } finally {
      await Promise.race([app?.close(), timeout(30000, "closing the app")]).catch((error) => console.log(error.message));
      app = null;
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.exitCode = failed ? 1 : 0;
