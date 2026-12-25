// Records docs/features/motion-tracking.md's media: the example's tracks and solved shot in the Movie Clip Editor, then
// on the Default Cube the footage opened, its features detected and tracked, and the example's monkey through the solved
// camera.
//   usage: node tools/docs/record-motion-tracking.mjs
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";
import { record } from "./record.mjs";

const FOOTAGE = fileURLToPath(new URL("../../examples/motion-tracking/footage/", import.meta.url));
const AREA = '[data-blender="CLIP_EDITOR"]';

// The area's leaf of the dock: its header and itself.
const leafOf = async (app, area) => app.locator(`.dock-leaf[data-section="${await area.evaluate((element) => element.closest("[data-section]").dataset.section)}"]`);

// The 3D Viewport turned into the Movie Clip Editor by its header's editor type menu, with what the steps press.
async function clipEditor(r) {
  const { app } = r;
  await app.locator('.dock-leaf[data-section="viewport"] .dock-heading button').first().click();
  await app.locator(".bl-menu").getByText("Movie Clip Editor", { exact: true }).click();
  const area = app.locator(AREA).first();
  await area.waitFor();
  const pane = await leafOf(app, area);
  const press = async (label, nth = 0) => { await area.getByText(label, { exact: true }).nth(nth).click(); await app.settled(); };
  // The pointer over the footage, whose keys are then the editor's.
  const over = async () => { const b = await area.boundingBox(); await app.page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.9, { steps: 4 }); };
  const jobs = async () => {
    const running = () => app.frame().evaluate(async () => {
      const { blenderMain, blenderModule } = await import("/src/bmesh/bmesh-wasm.js");
      return blenderModule.exports.wm_jobs_running(blenderMain().C);
    });
    while (await running()) await r.pause(200);
    await over();
    await r.pause(500);
  };
  return { area, pane, press, over, jobs };
}

await record("motion-tracking", { example: "motion-tracking", node: null, fullResolution: false }, async (r) => {
  await r.pause(3000);
  // The largest Movie Clip Editor of the file's Motion Tracking workspace, maximized (Ctrl Space).
  const heights = await r.app.locator(AREA).evaluateAll((areas) => areas.map((area) => area.getBoundingClientRect().height));
  const area = r.app.locator(AREA).nth(heights.indexOf(Math.max(...heights)));
  const over = async () => { const b = await area.boundingBox(); await r.app.page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.9); };
  await over();
  await r.app.page.keyboard.press("Control+Space");
  await r.pause(1000);
  await area.getByText("Solve", { exact: true }).first().click();
  await over();
  await r.keys("Home");
  await r.pause(2000);
  await r.shot("solved", await leafOf(r.app, area));
  await r.shot("thumbnail", area, { part: [0.25, 0.1, 0.75, 0.95] });
});

await record("motion-tracking", { node: "Cube", fullResolution: false }, async (r) => {
  const { app } = r, { area, pane, press, over, jobs } = await clipEditor(r);
  await pane.locator('[data-blender="CLIP_MT_clip"]').first().click();
  await app.locator(".bl-menu").getByText("Open...").first().click();
  await app.locator("[data-from-disk]").waitFor();
  const chooser = app.page.waitForEvent("filechooser");
  await app.locator("[data-from-disk]").click();
  await (await chooser).setFiles(readdirSync(FOOTAGE).sort().map((name) => FOOTAGE + name));
  await r.pause(1500);
  await press("Track");
  await press("Set Scene Frames");
  await over();
  await r.keys("Home");
  await r.shot("opened", pane);
  await press("Detect Features");
  await over();
  await r.shot("detected", pane);
  await r.gif("tracked", area, async () => { await over(); await r.keys("Ctrl T", "Control+t"); await jobs(); });
});

await record("motion-tracking", { example: "motion-tracking", node: null }, async (r) => {
  await r.pause(3000);
  await r.render("scene");
});
