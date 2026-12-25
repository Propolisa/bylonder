// A page several smoke checks run on in turn: brought back after each to how it opened (Blender's undo, the views' looks,
// the dock, the selection) and compared with that, by its state and its picture.

// The pointer off every editor, over the status bar, by way of the Timeline, whose scroll-bar shows by how it was left.
async function rest({ page }) {
  const { width, height } = page.viewportSize();
  await page.mouse.move(width * 0.4, height - 40);
  await page.mouse.move(width - 100, height - 5);
}
const PROPERTIES_TAB = '#properties-section [role="tab"]';

// What the picture does not show, such as another mode's tool.
const stateOf = (app) => app.bylonder((b) => JSON.stringify({
  tools: ["OBJECT", "EDIT_MESH"].map((mode) => b.world.toolsystem.active(mode).idname),
  modal: !!b.world.wm.modal,
  objects: [...b.rna.objects()].map((ob) => b.rna.pointer("Object", ob).name),
  areas: document.querySelectorAll(".dock-leaf").length,
  // Those of the workspaces a check visited stay, hidden.
  views: b.views.all.filter((view) => view.canvas.offsetParent).length,
  inputs: ["use_emulate_numpad", "use_mouse_emulate_3_button"].map((key) => b.userdef.preferences().inputs[key]),
}));

// The file's name and state and the status bar change with every edit.
const pictureOf = ({ page }) => page.screenshot({ mask: [page.locator("#file-title"), page.locator("footer")] });

// How many pixels of two screenshots differ by more than an edge drawn again does.
const differingPixels = (page, ...pictures) => page.evaluate(async (urls) => {
  const [a, b] = await Promise.all(urls.map(async (url) => {
    const image = await createImageBitmap(await (await fetch(url)).blob()), context = new OffscreenCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  let differing = 0;
  for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some((k) => Math.abs(a[i + k] - b[i + k]) > 64)) differing++;
  return differing;
}, pictures.map((png) => `data:image/png;base64,${png.toString("base64")}`));

const activeWorkspace = ({ page }) => page.locator("[data-workspace].active").getAttribute("data-workspace");

// How a page just opened is, for backTo().
export async function startOf(app) {
  await app.settled();
  const start = {
    workspace: await activeWorkspace(app),
    tab: await app.locator(`${PROPERTIES_TAB}[aria-selected="true"]`).getAttribute("aria-label"),
    ...(await app.bylonder((b) => ({ active: b.editor.selection.active?.name, looks: b.views.all.filter((v) => v.nav).map((v) => [v.id, v.look()]) }))),
  };
  await restore(app, start);
  return { ...start, state: await stateOf(app), picture: await pictureOf(app) };
}

// Brings the page back to `start`; what differs then, or null.
export async function backTo(app, start) {
  await restore(app, start);
  if (app.errors.length) return `page errors: ${app.errors}`;
  const state = await stateOf(app);
  if (state !== start.state) return `${start.state} is now ${state}`;
  const differing = await differingPixels(app.page, start.picture, await pictureOf(app));
  return differing < 50 ? null : `${differing} pixels differ`;
}

async function restore(app, { workspace, tab, active, looks }) {
  const { page } = app;
  await page.mouse.up();
  await rest(app);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
  if (await activeWorkspace(app) !== workspace) {
    await page.click(`[data-workspace="${workspace}"]`);
    // Its screen places the views.
    await app.settled();
  }
  await app.bylonder((b, looks) => {
    document.querySelector(".render-result [data-close]").click();
    // Each mode keeps a tool of its own.
    const selectBox = () => b.runOperator("wm.tool_set_by_id", { name: "builtin.select_box" });
    selectBox();
    // What a check changed without an undo step goes with one.
    b.history.commit("Check");
    for (let was = -1; was !== b.history.revision;) { was = b.history.revision; b.runOperator("ed.undo"); }
    selectBox();
    for (const [id, look] of looks) b.views.all.find((v) => v.id === id)?.setLook(look);
    b.dock.reset();
  }, looks);
  await app.settled();
  // A click on the active object's row: the Outliner's own selection is no part of the undo.
  const row = active && await app.bylonder((b, name) => b.world.outliner.area.draw().draw.find((c) => c.op === "text" && c.text === name)?.at, active);
  if (row) {
    const box = await app.locator(".bl-outliner-region:visible").boundingBox();
    await page.mouse.click(box.x + row[0] + 5, box.y + box.height - row[1] - 4);
  }
  await app.locator(`${PROPERTIES_TAB}[aria-label="${tab}"]`).click();
  await app.bylonder(() => { for (const element of document.querySelectorAll("*")) if (element.scrollTop) element.scrollTop = 0; });
  await rest(app);
  await app.settled();
}
