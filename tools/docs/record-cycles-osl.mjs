// Records docs/features/cycles.md's Script node: Blender's Lyapunov template from the Text Editor's Templates in a Script
// node on the Default Cube, which Cycles shades with Open Shading Language in the 3D View.
// usage: node tools/docs/record-cycles-osl.mjs
import { record } from "./record.mjs";

const EDITOR = ".bl-node-editor:visible", NODE = '[data-node="ShaderNodeScript"]';

await record("cycles", { size: { width: 1600, height: 950 } }, async (r) => {
  const { app, page } = r;
  const workspace = async (name) => {
    await page.locator(`[data-workspace="${name}"]`).click();
    await app.settled();
    await r.pause(1500);
  };
  const socket = async (node, id) => {
    const box = await app.locator(`[data-node="${node}"] [data-socket="${id}"]`).first().boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  await r.tab("Render");
  await app.locator('[data-blender="RENDER_PT_context"]').getByText("EEVEE", { exact: true }).first().click();
  await r.pause(600);
  await app.frame().getByText("Cycles", { exact: true }).last().click();
  // Cycles is fetched and started (render/cycles.js), and its panels show.
  await app.locator('[data-blender="CYCLES_RENDER_PT_sampling"]').first().waitFor({ state: "attached", timeout: 120000 });
  await app.bylonder((b) => Object.assign(b.mainScene.cycles, { device: "CPU", shading_system: true, preview_samples: 64 }));
  await workspace("scripting");
  await app.locator('[data-blender="TEXT_MT_templates"]').first().click();
  await app.frame().getByRole("menuitem", { name: "Open Shading Language" }).last().hover();
  await app.frame().getByRole("menuitem", { name: /lyapunov/ }).last().click();
  await app.settled();
  await workspace("shading");
  await app.hover();
  await page.keyboard.press("NumpadDecimal");
  const editor = await r.box(EDITOR), at = [editor.x + editor.width * 0.12, editor.y + editor.height * 0.12];
  await page.mouse.move(...at, { steps: 6 });
  await page.keyboard.press("Shift+A");
  await app.locator(".bl-menu").first().waitFor();
  await page.keyboard.type("Script", { delay: 40 });
  await app.locator(".bl-menu.searching").getByRole("menuitem", { name: "Script" }).first().waitFor();
  await page.keyboard.press("Enter");
  await app.locator(NODE).waitFor();
  await page.mouse.click(...at);
  await app.settled();
  await app.locator(NODE).getByText("Text", { exact: true }).first().click();
  await app.frame().getByText("lyapunov_texture.osl", { exact: true }).last().click();
  // Open Shading Language is fetched (render/osl.js), and the node gets its sockets.
  await app.locator(`${NODE} [data-socket="out:Color"]`).waitFor({ state: "attached", timeout: 60000 });
  await r.drag(await socket("ShaderNodeScript", "out:Color"), await socket("ShaderNodeBsdfPrincipled", "in:Base Color"), { steps: 12 });
  await app.bylonder((b) => {
    b.views.input.state.overlays = false;
    b.views.input.setShading("rendered");
  });
  await app.frame().waitForFunction(() => [...document.querySelectorAll(".view-info")].some(({ textContent }) => /Done/.test(textContent)), null, { timeout: 120000 });
  await r.shot("script-node", undefined, { part: [0.152, 0.03, 0.822, 0.975] });
});
