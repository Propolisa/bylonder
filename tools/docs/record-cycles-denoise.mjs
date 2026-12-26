// Records docs/features/cycles.md's picture of denoising: the Window Light example rendered by Cycles in the Render Result
// window at 8 samples, noisy and denoised, side by side.
// usage: node tools/docs/record-cycles-denoise.mjs
import { ffmpeg } from "../media.mjs";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { record } from "./record.mjs";

const CONTEXT = '[data-blender="RENDER_PT_context"]';

await record("cycles", { example: "rendering", node: "Carafe" }, async (r) => {
  const { app, page } = r, pictures = [];
  await r.tab("Render");
  await app.locator(CONTEXT).getByText("EEVEE", { exact: true }).first().click();
  await r.pause(600);
  await app.frame().getByText("Cycles", { exact: true }).last().click();
  // Cycles is fetched and started (render/cycles.js), and its panels show.
  await app.locator('[data-blender="CYCLES_RENDER_PT_sampling"]').first().waitFor({ state: "attached", timeout: 120000 });
  await app.bylonder((b) => b.world.renderSettings.set("render.resolutionPercentage", 25));
  for (const denoised of [false, true]) {
    await app.bylonder((b, use_denoising) => { Object.assign(b.mainScene.cycles, { samples: 8, use_denoising }); }, denoised);
    await page.click('[data-blender="TOPBAR_MT_render"]');
    await page.getByRole("menuitem", { name: "Render Image" }).click();
    await app.until(() => /^Finished/.test(document.querySelector(".render-result [data-status]")?.textContent ?? "") && document.querySelector(".render-result [data-cancel]").hidden, null, 600000);
    const png = await app.frame().evaluate(() => document.querySelector(".render-result canvas").toDataURL("image/png")), file = `${r.out}denoise-${denoised}.png`;
    writeFileSync(file, Buffer.from(png.split(",")[1], "base64"));
    pictures.push(file);
  }
  execFileSync(ffmpeg, ["-y", "-loglevel", "error", ...pictures.flatMap((file) => ["-i", file]), "-filter_complex", "hstack", `${r.out}denoise.png`]);
  for (const file of pictures) rmSync(file);
});
