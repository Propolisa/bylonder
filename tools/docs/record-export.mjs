// Records docs/features/export.md's media: the Export editor chosen for an area under the 3D View in Package mode, its
// page following an edit, Controls on, Static holding the page until Regenerate, Game mode playing, and the area pulled
// out into a window of its own and docked back.
// usage: node tools/docs/record-export.mjs
import { record } from "./record.mjs";

await record("export", { example: "rigged-character", node: "Body" }, async (r) => {
  const { app } = r;
  // Play keeps the layout here: the steps show the header.
  await app.bylonder((b) => { b.bylonderPreferences().play_fullscreen = false; });
  // The 3D View above, the Export editor below: the editor and the page side by side.
  await r.area("export");
  const header = app.locator('[data-blender="EXPORT_mode"]').locator("xpath=..");
  const button = (name) => header.getByRole("button", { name, exact: true });
  // The key light moved along X by `label` (its keys after G X).
  const edit = async (label, ...keys) => {
    await r.outliner("Key");
    await app.hover(0.5, 0.4);
    await r.keys(`G X ${label}`, "g", "x", ...keys, "Enter");
  };
  await r.gif("open", undefined, async () => {
    await app.locator("iframe[title='Export']").waitFor({ timeout: 180000 });
    await r.pause(5000);
  });
  await r.gif("follow", undefined, async () => {
    await edit("1", "1");
    await header.locator("text=/^(Edited live|Up to date)/").waitFor({ timeout: 180000 });
    await r.pause(2500);
  });
  await r.gif("controls", undefined, async () => {
    await button("Controls").click();
    await app.locator("iframe[title='Export']").waitFor({ timeout: 180000 });
    await r.pause(5000);
  });
  await r.gif("static", undefined, async () => {
    await button("Static").click();
    await edit("-1", "Minus", "1");
    await r.pause(2000);
    await button("Regenerate").click();
    await header.locator("text=/Loaded|Up to date/").waitFor({ timeout: 180000 });
    await r.pause(3000);
  });
  await r.shot("thumbnail");
  await r.gif("game", undefined, async () => {
    await app.locator('[data-blender="EXPORT_mode"]').click();
    await app.frame().getByRole("menuitem", { name: "Game", exact: true }).click();
    await header.locator('button[title^="Play the scene"]').click();
    await app.until((b) => b.game?.drawing, null, 180000);
    await r.pause(4000);
  });
  await r.gif("window", undefined, async () => {
    const opened = r.page.waitForEvent("popup");
    await button("Window").click();
    const win = await opened;
    await r.pause(3000);
    await win.close();
    await app.until((b) => b.game?.drawing, null, 30000);
    await r.pause(2500);
  });
});
