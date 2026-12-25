// Edit Mode stays responsive on a dense mesh: a 500 x 500 grid (251,001 vertices) in Edit Mode. Clicks select, a box
// selects and ends on release, G moves the selection with the mouse, a middle drag orbits; each step is timed from its
// input to the next drawn frame. Selecting and moving refill the edit overlay's and the surface's GPU buffers in place
// (as Blender refills the batch cache's dirty VBOs), never rebuild them. On the machine of tests/fixtures/perf-baseline.json
// each step's median stays under its bound: about half of what a step took before they were refilled in place (headless
// there: select 1000 to 1200 ms, grab 470 to 570 ms, orbit 300 ms), about twice what they take now. Elsewhere the times
// are printed.
// usage: node tests/e2e/edit-mode-speed.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { chromium, openApp, startServer } from "./app.mjs";

const BOUNDS = { select: 500, grab: 450, orbit: 150 };
const { machine } = JSON.parse(readFileSync(new URL("../fixtures/perf-baseline.json", import.meta.url), "utf8"));
const bounded = machine.startsWith(`${process.platform}, ${cpus()[0].model.trim()}`);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const server = await startServer();
const browser = await chromium.launch();
const app = await openApp(browser, server.url);
const { page } = app;
const nextFrame = () => app.frame().evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
async function timed(input) {
  const start = performance.now();
  await input();
  await nextFrame();
  return performance.now() - start;
}
const editStats = () => app.bylonder((b) => b.world.editMode.stats);
// The vertex buffers the grid and its edit overlay draw with, kept to compare with those after a step.
const keepBuffers = () => app.bylonder((b) => {
  const node = b.world.editMode.object, parts = [node, ...node.getChildMeshes(true).filter((m) => m.metadata?.editMode)];
  window.kept = parts.flatMap((m) => ["position", "color"].map((kind) => m.getVertexBuffer(kind)).filter(Boolean));
});
const sameBuffers = () => app.bylonder((b) => {
  const node = b.world.editMode.object, parts = [node, ...node.getChildMeshes(true).filter((m) => m.metadata?.editMode)];
  const now = parts.flatMap((m) => ["position", "color"].map((kind) => m.getVertexBuffer(kind)).filter(Boolean));
  return now.length === window.kept.length && now.every((buffer, i) => buffer === window.kept[i]);
});
try {
  await app.bylonder((b) => { b.runOperator("object.select_all", { action: "SELECT" }); b.runOperator("object.delete"); });
  await app.bylonder((b) => b.runOperator("mesh.primitive_grid_add", { x_subdivisions: 500, y_subdivisions: 500, size: 3 }));
  await app.settled();
  await app.hover();
  await page.keyboard.press("Tab");
  await app.until((b) => b.world.editMode.active);
  assert.equal((await editStats()).verts[1], 251001);
  await page.keyboard.press("Alt+a");
  await app.settled();
  await keepBuffers();

  const select = [];
  for (const [fx, fy] of [[0.5, 0.5], [0.52, 0.48], [0.48, 0.52], [0.5, 0.47], [0.47, 0.5]]) select.push(await timed(() => app.click(fx, fy)));
  assert.equal((await editStats()).verts[0], 1, "a click selects one vertex");

  const [x0, y0] = await app.point(0.45, 0.45), [x1, y1] = await app.point(0.55, 0.55);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 10 });
  await page.mouse.up();
  await app.settled();
  assert.equal(await app.bylonder((b) => !!b.world.wm.modal), false, "the box ends on release");
  const boxed = (await editStats()).verts[0];
  assert.ok(boxed > 1, `the box selects the vertices inside it: ${boxed}`);

  const center = () => app.bylonder((b) => b.world.editMode.gizmoStats()?.center);
  const before = await center();
  await app.hover();
  await page.keyboard.press("g");
  await app.hover(0.505, 0.5);
  const grab = [];
  for (let i = 1; i <= 7; i++) grab.push(await timed(() => app.hover(0.505 + i * 0.008, 0.5)));
  await app.click(0.561, 0.5);
  await app.until((b) => !b.world.wm.modal);
  const after = await center();
  assert.ok(Math.hypot(...after.map((v, i) => v - before[i])) > 0.01, "the grab moved the selection");
  assert.ok(await sameBuffers(), "selecting and moving refilled the vertex buffers in place");

  const [cx, cy] = await app.point();
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: "middle" });
  const orbit = [];
  for (let i = 1; i <= 5; i++) orbit.push(await timed(() => page.mouse.move(cx + i * 15, cy)));
  await page.mouse.up({ button: "middle" });

  assert.deepEqual(app.errors, []);
  for (const [step, times] of Object.entries({ select, grab, orbit })) {
    const ms = Math.round(median(times)), slow = ms > BOUNDS[step];
    console.log(`${bounded && slow ? "FAIL" : "ok  "}  ${step}: ${ms} ms (bound ${BOUNDS[step]} ms${bounded ? "" : ` on ${machine}`})`);
    if (bounded && slow) process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
