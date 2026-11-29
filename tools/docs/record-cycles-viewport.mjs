// Records docs/features/cycles.md's viewport media on the Window Light example: the render engine set to Cycles, then
// the 3D Viewport's Rendered shading path-traced on the GPU (render/cycles-gpu-view.js), refining as it samples.
// usage: node tools/docs/record-cycles-viewport.mjs
import { record } from "./record.mjs";

const CONTEXT = '[data-blender="RENDER_PT_context"]', VIEWPORT = '[data-section="viewport"]';

await record("cycles", { example: "rendering", node: "Carafe" }, async (r) => {
  const { app } = r;
  await r.tab("Render");
  await app.locator(CONTEXT).getByText("EEVEE", { exact: true }).first().click();
  await r.pause(600);
  await app.frame().getByText("Cycles", { exact: true }).last().click();
  // Cycles is fetched and started (render/cycles.js).
  await r.pause(20000);
  await app.hover();
  await app.page.keyboard.press("Numpad0");
  await app.bylonder((b) => { b.views.input.state.overlays = false; });
  // Sampling > Viewport > GPU on: off by default while in progress.
  await app.frame().evaluate(async () => {
    const { files } = await import("/src/port/wasm.js");
    files.set("/gpu-viewport.py", new TextEncoder().encode(["import bpy", "bpy.context.scene.bylonder.cycles_gpu_viewport = True", ""].join(String.fromCharCode(10))));
    window.__bylonder.world.mainSync.blender.run("script.python_file_run", { filepath: "/gpu-viewport.py" });
  });
  // The page's frames while the view turns to Rendered: the first read of the scene must not hold the page.
  await app.page.evaluate(() => {
    window.__frames = [];
    const tick = (t) => { window.__frames.push(t); if (window.__frames.length < 2000) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await r.gif("viewport-gpu", VIEWPORT, async () => {
    await app.bylonder((b) => b.views.input.setShading("rendered"));
    await r.pause(8000);
  });
  const gaps = await app.page.evaluate(() => window.__frames.slice(1).map((t, i) => t - window.__frames[i]));
  console.log(`frames while turning to Rendered: ${gaps.length}, longest ${Math.max(...gaps).toFixed(0)} ms, over 100 ms: ${gaps.filter((g) => g > 100).map((g) => g.toFixed(0)).join(", ") || "none"}`);
  await r.shot("viewport-gpu", VIEWPORT);
});
