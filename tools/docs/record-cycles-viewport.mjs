// Records docs/features/cycles.md's viewport media on the Window Light example: with the render engine set to Cycles, the
// 3D Viewport's Rendered shading (render/cycles-view.js) refining as Cycles samples, on the CPU, whose picture is the
// GPU's too.
// usage: node tools/docs/record-cycles-viewport.mjs
import { record } from "./record.mjs";

const CONTEXT = '[data-blender="RENDER_PT_context"]', VIEWPORT = '[data-section="viewport"]', SAMPLES = 64;

await record("cycles", { example: "rendering", node: "Carafe" }, async (r) => {
  const { app } = r;
  await r.tab("Render");
  await app.locator(CONTEXT).getByText("EEVEE", { exact: true }).first().click();
  await r.pause(600);
  await app.frame().getByText("Cycles", { exact: true }).last().click();
  // Cycles is fetched and started (render/cycles.js), and its panels show.
  await app.locator('[data-blender="CYCLES_RENDER_PT_sampling"]').first().waitFor({ state: "attached", timeout: 120000 });
  await app.hover();
  await app.page.keyboard.press("Numpad0");
  await app.bylonder((b) => { b.views.input.state.overlays = false; });
  await r.gif("viewport", VIEWPORT, async () => {
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await r.pause(8000);
  });
  await app.frame().waitForFunction((samples) => [...document.querySelectorAll(".view-info")].some(({ textContent }) => /Done/.test(textContent) || Number(/^Sample (\d+)/.exec(textContent)?.[1]) >= samples), SAMPLES, { timeout: 600000 });
  await r.shot("viewport", VIEWPORT);
});
