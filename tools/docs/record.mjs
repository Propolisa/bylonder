// Records a feature page's media from the app (CLAUDE.md, Feature docs): PNG steps and GIFs into
// docs/media/features/<feature>/, from a dev server on port 5205 (DOCS_PORT) (started here when none runs) driven by Playwright's
// Chromium. A GIF is a CDP screencast of the page while the step runs, cropped to the step's region and encoded by
// ffmpeg (palettegen and paletteuse, 12 fps, 640 wide), smaller until it is under 1 MB. Frames are scaled to the page's
// device pixels first: a screencast under load can send smaller ones.
import { ffmpeg } from "../media.mjs";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromium, openApp } from "../../tests/e2e/app.mjs";
import { fingers } from "../../tests/e2e/touch.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const PORT = process.env.DOCS_PORT ?? "5205", URL_ = `http://localhost:${PORT}/`;
const SIZE = { width: 1280, height: 800 };
const MAX_GIF = 1_000_000;

const reachable = () => fetch(URL_).then((r) => r.ok, () => false);
async function devServer() {
  if (await reachable()) return () => {};
  const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--port", PORT, "--strictPort"], { cwd: root, stdio: "ignore" });
  while (!(await reachable())) await new Promise((done) => setTimeout(done, 300));
  return () => server.kill();
}

// A pointer and the last key pressed, drawn into every frame of the page, since a screencast shows neither.
const overlay = () => {
  if (window.__showKey) return;
  const style = "position:fixed;z-index:2147483647;pointer-events:none;";
  const install = () => {
    const pointer = Object.assign(document.createElement("div"), { style: style + "width:14px;height:14px;margin:-7px;border-radius:50%;background:#fffc;box-shadow:0 0 0 2px #000a;display:none" });
    pointer.dataset.pointer = "";
    document.body.append(pointer);
    addEventListener("mousemove", (e) => Object.assign(pointer.style, { display: "block", left: e.clientX + "px", top: e.clientY + "px" }), true);
    addEventListener("mouseleave", () => { pointer.style.display = "none"; });
    addEventListener("mousedown", () => { pointer.style.background = "#ffbe33"; }, true);
    addEventListener("mouseup", () => { pointer.style.background = "#fffc"; }, true);
  };
  // Fingers down, a dot each (none: all lifted).
  window.__showFingers = (points) => {
    document.querySelectorAll("[data-finger]").forEach((dot) => dot.remove());
    for (const [x, y] of points) {
      const dot = Object.assign(document.createElement("div"), { style: style + `left:${x}px;top:${y}px;width:30px;height:30px;margin:-15px;border-radius:50%;background:#ffbe3399;box-shadow:0 0 0 2px #000a` });
      dot.dataset.finger = "";
      document.body.append(dot);
    }
  };
  if (document.body) install();
  else addEventListener("DOMContentLoaded", install);
  window.__showKey = (text, [x, y]) => {
    const key = Object.assign(document.createElement("div"), { textContent: text, style: style + `left:${x}px;top:${y}px;transform:translate(-50%,-100%);padding:6px 14px;border-radius:6px;background:#181818e6;color:#fff;font:600 20px system-ui;box-shadow:0 0 0 1px #fff3` });
    document.querySelectorAll("[data-key-overlay]").forEach((old) => old.remove());
    key.dataset.keyOverlay = "";
    document.body.append(key);
    setTimeout(() => key.remove(), 1200);
  };
};

// 3x3 matrices as arrays of columns, and 4x4 transforms as { rot, pos }.
const mul3 = (a, v) => [0, 1, 2].map((i) => a[0][i] * v[0] + a[1][i] * v[1] + a[2][i] * v[2]);
const matmul3 = (a, b) => b.map((column) => mul3(a, column));
const transposed = (a) => [0, 1, 2].map((i) => a.map((column) => column[i]));
const compose = (a, b) => ({ rot: matmul3(a.rot, b.rot), pos: mul3(a.rot, b.pos).map((v, i) => v + a.pos[i]) });
const inverse = ({ rot, pos }) => { const t = transposed(rot); return { rot: t, pos: mul3(t, pos).map((v) => -v) }; };
const axisAngle = ([x, y, z], a) => {
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  return [[t * x * x + c, t * x * y + s * z, t * x * z - s * y], [t * x * y - s * z, t * y * y + c, t * y * z + s * x], [t * x * z + s * y, t * y * z - s * x, t * z * z + c]];
};
// blender-port: armature.cc vec_roll_to_mat3_normalized, then the roll about the bone.
function boneRest({ head, tail, roll = 0 }) {
  const d = tail.map((t, i) => t - head[i]), length = Math.hypot(...d), [x, y, z] = d.map((v) => v / length);
  const theta = 1 + y;
  const rot = theta > 1e-5 ? [[1 - (x * x) / theta, -x, (-x * z) / theta], [x, y, z], [(-x * z) / theta, -z, 1 - (z * z) / theta]] : [[-1, 0, 0], [0, -1, 0], [0, 0, 1]];
  return { rot: matmul3(axisAngle([x, y, z], roll), rot), pos: head, length };
}
const eulerXYZ = ([x, y, z]) => matmul3(axisAngle([0, 0, 1], z), matmul3(axisAngle([0, 1, 0], y), axisAngle([1, 0, 0], x)));
const quaternion = ([w, x, y, z]) => [[1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)], [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)], [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)]];
// A bone's posed head and tail in armature space: its parent's pose, the rest offset from it, then its own location and
// rotation (rotation inherited, no scale).
function posedBone(bones, name) {
  const pose = (bone) => {
    const rest = boneRest(bone), p = bone.pose ?? {};
    const local = { rot: p.rotation_mode === "QUATERNION" ? quaternion(p.rotation_quaternion) : eulerXYZ(p.rotation_euler ?? [0, 0, 0]), pos: p.location ?? [0, 0, 0] };
    const parent = bones.find((b) => b.name === bone.parent);
    const base = parent ? compose(pose(parent), compose(inverse(boneRest(parent)), rest)) : rest;
    return { ...compose(base, local), length: rest.length };
  };
  const m = pose(bones.find((b) => b.name === name));
  return { head: m.pos, tail: mul3(m.rot, [0, m.length, 0]).map((v, i) => v + m.pos[i]) };
}

const encode = (...args) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", ...args]);

// A GIF of a page while `steps()` runs, then `hold` ms more: a CDP screencast cropped to `crop` (page pixels of a
// `size` viewport at `scale`), smaller until it is under 1 MB.
export async function screencastGif(page, file, steps, { crop, size, scale = 1, hold = 1200 }) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    frames.push({ data, time: metadata.timestamp });
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 });
  await page.waitForTimeout(300);
  await steps();
  await page.waitForTimeout(hold);
  await cdp.send("Page.stopScreencast");
  await cdp.detach();
  const end = frames.at(-1).time + 0.1;
  const dir = mkdtempSync(`${tmpdir()}/bylonder-gif-`);
  const list = frames.map((f, i) => {
    writeFileSync(`${dir}/${i}.jpg`, Buffer.from(f.data, "base64"));
    return `file '${dir}/${i}.jpg'\nduration ${((frames[i + 1]?.time ?? end) - f.time).toFixed(3)}`;
  });
  writeFileSync(`${dir}/list.txt`, list.join("\n") + `\nfile '${dir}/${frames.length - 1}.jpg'\n`);
  for (const [width, colors, fps] of [[640, 128, 12], [560, 96, 10], [480, 64, 10], [400, 48, 8], [320, 32, 6]]) {
    encode("-f", "concat", "-safe", "0", "-i", `${dir}/list.txt`, "-vf",
      `scale=${size.width * scale}:${size.height * scale},crop=${crop.width * scale}:${crop.height * scale}:${crop.x * scale}:${crop.y * scale},fps=${fps},scale='min(${width},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
      "-loop", "0", file);
    if (statSync(file).size < MAX_GIF) break;
  }
  rmSync(dir, { recursive: true });
  console.log(`${file.split("/").at(-1)} ${(statSync(file).size / 1024).toFixed(0)} KB, ${frames.length} frames`);
  return file;
}

// Opens the app on `example` (its #example= link; none: the Default Cube from the splash) and returns the recorder.
// `media` is the folder under docs/media/ the files go to (default: the feature's); `touch`, a touch device, driven by
// `r.fingers` (tests/e2e/touch.mjs); `fullResolution` false draws the 3D Views at a quarter, for media that shows none.
export async function recorder(feature, { example, node, size = SIZE, scale = 1, media: folder = `features/${feature}`, touch, fullResolution = true } = {}) {
  // Media are written to a temporary folder and moved in at the end: the dev server reloads the app on a change in docs/.
  const media = `${root}docs/media/${folder}/`, out = mkdtempSync(`${tmpdir()}/bylonder-${feature}-`) + "/";
  const stopServer = await devServer();
  const browser = await chromium.launch();
  const app = await openApp(browser, URL_, { ...(example ? { link: example } : {}), node, size, scale, touch, fullResolution });
  await app.context.addInitScript(overlay);
  for (const frame of app.page.frames()) await frame.evaluate(overlay).catch(() => {});
  // A scene that names files the project finds runs once more: the frame waited for goes, and another starts.
  for (let tries = 30; ; tries--) {
    try {
      await app.settled();
      break;
    } catch (error) {
      if (!tries) throw error;
      await app.page.waitForTimeout(1000);
    }
  }

  // A region: a page rectangle, a locator, or a selector in the 3D Viewport frame; none is the window. `part` is the
  // fractions [left, top, right, bottom] of it to keep.
  const box = async (region, [l, t, rt, bt] = [0, 0, 1, 1]) => {
    const b = !region ? { x: 0, y: 0, ...size } : region.width ? region : await (typeof region === "string" ? app.locator(region) : region).first().boundingBox();
    const even = (v) => Math.round(v) & ~1;
    return { x: even(b.x + b.width * l), y: even(b.y + b.height * t), width: even(b.width * (rt - l)), height: even(b.height * (bt - t)) };
  };
  let keyAt = [size.width / 2, size.height - 40];

  const r = {
    app, page: app.page, out, fingers: fingers(app.page, (points) => app.page.evaluate((points) => window.__showFingers(points), points)),
    // Shows `label` (or the key) as a key cap, then presses each key.
    async keys(label, ...keys) {
      await app.page.evaluate(([text, at]) => window.__showKey(text, at), [label, keyAt]);
      for (const key of keys.length ? keys : [label]) {
        await app.page.keyboard.press(key);
        await app.settled();
      }
    },
    // A smooth drag in page coordinates.
    async drag([x0, y0], [x1, y1], { steps = 20, button = "left" } = {}) {
      await app.page.mouse.move(x0, y0, { steps: 5 });
      await app.page.mouse.down({ button });
      await app.page.mouse.move(x1, y1, { steps });
      await app.page.mouse.up({ button });
      await app.settled();
    },
    pause: (ms = 600) => app.page.waitForTimeout(ms),
    // A number field set by clicking it and typing, within `scope` (a locator): a node's named by its label, or a
    // property row's field after its `nth` label of that text.
    async field(scope, label, value, nth = 0) {
      const named = { name: new RegExp(`^${label}`) }, button = scope.getByRole("button", named).or(scope.getByRole("spinbutton", named)).first();
      if (await button.count()) {
        await button.click();
        await scope.locator("input:not([type])").first().fill(String(value));
      } else {
        await scope.locator(`xpath=.//*[normalize-space(text())="${label}"]/following::*[@role="spinbutton"][1]`).nth(nth).click();
        // Keys before the text field has focus reach the panel: Ctrl A over a modifier applies it.
        await app.frame().locator("input:focus").waitFor();
        await app.page.keyboard.press("Control+A");
        await app.page.keyboard.type(String(value));
      }
      await app.page.keyboard.press("Enter");
      await app.settled();
    },
    // The current frame, typed into the Timeline's field.
    async frame(value) {
      await app.locator('[role="spinbutton"][aria-label="Current Frame"]').first().click();
      await app.page.keyboard.press("Control+A");
      await app.page.keyboard.type(String(value));
      await app.page.keyboard.press("Enter");
      await app.settled();
    },
    // Opens a menu by its Blender id or a button's name, then picks the menu path.
    async menu(opener, ...path) {
      await (typeof opener === "string" ? app.locator(`[data-blender="${opener}"]`) : opener).first().click();
      for (const [i, label] of path.entries()) {
        const item = app.frame().getByRole("menuitem", { name: label, exact: true }).last();
        await (i < path.length - 1 ? item.hover() : item.click());
      }
      await app.settled();
    },
    // A click on an Outliner row's name, with `modifiers` held (Control extends the selection). The row's text takes no
    // pointer events: the click goes to the region under it, as a user's does.
    async outliner(name, modifiers = []) {
      const row = await app.frame().locator("svg.bl-outliner-region text", { hasText: new RegExp(`^${name}$`) }).first().boundingBox();
      await app.page.mouse.move(row.x + row.width / 2, row.y + row.height / 2, { steps: 5 });
      for (const key of modifiers) await app.page.keyboard.down(key);
      await app.page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
      for (const key of modifiers) await app.page.keyboard.up(key);
      await app.settled();
    },
    // The Timeline turned into another editor (its header's editor type menu), dragged taller.
    async timelineAs(editor) {
      const timeline = await app.locator("#timeline-section").boundingBox();
      await app.page.mouse.click(timeline.x + 25, timeline.y - 13);
      await r.pause(400);
      await app.frame().getByRole("menuitem", { name: editor, exact: true }).last().click();
      await app.settled();
      await r.drag([timeline.x + 500, timeline.y - 26], [timeline.x + 500, 430]);
    },
    // File > Export > JavaScript's dialog, a row of its tree by name, and a row's setting chosen from its menu.
    async exportDialog() {
      await app.page.click('[data-blender="TOPBAR_MT_file"]');
      await app.page.getByRole("menuitem", { name: /^Export/ }).first().hover();
      await app.page.getByRole("menuitem", { name: "JavaScript (.zip)" }).click();
      const dialog = app.frame().locator('[role="dialog"][aria-label="Export JavaScript"]');
      await dialog.waitFor();
      const row = (name) => dialog.locator(`[role="treeitem"][aria-label="${name}"]`).first();
      const choose = async (name, value) => {
        await row(name).getByRole("button", { name: new RegExp(`^${name}:`) }).click();
        await app.frame().getByRole("menuitem", { name: value }).click();
      };
      return { dialog, row, choose };
    },
    tab: async (name) => { await app.locator(`[role="tab"][aria-label="${name}"]`).click(); await app.settled(); },
    // A point of the scene in Blender's axes (Z up), in page coordinates of the 3D Viewport.
    async screenOf([x, y, z]) {
      const [fx, fy] = await app.bylonder((b, point) => {
        const view = b.views.input, { width, height } = view.canvas;
        const p = BABYLON.Vector3.Project(BABYLON.Vector3.FromArray(point), BABYLON.Matrix.Identity(), view.camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
        return [p.x / width, p.y / height];
      }, [x, z, y]);
      return app.point(fx, fy);
    },
    // The middle of an armature's bone, in page coordinates.
    async boneAt(armature, bone, along = 0.5) {
      const bones = await app.bylonder((b, armature) => b.world.objects.find((n) => n.name === armature).metadata.wbCreation.armature.bones, armature);
      const { head, tail } = posedBone(bones, bone);
      return r.screenOf(head.map((h, i) => h + (tail[i] - h) * along));
    },
    box,
    // A PNG of Render Image's result (Render > Render Image, what F12 gives a user at the scene's output size), `part` of
    // it as fractions [left, top, right, bottom] and `width` pixels wide at most. The Render Result window is closed again
    // and the 3D Viewport left in camera view, where the steps after it start.
    async render(name, { part = [0, 0, 1, 1], width } = {}) {
      const file = `${out}${name}.png`, result = app.frame().locator(".render-result");
      await app.bylonder((b) => b.views.input.enterCameraView());
      await app.page.click('[data-blender="TOPBAR_MT_render"]');
      await app.page.getByRole("menuitem", { name: "Render Image" }).click();
      await result.locator("[data-status]").filter({ hasText: /^(Finished|Render failed)/ }).waitFor({ timeout: 300000 });
      const status = await result.locator("[data-status]").textContent();
      if (!status.startsWith("Finished")) throw Error(status);
      const png = await result.locator("canvas").evaluate((canvas) => canvas.toDataURL("image/png"));
      writeFileSync(file, Buffer.from(png.split(",")[1], "base64"));
      await result.locator("[data-close]").click();
      const [l, t, rt, bt] = part, crop = `crop=iw*${rt - l}:ih*${bt - t}:iw*${l}:ih*${t}`;
      encode("-i", file, "-vf", `${crop},scale='min(${width ?? 100000},iw)':-2:flags=lanczos`, `${file}.tmp.png`);
      renameSync(`${file}.tmp.png`, file);
      return file;
    },
    // A PNG of `region` (see box), `width` pixels wide at most.
    async shot(name, region, { part, width } = {}) {
      const file = `${out}${name}.png`;
      await app.settled();
      await app.page.evaluate(() => document.querySelectorAll("[data-key-overlay]").forEach((key) => key.remove()));
      for (const frame of app.page.frames()) await frame.evaluate(() => document.querySelectorAll("[data-pointer]").forEach((p) => { p.style.display = "none"; })).catch(() => {});
      await app.page.screenshot({ path: file, clip: await box(region, part) });
      if (width) {
        encode("-i", file, "-vf", `scale='min(${width},iw)':-2:flags=lanczos`, `${file}.tmp.png`);
        renameSync(`${file}.tmp.png`, file);
      }
      return file;
    },
    // A GIF of `region` while `steps()` runs, then `hold` ms of the result.
    // Shows one of the dock's areas (an editor type's id) at `share` of the window's height under the 3D View, dragging
    // the edge between them.
    async area(id, share = 0.48) {
      await app.bylonder((b, id) => b.dock.show(id), id);
      await app.settled();
      const shown = await app.locator(`#${id}-section`).boundingBox();
      const x = shown.x + shown.width / 2, to = size.height * (1 - share);
      await this.drag([x, shown.y - 3], [x, to]);
      await app.settled();
    },
    async gif(name, region, steps, { part, hold = 1200 } = {}) {
      const crop = await box(region, part);
      keyAt = [crop.x + crop.width / 2, crop.y + crop.height - 24];
      return screencastGif(app.page, `${out}${name}.gif`, async () => { await steps(); await app.settled(); }, { crop, size, scale, hold });
    },
    async close() {
      if (app.errors.length) console.log("Page errors:\n" + app.errors.join("\n"));
      await app.close();
      await browser.close();
      stopServer();
      mkdirSync(media, { recursive: true });
      for (const file of readdirSync(out)) cpSync(out + file, media + file);
      rmSync(out, { recursive: true });
    },
  };
  return r;
}

// Runs `record(r)` with a recorder, closing it whatever happens; a failure leaves a screenshot in the temp folder.
export async function record(feature, options, steps) {
  const r = await recorder(feature, options);
  try {
    await steps(r);
  } catch (error) {
    const shot = `${tmpdir()}/record-${feature}.png`;
    await r.page.screenshot({ path: shot }).catch(() => {});
    console.log(`Failed; screenshot: ${shot}`);
    throw error;
  } finally {
    await r.close();
  }
}
