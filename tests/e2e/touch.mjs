// Touch only checks (docs/mobile.md Test plan): Chromium as a touch device at a phone's size, or with --devices at every
// one of DEVICES, driven by touch alone (taps, holds, drags and multi finger gestures through CDP), against the
// production build. One page a device runs them in turn.
// usage: npm run test:touch [-- [--devices] name filter]
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { chromium, evidence, openApp, startServer } from "./app.mjs";

// A phone at its device pixel ratio (a Pixel 7's), where picks and the game's fingers must land under the finger too.
export const DEVICES = { phone: { width: 412, height: 915, scale: 2.625 }, "large phone": { width: 430, height: 930 }, "tablet portrait": { width: 1024, height: 1366 }, "tablet landscape": { width: 1366, height: 1024 } };

// Fingers through CDP's touch events, at page coordinates: each step moves every finger, as a hand does. `show(points)`
// sees where the fingers are down at each step (none when they lift). A point is [x, y], or [x, y, id] to name its
// finger (by default its index).
export function fingers(page, show) {
  let session;
  const send = async (type, points) => {
    session ??= page.context().newCDPSession(page);
    await (await session).send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, i) => ({ x: point[0], y: point[1], id: point[2] ?? i, radiusX: 4, radiusY: 4, force: 1 })) });
    await show?.(points);
  };
  const wait = (ms) => page.waitForTimeout(ms);
  // Each finger from its start to its end in `steps` moves.
  async function gesture(paths, { steps = 12, hold = 0, interval = 16 } = {}) {
    const at = (t) => paths.map(([[x0, y0], [x1, y1]]) => [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    // Moved by the clock, however late a busy page takes it in: a finger that waited for the page would be a hold.
    const sent = [send("touchStart", at(0))];
    if (hold) await wait(hold);
    for (let i = 1; i <= steps; i++) {
      sent.push(send("touchMove", at(i / steps)));
      await wait(interval);
    }
    await Promise.all([...sent, send("touchEnd", [])]);
  }
  return {
    send,
    gesture,
    // Lifted 40 ms after it came down, however late a busy page takes that in: later it would be a hold.
    tap: async ([x, y], count = 1) => {
      const down = send("touchStart", Array(count).fill(0).map((_, i) => [x + i * 30, y]));
      await wait(40);
      await Promise.all([down, send("touchEnd", [])]);
    },
    hold: async ([x, y], ms) => { await send("touchStart", [[x, y]]); await wait(ms); await send("touchEnd", []); },
    drag: (from, to, options) => gesture([[from, to]], options),
    // n fingers side by side, all moved by (dx, dy).
    pan: ([x, y], [dx, dy], n = 2) => gesture(Array(n).fill(0).map((_, i) => [[x + i * 40 - 20 * (n - 1), y], [x + i * 40 - 20 * (n - 1) + dx, y + dy]])),
    // Two fingers spreading from `from` to `to` pixels apart, around `center`.
    pinch: ([x, y], from, to) => gesture([[[x - from / 2, y], [x - to / 2, y]], [[x + from / 2, y], [x + to / 2, y]]]),
  };
}

let app, touch;
// Taps apart by more than Blender's double click time (U.dbl_click_time), as separate taps are.
const pause = () => app.page.waitForTimeout(400);
const center = async (locator) => {
  const box = await locator.boundingBox();
  assert.ok(box, `${locator} is shown`);
  return [box.x + box.width / 2, box.y + box.height / 2];
};
// Once a scroll or a drawer has brought an element to rest: its place, the same twice.
async function still(locator) {
  for (let last, box = await locator.boundingBox(); ; last = box, box = await locator.boundingBox()) {
    if (box && JSON.stringify(box) === JSON.stringify(last)) return;
    await app.page.waitForTimeout(100);
  }
}
const camera = () => app.bylonder((b) => { const c = b.views.input.editorCamera; return { position: c.position.asArray(), target: c.target.asArray() }; });
const moved = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > 1e-3);
const distance = ({ position, target }) => Math.hypot(...position.map((v, i) => v - target[i]));
const uiScale = () => app.bylonder((b) => b.userdef.preferences().view.ui_scale);
const unit = () => app.frame().evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bl-row")));
// The Properties editor on the Default Cube's Object tab, opened from its strip where it is folded.
async function objectProperties() {
  await app.bylonder((b) => b.editor.selection.replace([b.world.scene.getNodeByName("Cube")]));
  const fold = app.locator('.dock-fold[aria-label*="Properties"]');
  if (await fold.count() && (await fold.getAttribute("aria-expanded")) !== "true") await touch.tap(await center(fold));
  const tab = app.locator('#properties-section [role="tab"][aria-label="Object"]');
  await still(tab);
  await touch.tap(await center(tab));
  await app.settled();
  await still(app.locator('#properties-section [role="spinbutton"]:visible').first());
}
// A tap beside the open drawer closes it.
async function closeDrawer() {
  const drawer = app.locator(".dock-drawer");
  if (!(await drawer.count())) return;
  const box = await drawer.boundingBox();
  await touch.tap([box.x / 2, box.y + box.height / 2]);
  await drawer.waitFor({ state: "detached" });
  await pause();
}
// The areas, top to bottom and left to right, by their editors.
const areas = () => app.frame().evaluate(() => [...document.querySelectorAll(".dock-split-tree .dock-leaf")].map((leaf) => [leaf.dataset.section, Math.round(leaf.getBoundingClientRect().top), Math.round(leaf.getBoundingClientRect().left)])
  .sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([id]) => id));
const selected = () => app.bylonder((b) => b.editor.selection.nodes[0].position.asArray());

const checks = {
  async "the 3D Viewport header scrolls to its shading buttons, and a tap sets Rendered"() {
    const header = app.locator(".dock-header-content:has(.bl-view3d-header)").first();
    const rendered = app.locator('.bl-view3d-header [data-value="RENDERED"]').first();
    const [, y] = await center(header);
    const box = await header.boundingBox();
    // Whole within the header, which ends before the page does where areas are folded beside it.
    const shows = async () => { const { x, width } = await rendered.boundingBox(); return x >= box.x && x + width <= box.x + box.width; };
    for (let i = 0; !(await shows()); i++) {
      assert.ok(i < 10, "drags scroll the header");
      await touch.drag([box.x + box.width - 10, y], [box.x + 10, y]);
      // Until the header's momentum scroll has stopped.
      await still(rendered);
    }
    await touch.tap(await center(rendered));
    await app.until((b) => b.views.input.state.shading === "rendered");
    await app.settled();
    await touch.tap(await center(app.locator('.bl-view3d-header [data-value="SOLID"]').first()));
    await app.until((b) => b.views.input.state.shading === "solid");
  },

  // An area too small for its panels folds to a strip on its edge; a tap opens it as a drawer at a usable width.
  async "every folded area opens as a drawer at Blender's minimum width or more, and a tap outside closes it"() {
    const folds = await app.locator(".dock-fold").count();
    const unit = await app.frame().evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bl-row")));
    for (let i = 0; i < folds; i++) {
      await touch.tap(await center(app.locator(".dock-fold").nth(i)));
      const drawer = app.locator(".dock-drawer");
      await drawer.waitFor();
      const box = await drawer.boundingBox();
      const vertical = await drawer.evaluate((el) => el.classList.contains("left") || el.classList.contains("right"));
      if (vertical) assert.ok(box.width >= 11 * unit - 1, `drawer ${i} is ${box.width}px wide`);
      // Outside the drawer: the middle of the widest part of what it partly covers.
      const b = await app.locator(".dock-drawer-backdrop").boundingBox(), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      const gaps = [[box.x - b.x, [(b.x + box.x) / 2, cy]], [b.x + b.width - box.x - box.width, [(box.x + box.width + b.x + b.width) / 2, cy]],
        [box.y - b.y, [cx, (b.y + box.y) / 2]], [b.y + b.height - box.y - box.height, [cx, (box.y + box.height + b.y + b.height) / 2]]];
      await touch.tap(gaps.sort((p, q) => q[0] - p[0])[0][1]);
      await drawer.waitFor({ state: "detached" });
      await pause();
    }
  },

  // The strip toggles its drawer from a tap anywhere on it, its empty end too, the first tap of a first visit included:
  // the touch bar is there from the start, so the layout does not shift under that tap.
  async "a tap anywhere on a strip toggles its drawer, the first tap of a first visit too"() {
    if (!(await app.locator(".dock-fold").count())) return;
    await app.page.evaluate(() => localStorage.removeItem("bylonder:touch-hint"));
    await app.page.reload();
    await app.running();
    await app.settled();
    const fold = app.locator(".dock-fold").first(), drawer = app.locator(".dock-drawer");
    const strip = await fold.boundingBox(), empty = [strip.x + strip.width / 2, strip.y + strip.height - strip.width];
    await touch.tap(empty);
    await drawer.waitFor();
    await pause();
    await touch.tap(empty);
    await drawer.waitFor({ state: "detached" });
    await pause();
  },

  // An open drawer takes three quarters of its split, leaving the rest of the screen in sight.
  async "a drawer opens three quarters of its split wide"() {
    if (!(await app.locator(".dock-fold").count())) return;
    const fold = app.locator(".dock-fold").first(), drawer = app.locator(".dock-drawer");
    await touch.tap(await center(fold));
    await drawer.waitFor();
    const split = await fold.evaluate((el) => el.parentElement.getBoundingClientRect().width), { width } = await drawer.boundingBox();
    assert.ok(Math.abs(width - 0.75 * split) < 2, `the drawer is ${width} px of ${split}`);
    await closeDrawer();
  },

  // The drawer's inner edge drags to resize it, as an area edge does, and it opens again at the size it was given.
  async "a drawer's edge drags to resize it, and the size is kept"() {
    if (!(await app.locator(".dock-fold").count())) return;
    const fold = app.locator(".dock-fold").first(), drawer = app.locator(".dock-drawer");
    await touch.tap(await center(fold));
    await drawer.waitFor();
    const split = await fold.evaluate((el) => el.parentElement.getBoundingClientRect().width);
    const edge = await app.locator(".dock-drawer-edge").boundingBox(), x = edge.x + edge.width / 2, y = edge.y + edge.height / 2;
    const width = (await drawer.boundingBox()).width;
    await touch.drag([x, y], [x + split / 8, y]);
    const resized = (await drawer.boundingBox()).width;
    assert.ok(Math.abs(resized - (width - split / 8)) < 6, `dragged an eighth of ${split} px in: ${width} to ${resized} px`);
    await closeDrawer();
    await touch.tap(await center(fold));
    await drawer.waitFor();
    assert.ok(Math.abs((await drawer.boundingBox()).width - resized) < 2, "it opens again at the size it was given");
    await touch.drag([x + split / 8, y], [x, y]);
    await closeDrawer();
  },

  // The phone's Back closes what is open and never leaves the app: the drawer, a menu, a maximized area.
  async "Back closes the drawer, a menu, a maximized area, and stays in the app"() {
    const back = async () => { await app.page.evaluate(() => history.back()); await app.page.waitForTimeout(300); };
    const fold = app.locator(".dock-fold").first(), drawer = app.locator(".dock-drawer");
    if (await fold.count()) {
      await touch.tap(await center(fold));
      await drawer.waitFor();
      await back();
      await drawer.waitFor({ state: "detached" });
    }
    await touch.hold(await app.point(0.5, 0.5), 1000);
    await app.locator(".bl-menu").first().waitFor();
    await back();
    assert.equal(await app.locator(".bl-menu").count(), 0, "Back closes the menu");
    await app.bylonder((b) => b.runOperator("screen.screen_full_area"));
    await app.until((b) => !!b.dock.focused);
    await back();
    await app.until((b) => !b.dock.focused);
    const url = app.page.url();
    await back();
    assert.equal(app.page.url(), url, "Back with nothing open stays in the app");
    assert.ok(await app.bylonder((b) => !!b.editor), "which keeps running");
  },

  // A long press on an area's header opens its context menu, whose Focus Mode takes the area fullscreen; Back gives
  // the layout back and stays in the app, and so does the area's corner button.
  async "Focus Mode from a header's long press, left by Back and by its corner button"() {
    const back = async () => { await app.page.evaluate(() => history.back()); await app.page.waitForTimeout(300); };
    const focusMode = async () => {
      await touch.hold(await center(app.locator('.dock-leaf[data-section="viewport"] > .dock-heading')), 1000);
      await touch.tap(await center(app.locator(".bl-menu-item").filter({ hasText: "Focus Mode" })));
      await app.until((b) => b.dock.focusMode && b.dock.focused === "viewport");
    };
    await focusMode();
    assert.equal(await app.locator('.dock-leaf[data-section="viewport"] > .dock-heading').isVisible(), false, "no header");
    const url = app.page.url();
    await back();
    await app.until((b) => !b.dock.focused);
    assert.equal(app.page.url(), url, "Back stays in the app");
    assert.equal(await app.frame().evaluate(() => !!document.fullscreenElement), false, "and leaves fullscreen");
    await focusMode();
    await touch.tap(await center(app.locator('button[aria-label="Back to Previous"]')));
    await app.until((b) => !b.dock.focused);
    await pause();
  },

  async "a tap selects, a tap on nothing deselects"() {
    await touch.tap(await app.point(0.5, 0.92));
    await app.until((b) => b.editor.selection.size === 0);
    await pause();
    await touch.tap(await app.point(0.5, 0.5));
    await app.until((b) => b.editor.selection.size === 1);
  },

  async "two fingers pan, a pinch zooms, three fingers orbit the 3D Viewport"() {
    const at = await app.point(0.5, 0.6);
    let before = await camera();
    await touch.pan(at, [60, 40]);
    let after = await camera();
    assert.ok(moved(before.target, after.target), "pan moves the view's target");
    before = after;
    await touch.pinch(at, 80, 200);
    after = await camera();
    assert.ok(distance(after) < distance(before) * 0.9, `spreading zooms in: ${distance(before)} to ${distance(after)}`);
    before = after;
    await touch.pan(at, [80, 0], 3);
    after = await camera();
    assert.ok(moved(before.position, after.position) && Math.abs(distance(after) - distance(before)) < 1e-2 * distance(before), "three fingers orbit");
    // Back out, so the cube does not fill the view for the next checks.
    await touch.pinch(at, 200, 80);
  },

  async "a long press opens the 3D Viewport's context menu"() {
    await touch.hold(await app.point(0.5, 0.5), 1000);
    await app.locator(".bl-menu").filter({ hasText: "Shade Smooth" }).waitFor();
    await app.page.keyboard.press("Escape");
    await app.locator(".bl-menu").waitFor({ state: "detached" }).catch(() => {});
  },

  async "a press and hold shows a control's tooltip, which stays until the next tap"() {
    const button = app.locator(".bl-view3d-header [title]").first();
    await button.scrollIntoViewIfNeeded();
    await touch.hold(await center(button), 550);
    const tip = app.locator('[role="tooltip"]');
    await tip.waitFor();
    await app.page.waitForTimeout(500);
    assert.equal(await tip.count(), 1, "the tooltip stays after lifting");
    await touch.tap(await app.point(0.5, 0.92));
    await tip.waitFor({ state: "detached" });
    assert.equal(await app.bylonder((b) => b.editor.selection.size), 1, "the closing tap did nothing else");
  },

  async "two fingers tap undo, three redo: a Delete from the context menu"() {
    const count = () => app.bylonder((b) => b.world.objects.filter((n) => n.isEnabled(false)).length);
    const objects = (n, step) => app.until((b, n) => b.world.objects.filter((o) => o.isEnabled(false)).length === n, n).catch(() => assert.fail(`${step}: not ${n} objects`));
    const all = await count();
    await touch.hold(await app.point(0.5, 0.5), 1000);
    await touch.tap(await center(app.locator(".bl-menu-item", { hasText: /^Delete/ }).last()));
    await objects(all - 1, "Delete from the context menu");
    await pause();
    await touch.tap(await app.point(0.5, 0.92), 2);
    await objects(all, "two fingers undo");
    await pause();
    await touch.tap(await app.point(0.5, 0.92), 3);
    await objects(all - 1, "three fingers redo");
    await pause();
    await touch.tap(await app.point(0.5, 0.92), 2);
    await objects(all, "undone again for the next checks");
  },

  // docs/mobile.md Dragging a value: one finger drags, a second holds a soft modifier beside the readout.
  async "dragging Location X shows its readout clear of the finger; held Shift is ten times finer, held Ctrl snaps"() {
    await objectProperties();
    const field = app.locator('#properties-section [role="spinbutton"][aria-label="Location"]:visible').first();
    await field.scrollIntoViewIfNeeded();
    const value = () => field.evaluate((el) => Number(el.getAttribute("aria-valuenow")));
    const [x, y] = await center(field), start = (await selected())[0];
    const step = async (points) => { await touch.send("touchMove", points); await app.page.waitForTimeout(30); };
    // A finger's drag from 0 to 20 pixels right, then over `distance` more, with a second finger on `soft` from there.
    const readout = app.locator(".bl-value-readout");
    // The value under a finger at rest: once the region has drawn the field with the readout's text.
    const shown = async () => {
      const texts = async () => [await readout.textContent(), (await field.textContent()).trim()];
      for (let i = 0, [read, text] = await texts(); !read.includes(text); i++, [read, text] = await texts()) {
        assert.ok(i < 100, `the readout (${read}) shows the field's text (${text})`);
        await app.page.waitForTimeout(100);
      }
      return value();
    };
    async function drag(distance, soft) {
      await touch.send("touchStart", [[x, y]]);
      for (let dx = 5; dx <= 20; dx += 5) await step([[x + dx, y]]);
      await readout.waitFor();
      const second = soft ? [await center(app.locator(`.bl-value-drag button[aria-label="${soft}"]`))] : [];
      if (soft) await touch.send("touchStart", [[x + 20, y], ...second]);
      const before = await shown();
      for (let dx = 25; dx <= 20 + distance; dx += 5) await step([[x + dx, y], ...second]);
      return (await shown()) - before;
    }
    // Once the region has drawn the value again, so the next drag presses the field it shows.
    const end = async () => { await touch.send("touchEnd", []); await readout.waitFor({ state: "detached" }); await app.settled(); await still(field); };
    const normal = await drag(40);
    assert.match(await readout.textContent(), /Location X/);
    const box = await readout.boundingBox(), finger = 44;
    assert.ok(box.y + box.height <= y - finger / 2 || box.y >= y + finger / 2, `the readout (${box.y}..${box.y + box.height}) is clear of the finger at ${y}`);
    assert.ok(normal > 0, "a drag right raises the value");
    await end();
    const fine = await drag(40, "Shift");
    assert.ok(Math.abs(fine * 10 - normal) < normal * 0.3, `Shift: ${fine} over the distance ${normal} takes without it`);
    await end();
    assert.equal(await app.locator('.bl-touch-bar button[aria-label="Shift"]').getAttribute("data-state"), "off", "the drag's end lets Shift go");
    await drag(20, "Ctrl");
    const snapped = await value();
    assert.ok(Math.abs(snapped - Math.round(snapped)) < 1e-6, `Ctrl snaps to whole units: ${snapped}`);
    await end();
    assert.equal(await app.bylonder((b) => b.world.wm.modal), null);
    await closeDrawer();
    // Each drag is an undo step: two finger taps undo them.
    for (let i = 0; i < 3 && Math.abs((await selected())[0] - start) > 1e-6; i++) { await touch.tap(await app.point(0.5, 0.92), 2); await pause(); }
    assert.ok(Math.abs((await selected())[0] - start) < 1e-6, "undone");
  },

  // docs/mobile.md Area management: Blender's edge menu (screen.area_options) by a long press inside the edge's
  // touch margin, and an area carried by its header.
  async "a long press on an area edge opens Blender's edge menu: Swap Areas swaps, Join joins, a split splits"() {
    await closeDrawer();
    const edge = app.locator(".dock-split-tree .splitpanes__splitter:visible").first();
    const box = await edge.boundingBox(), vertical = box.height > box.width;
    const at = vertical ? [box.x + box.width / 2 + 9, box.y + box.height / 2] : [box.x + box.width / 2, box.y + box.height / 2 + 9];
    const menu = app.locator(".bl-menu").filter({ hasText: "Swap Areas" });
    const edgeMenu = async () => { await touch.hold(at, 1000); await menu.waitFor(); await pause(); };
    const choose = async (label) => { await touch.tap(await center(menu.locator(".bl-menu-item", { hasText: label }))); await menu.waitFor({ state: "detached" }); await pause(); };
    const before = await areas(), count = () => app.bylonder((b) => b.dock.areas.length), all = await count();
    await edgeMenu();
    for (const label of ["Vertical Split", "Horizontal Split", vertical ? "Join Right" : "Join Up", vertical ? "Join Left" : "Join Down"])
      assert.equal(await menu.locator(".bl-menu-item", { hasText: label }).count(), 1, label);
    await choose("Swap Areas");
    const swapped = await areas();
    assert.notDeepEqual(swapped, before, "the areas swapped");
    await edgeMenu();
    await choose("Swap Areas");
    assert.deepEqual(await areas(), before, "swapped back");
    await edgeMenu();
    await choose(vertical ? "Join Left" : "Join Down");
    assert.equal((await areas()).length, before.length - 1, "joined");
    await app.bylonder((b) => b.dock.reset());
    await app.page.waitForTimeout(300);
    assert.deepEqual(await areas(), before);
    await edgeMenu();
    await choose("Vertical Split");
    assert.equal(await count(), all + 1, "split");
    await app.bylonder((b) => b.dock.reset());
    await app.page.waitForTimeout(300);
  },

  async "an area held and dragged by its header swaps with the area it is dropped on, which is highlighted"() {
    await closeDrawer();
    const before = await areas(), viewport = before.indexOf("viewport"), other = before.find((id, i) => i !== viewport);
    const heading = app.locator(`.dock-leaf[data-section="${other}"] > .dock-heading`);
    const from = await center(heading), to = await app.point(0.5, 0.5);
    await touch.send("touchStart", [from]);
    await app.page.waitForTimeout(550);
    for (let i = 1; i <= 10; i++) { await touch.send("touchMove", [[from[0] + (to[0] - from[0]) * i / 10, from[1] + (to[1] - from[1]) * i / 10]]); await app.page.waitForTimeout(20); }
    await app.locator(".dock-drop").waitFor();
    const drop = await app.locator(".dock-drop").boundingBox(), area = await app.locator('.dock-leaf[data-section="viewport"]').boundingBox();
    assert.ok(Math.abs(drop.x - area.x) < 2 && Math.abs(drop.width - area.width) < 2, "the 3D Viewport is highlighted");
    await touch.send("touchEnd", []);
    await app.locator(".dock-drop").waitFor({ state: "detached" });
    const after = await areas();
    assert.equal(after.indexOf(other), viewport, "the carried area took the 3D Viewport's place");
    assert.equal(await app.locator(".bl-menu").count(), 0, "no menu");
    await app.bylonder((b) => b.dock.reset());
    await app.page.waitForTimeout(300);
  },

  // docs/mobile.md Shortcuts made tappable.
  async "the touch bar's Keys pie presses G; the X bubble, the numbers pad's 2 and Confirm move the object 2 on X; Cancel restores"() {
    const bar = app.locator(".bl-touch-bar");
    await bar.waitFor();
    const barBox = await bar.boundingBox(), size = app.page.viewportSize();
    assert.ok(barBox.height <= 1.7 * (await unit()) + 1 && barBox.y + barBox.height <= size.height, "one row at the window's bottom");
    // The Default Cube, selected since the checks before.
    const start = await selected();
    const pie = async (label) => {
      await touch.tap(await center(bar.locator('button[aria-label="Keys"]')));
      await touch.tap(await center(app.locator(`[role="menuitem"][aria-label="${label}"]`)));
      await bar.locator(".bl-bubble").first().waitFor();
    };
    // A bubble scrolled into the bar's view first, as a finger would.
    const tap = async (locator) => { await locator.scrollIntoViewIfNeeded(); await touch.tap(await center(locator)); };
    const bubble = (id) => tap(bar.locator(`.bl-bubble[data-item="${id}"]`));
    await pie("Move");
    await bubble("AXIS_X");
    await tap(bar.locator('button[aria-label="Numbers"]'));
    await tap(bar.locator('button[aria-label="2"]'));
    await tap(bar.locator('button[aria-label="Numbers"]'));
    await bubble("CONFIRM");
    await app.until((b, x) => Math.abs(b.editor.selection.nodes[0].position.x - x - 2) < 1e-4, start[0]).catch(async () => assert.fail(`moved to ${await selected()} from ${start}`));
    await bar.locator(".bl-bubble").first().waitFor({ state: "detached" });
    const moved = await selected();
    await pie("Move");
    await bubble("CANCEL");
    await bar.locator(".bl-bubble").first().waitFor({ state: "detached" });
    assert.deepEqual(await selected(), moved, "Cancel restores");
  },

  async "the touch bar's sticky Ctrl latches for one press"() {
    const ctrl = '.bl-touch-bar button[aria-label="Ctrl"]';
    for (const state of ["once", "locked", "off"]) {
      await touch.tap(await center(app.locator(ctrl)));
      await app.locator(`${ctrl}[data-state="${state}"]`).waitFor();
    }
  },

  // Kept as Blender keeps the Preferences: saved by Save Preferences, or on leaving with Auto-Save Preferences.
  async "a pinch over the Properties editor sets Resolution Scale, kept after a reload"() {
    const before = await uiScale();
    const fold = app.locator('.dock-fold[aria-label*="Properties"]');
    if (await fold.count()) await touch.tap(await center(fold));
    await app.locator("#properties-section").waitFor();
    await touch.pinch(await center(app.locator("#properties-section")), 60, 120);
    await app.until((b, value) => Math.abs(b.userdef.preferences().view.ui_scale - value) > 0.1, before);
    const after = await uiScale();
    const size = await app.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bl-row"));
    assert.equal(parseFloat(size), Math.round(20 * after * 100) / 100, "the topbar's row follows");
    await app.bylonder((b) => b.userdef.save());
    await app.page.reload();
    await app.running();
    assert.equal(await uiScale(), after);
  },
};

const every = process.argv.includes("--devices"), filter = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (process.argv[1] === fileURLToPath(new URL(import.meta.url))) {
  const server = await startServer();
  const browser = await chromium.launch();
  let failed = 0;
  try {
    for (const [device, size] of Object.entries(DEVICES).slice(0, every ? undefined : 1)) {
      app = await openApp(browser, server.url, { size: { width: size.width, height: size.height }, scale: size.scale ?? 1, touch: true });
      touch = fingers(app.page);
      // A page busy with its first shaders takes touches late.
      await app.settled();
      for (const [name, check] of Object.entries(checks)) {
        if (filter && !`${device}: ${name}`.includes(filter)) continue;
        const started = Date.now();
        try {
          await check();
          assert.deepEqual(app.errors, [], "page errors");
          console.log(`ok    ${device}: ${name} (${Date.now() - started} ms)`);
        } catch (error) {
          failed++;
          // No finger stays down for the next check.
          await touch.send("touchEnd", []).catch(() => {});
          console.log(`FAIL  ${device}: ${name}\n${error.stack}\n${await evidence(app, `touch-${device}-${name}`)}`);
          await closeDrawer().catch(() => {});
          app.errors.length = 0;
        }
      }
      await app.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
  process.exitCode = failed ? 1 : 0;
}
