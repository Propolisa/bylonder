// Records docs/features/video-sequencer.md's media: Blender's Sequencer opened on the example's scene and its strips,
// then the preview at frames of the edit.
// usage: node tools/docs/record-video-sequencer.mjs
import { record } from "./record.mjs";

const SEQUENCER = '[data-section="blender:SEQUENCE_EDITOR"]', VIEW = `.dock-leaf${SEQUENCER}`;

await record("video-sequencer", { example: "video-sequencer", node: null }, async (r) => {
  const { app, page } = r;
  // The scene runs once more with the picture its strip names, once the project's own is found.
  const scene = app.frame();
  for (let i = 0; i < 60 && (!app.frame() || app.frame() === scene); i++) await r.pause(500);
  await app.until((b) => b?.world && b.editor, null, 60000);
  await app.settled();
  const over = async () => {
    const { x, y, width, height } = await r.box(`.dock-content${SEQUENCER}`);
    await page.mouse.move(x + width * 0.4, y + height * 0.5, { steps: 5 });
  };
  const strip = async (label) => {
    const at = await app.locator(`${VIEW} svg text`).filter({ hasText: new RegExp(`^${label}`) }).first().boundingBox();
    await page.mouse.click(at.x + 20, at.y + at.height * 2);
    await app.settled();
    await r.pause(300);
  };
  await r.gif("open", undefined, async () => {
    await app.locator('.dock-leaf[data-section="viewport"] .dock-heading button').first().click();
    await r.pause(600);
    await app.locator(".bl-menu").getByText("Blender Sequencer", { exact: true }).last().click();
    await app.locator(`.dock-content${SEQUENCER}`).waitFor();
    await r.pause(600);
    await over();
    await r.keys("Home");
    await r.pause(600);
  });
  await r.keys("N", "n");
  await strip("Background");
  await r.shot("color", VIEW);
  await strip("Poster");
  await r.shot("picture", VIEW);
  await strip("Cross");
  await r.shot("cross", VIEW);
  await r.keys("N", "n");
  await over();
  await r.frame(33);
  await r.keys("Ctrl Tab", "Control+Tab");
  await r.keys("Home");
  await r.pause(500);
  await r.shot("thumbnail", VIEW);
  await r.gif("preview", VIEW, async () => {
    for (const frame of [1, 10, 24, 30, 33, 36, 40, 60, 90]) {
      await r.frame(frame);
      await r.pause(350);
    }
  });
});
