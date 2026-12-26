// Records docs/features/cycles.md's Render Animation picture on the Window Light example: the sun turning over a second,
// rendered by Cycles, the Render Result window at a frame on its way.
// usage: node tools/docs/record-cycles-animation.mjs
import { record } from "./record.mjs";

const CONTEXT = '[data-blender="RENDER_PT_context"]';

await record("cycles", { example: "rendering", node: "Carafe" }, async (r) => {
  const { app, page } = r;
  await r.tab("Render");
  await app.locator(CONTEXT).getByText("EEVEE", { exact: true }).first().click();
  await r.pause(600);
  await app.frame().getByText("Cycles", { exact: true }).last().click();
  await app.locator('[data-blender="CYCLES_RENDER_PT_sampling"]').first().waitFor({ state: "attached", timeout: 120000 });
  await app.bylonder((b) => {
    b.world.renderSettings.set("render.resolutionPercentage", 25);
    b.world.animation.time.configure({ frameStart: 1, frameEnd: 24, fps: 24 });
    const { objects, cycles } = b.mainScene, sun = objects.get("Sun");
    cycles.samples = 16;
    for (const [frame, turn] of [[1, 0], [24, 0.6]]) {
      sun.rotation_euler = [sun.rotation_euler[0], sun.rotation_euler[1], sun.rotation_euler[2] + turn];
      sun.keyframe_insert("rotation_euler", -1, frame);
    }
  });
  await app.settled();
  await page.click('[data-blender="TOPBAR_MT_render"]');
  await page.getByRole("menuitem", { name: "Render Animation" }).click();
  await app.until(() => / 3 \/ 24 \| Rendering [4-8]\d%/.test(document.querySelector(".render-result [data-status]")?.textContent), null, 1200000);
  await r.shot("render-animation", undefined);
  await page.keyboard.press("Escape");
});
