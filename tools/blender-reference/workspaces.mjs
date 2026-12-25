// parity.mjs --workspaces: every workspace of Blender's startup file and its templates' in Blender and in Bylonder, pane
// by pane, three ways: look (the pixels of each region), data (areas, regions, headers, tools, tabs, panels, settings)
// and behavior (the scene in numbers after each step of ui-states.json's `workspaces`, the same input in both).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "../../tests/e2e/app.mjs";
import { comparePanes, contactSheet, DIFFERENT, EDGE, SHADE } from "./compare.mjs";
import { blenderKey, blenderText } from "./keys.mjs";

const SUMMARY = readFileSync(new URL("workflows.py", import.meta.url), "utf8");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 1));

// What ui-shots.py runs: the workspaces with their steps' input as Blender's events.
export const blenderPlan = (workspaces) => workspaces.map(({ steps, ...workspace }) => ({ ...workspace, steps: steps.map(({ keys = [], type = "", ...step }) => ({ ...step, events: [...keys.map(blenderKey), ...blenderText(type)] })) }));

// ---- Bylonder ----

// The app with the workspace's startup file open by its link (src/workspace/examples.js), the Default Cube for Blender's
// own, and the workspace shown.
async function openWorkspace(browser, url, { id, template }, options) {
  const link = template ? (template === "2D_Animation" ? "2d-animation" : `template-${template.toLowerCase().replace("_", "-")}`) : options.ui !== "blender" && "cube";
  // Blender Only starts with Blender's startup file itself.
  const app = await openApp(browser, url, { ...options, ...(link ? { link, node: null } : { example: null }) });
  try {
    app.page.setDefaultTimeout(60000);
    await app.page.locator(`[data-workspace="${id}"]`).click();
    await rested(app);
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
// Until the views have drawn to rest, or half a minute passed (a software renderer over a heavy material).
const rested = async (app) => {
  await app.until((b) => b.views.idle, null, 30000).catch(() => {});
  // The Python Console shows once Python has started.
  await app.until((b) => !document.querySelector('.dock-content[data-section="console"]')?.clientWidth || document.querySelector('[data-blender="CONSOLE"]'), null, 60000);
  await app.settled();
};

// Runs in the scene window: the areas shown with their regions, headers, tools, tabs and panels, as the page shows them,
// in the page's pixels.
function readScreen() {
  const { left, top } = window.frameElement.getBoundingClientRect();
  const shown = (element) => { const r = element?.getBoundingClientRect(); return !!r && r.width > 1 && r.height > 1 && getComputedStyle(element).visibility !== "hidden"; };
  const rect = (element) => { const r = element.getBoundingClientRect(); return [r.left + left, r.top + top, r.width, r.height].map((v) => Math.round(v)); };
  // A number field, a checkbox or an operator's menu has its label in the page, not its identifier.
  const buttons = (root) => [...(root?.querySelectorAll("[data-blender], [role=spinbutton], input[type=checkbox], button") ?? [])].filter(shown)
    .filter((element) => !root.contains(element.parentElement.closest("[data-blender]")))
    .map((element) => element.dataset.blender ?? (element.classList.contains("dock-editor-type") ? "ui_type" : `label:${(element.ariaLabel || element.textContent).trim()}`))
    .filter((name, i, all) => name !== all[i - 1]);
  const REGIONS = { TOOL_HEADER: ".bl-tool-header, .bl-area-bar:not(.bl-area-footer)", TOOLS: ".bl-toolbar", UI: ".bl-sidebar, .bl-area-side:has(.bl-region-tabs)", NAVIGATION_BAR: ".bl-navigation-bar, .bl-preferences-nav",
    FOOTER: ".bl-area-footer", ASSET_SHELF: ".bl-asset-shelf-main", ASSET_SHELF_HEADER: ".bl-asset-shelf-header" };
  return [...document.querySelectorAll(".dock-leaf")].filter(shown).map((leaf) => {
    const content = [...document.querySelectorAll(".dock-content")].find((each) => each.dataset.section === leaf.dataset.section);
    const regions = Object.fromEntries([["HEADER", leaf.querySelector(".dock-heading")], ...Object.entries(REGIONS).map(([type, selector]) => [type, [...content.querySelectorAll(selector)].find(shown)])].filter(([, element]) => shown(element)));
    const panels = [...content.querySelectorAll(".bl-panel[data-blender], .bl-panel-plain[data-blender]")].filter(shown).map((element) => [element.dataset.blender, !element.classList.contains("bl-panel") || element.classList.contains("is-open"), element]);
    const inside = (type) => panels.filter(([, , element]) => (type ? regions[type]?.contains(element) : !["UI", "NAVIGATION_BAR"].some((side) => regions[side]?.contains(element)))).map(([id, open]) => [id, open]);
    const tabs = [...content.querySelectorAll("[role=tab]")].filter((tab) => shown(tab) && !tab.closest(".bl-asset-shelf"));
    const canvas = [...content.querySelectorAll("canvas")].filter(shown).some((each) => { const [, , w, h] = rect(each), [, , cw, ch] = rect(content); return w * h > 0.4 * cw * ch; });
    return {
      section: leaf.dataset.section, rect: rect(leaf), babylon: canvas,
      regions: Object.entries(regions).map(([type, element]) => ({ type, rect: rect(element) })),
      headers: Object.fromEntries(["HEADER", "TOOL_HEADER", "FOOTER"].filter((type) => regions[type]).map((type) => [type, buttons(regions[type])])),
      tools: [...(regions.TOOLS?.querySelectorAll("[data-tool]") ?? [])].filter(shown).map((tool) => tool.dataset.tool),
      tabs: tabs.map((tab) => tab.dataset.value ?? tab.textContent), tab: tabs.filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.dataset.value ?? tab.textContent)[0] ?? null,
      panels: { UI: inside("UI"), WINDOW: inside() },
    };
  });
}

// Runs Python in Bylonder's bpy with workflows.py's functions at hand; what it sets as `result` comes back. The first
// script starts Python, which says so as an error, and runs once it has started.
async function python(app, source) {
  const script = `import json, traceback, bpy
out = bpy.data.texts.get('.parity') or bpy.data.texts.new('.parity')
scope = {'__name__': 'workflows', '__file__': '/workflows.py'}
try:
    exec(${JSON.stringify(SUMMARY)}, scope)
    exec(${JSON.stringify(source)}, scope)
    out.from_string(json.dumps({'result': scope.get('result')}, default=str))
except Exception:
    out.from_string(json.dumps({'error': traceback.format_exc()}))
`;
  const run = () => app.bylonder((b, script) => {
    b.dropFiles([["/tmp/parity.py", new TextEncoder().encode(script)]], [["/tmp/parity.py", "script.python_file_run"]]);
    return b.modules.bpyRna.blendData().texts.get(".parity")?.as_string();
  }, script);
  let text = await run();
  for (let waited = 0; !text && waited < 120; waited += 5) {
    await app.page.waitForTimeout(5000);
    text = await run();
    if (text) await app.page.locator("[data-error]", { hasText: "Python is starting" }).evaluateAll((errors) => errors.forEach((error) => [...error.querySelectorAll("button")].at(-1).click()));
  }
  const { result, error } = JSON.parse(text ?? '{"error":"Python did not start"}');
  if (error) throw Error(error);
  return result;
}

// Blender's window has an area for every editor of the scene window, those not shown with no size.
const AREAS = `result = {'workspace': bpy.context.workspace.name, 'mode': bpy.context.mode, 'areas': [
    {'ui_type': a.ui_type, 'rect': [a.x, bpy.context.window.height - a.y - a.height, a.width, a.height], 'regions': [[r.type, r.x - a.x, a.y + a.height - r.y - r.height, r.width, r.height] for r in a.regions],
     'settings': settings(a.spaces.active)} for a in bpy.context.screen.areas]}`;
// The regions Blender's code draws whole, which the page's elements do not name.
const DRAWN = ["CHANNELS", "PREVIEW", "SCRUBBING"];

// Runs in the page: the top bar's menus, workspaces by name and buttons.
const readTopbar = () => {
  const [buttons, tabs] = ["[data-blender], .bl-scene-selector", "[data-workspace]"].map((selector) => [...document.querySelectorAll(`#appbar :is(${selector})`)].filter((element) => element.getBoundingClientRect().width > 1));
  const isBefore = (element) => tabs[0]?.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING, names = (list) => list.map((element) => element.dataset.blender ?? element.title.toLowerCase().replace(" ", "_"));
  return [...names(buttons.filter(isBefore)), ...tabs.map((tab) => tab.textContent).sort(), ...names(buttons.filter((element) => !isBefore(element)))];
};

async function screenData(app) {
  const areas = await app.frame().evaluate(readScreen);
  const types = await app.bylonder((b, sections) => sections.map((id) => b.dock.place(id)?.ui_type ?? id), areas.map(({ section }) => section));
  const bpy = await python(app, AREAS);
  // The one of the area's type laid out over it, else (a type the page draws itself) that type's.
  const own = (type, { rect }) => {
    const apart = (area) => area.rect.reduce((sum, value, i) => sum + Math.abs(value - rect[i]), 0);
    return bpy.areas.filter(({ ui_type }) => ui_type === type).sort((a, b) => apart(a) - apart(b))[0];
  };
  return {
    workspace: bpy.workspace, mode: bpy.mode, areas: areas.map((area, i) => {
      const { regions = [], settings = null } = own(types[i], area) ?? {}, [left, top] = area.rect;
      const drawn = regions.filter(([type, , , w, h]) => DRAWN.includes(type) && w > 1 && h > 1).map(([type, x, y, w, h]) => ({ type, rect: [left + x, top + y, w, h] }));
      return { ui_type: types[i], ...area, regions: [...area.regions, ...drawn], settings };
    }),
  };
}

// The scene window's areas by type, largest first, each with its main region's rectangle and the view it draws.
function readMains() {
  const { left, top } = window.frameElement.getBoundingClientRect();
  const shown = (element) => { const r = element?.getBoundingClientRect(); return !!r && r.width > 1 && r.height > 1; };
  return [...document.querySelectorAll(".dock-leaf")].filter(shown).map((leaf) => {
    const content = [...document.querySelectorAll(".dock-content")].find((each) => each.dataset.section === leaf.dataset.section);
    const main = [...content.querySelectorAll(".viewport-canvas, .bl-area-main")].find(shown) ?? content, r = main.getBoundingClientRect();
    return { ui_type: window.__bylonder.dock.place(leaf.dataset.section)?.ui_type ?? leaf.dataset.section, rect: [r.left + left, r.top + top, r.width, r.height], view: window.__bylonder.views.all.findIndex((view) => view.canvas === main) };
  });
}
const PICK_AREA = `areas = sorted((a for a in bpy.context.screen.areas if a.ui_type == kind), key=lambda a: -a.width * a.height)
area = areas[index]
region = next(r for r in area.regions if r.type == 'WINDOW')
`;
const areaOf = (kind) => { const [type, index = 0] = kind.split(" "); return { type, index: Number(index), python: `kind, index = '${type}', ${index}\n${PICK_AREA}` }; };

// Python's round: a half goes to the even number.
const rounded = (value) => (value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value));
// A step's place in the page: fractions of the main region, a point of the scene, or one of the region's own view
// (ui-shots.py step_point).
async function stepPoint(app, kind, at = [0.5, 0.5]) {
  const { type, index, python: pick } = areaOf(kind);
  const main = (await app.frame().evaluate(readMains)).filter(({ ui_type }) => ui_type === type).sort((a, b) => b.rect[2] * b.rect[3] - a.rect[2] * a.rect[3])[index];
  if (!main) throw Error(`No ${kind} area is shown`);
  // Blender counts a region's rows from its lowest, 0, the page from its highest (wm_window.cc).
  const [left, , width, height] = main.rect, top = main.rect[1] - 1;
  if (Array.isArray(at)) {
    // A whole pixel, the one ui-shots.py's step_point rounds to from the window's bottom.
    const bottom = app.page.viewportSize().height - 1;
    return [rounded(left + width * at[0]), bottom - rounded(bottom - top - height * at[1])];
  }
  if (at.view) {
    const [x, y] = await python(app, `${pick}result = region.view2d.view_to_region(${at.view}, clip=False)`);
    return [left + x, top + height - y];
  }
  const [x, y] = await app.bylonder((b, { point: [px, py, pz], view }) => {
    const { camera, canvas } = b.views.all[view], width = canvas.clientWidth, height = canvas.clientHeight;
    const p = BABYLON.Vector3.Project(new BABYLON.Vector3(px, pz, py), BABYLON.Matrix.Identity(), camera.getTransformationMatrix(), { x: 0, y: 0, width, height });
    return [p.x, p.y];
  }, { point: at.point, view: main.view });
  return [left + x, top + y];
}

const HELD = { shift: "Shift", ctrl: "Control", alt: "Alt" };
async function runStep(app, { in: kind, at, python: source, click, drag, held = [], keys = [], type }) {
  const { mouse, keyboard } = app.page;
  await mouse.move(...(await stepPoint(app, kind, at)));
  if (source) {
    await python(app, `${areaOf(kind).python}with bpy.context.temp_override(area=area, region=region):
    exec(${JSON.stringify(source)}, {'bpy': bpy, 'area': area, 'space': area.spaces.active, 'context': bpy.context})`);
    await app.bylonder((b) => { b.history.commit(); });
  }
  if (click || drag) {
    for (const key of held) await keyboard.down(HELD[key]);
    await mouse.down();
    for (const point of drag ?? []) { await mouse.move(...(await stepPoint(app, kind, point))); await app.page.waitForTimeout(50); }
    await mouse.up();
    for (const key of held) await keyboard.up(HELD[key]);
    await app.settled();
  }
  for (const key of keys) { await keyboard.press(key); await app.settled(); }
  if (type) await keyboard.type(type);
  await rested(app);
}

async function captureBylonder({ browser, url, dir, workspace, blender, options, log }) {
  const app = await openWorkspace(browser, url, workspace, options);
  // The views at the screen's resolution for the pictures compared, else at a quarter of it, which a software renderer
  // draws many times faster (openApp's fullResolution); but where strokes are compared (`strokes`), as a quarter of an
  // odd size is rounded and with it the view's aspect.
  const resolution = (scale) => app.bylonder((b, scale) => b.world.scene.getEngine().setHardwareScalingLevel(1 / scale), scale);
  const picture = async (name) => writeFileSync(join(dir, `bylonder-${name}.png`), await app.page.screenshot());
  const result = { steps: [], errors: app.errors };
  try {
    await resolution(1);
    await app.page.mouse.move(...blender.start.mouse);
    await rested(app);
    await picture("start");
    log("start");
    result.start = { ...(await screenData(app)), topbar: await app.page.evaluate(readTopbar), summary: await python(app, "result = summary()") };
    log("data");
    // The sidebars closed in both, opened by their key as ui-shots.py opens them all.
    const hasSidebar = ({ regions }) => regions.some(({ type }) => type === "UI"), opened = blender.sidebars.areas.filter((area, i) => hasSidebar(area) && !hasSidebar(blender.start.areas[i])).map(({ ui_type }) => ui_type);
    const toggled = result.start.areas.filter((area) => !hasSidebar(area) && opened.includes(area.ui_type));
    const toggle = async () => {
      for (const { ui_type, rect: [x, y, w, h] } of toggled) {
        // A text being edited would take the key wherever the mouse is.
        await app.frame().evaluate(() => document.activeElement?.blur());
        // Left of an open sidebar, right of the regions at the left (a Spreadsheet's data set, whose keymaps lack the key).
        await app.page.mouse.move(x + w * 0.4, y + h / 2 + 13);
        await app.page.keyboard.press(ui_type === "TEXT_EDITOR" ? "Control+t" : "n");
        await app.settled();
      }
      await app.page.mouse.move(...blender.start.mouse);
      await rested(app);
    };
    await toggle();
    await picture("sidebars");
    result.sidebars = await screenData(app);
    log("sidebars");
    await resolution(workspace.strokes ? 1 : 0.25);
    await toggle();
    for (const [i, step] of workspace.steps.entries()) {
      try {
        await runStep(app, step);
        await picture(i);
        result.steps.push({ summary: await python(app, "result = summary()") });
      } catch (error) {
        result.steps.push({ error: error.message });
      }
    }
    log("steps");
  } finally {
    write(join(dir, "bylonder.json"), result);
    await app.close();
  }
  return result;
}

// ---- The report ----

const overlap = ([ax, ay, aw, ah], [bx, by, bw, bh]) => {
  const common = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx)) * Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  return common / (aw * ah + bw * bh - common);
};
// Blender's areas with Bylonder's of the same type at the best matching place: [[blender, bylonder or null]], and those
// only Bylonder has.
function pairAreas(blender, bylonder) {
  const left = new Set(bylonder), pairs = [];
  for (const area of blender) {
    const best = [...left].filter(({ ui_type }) => ui_type === area.ui_type).sort((a, b) => overlap(b.rect, area.rect) - overlap(a.rect, area.rect))[0] ?? null;
    if (best) left.delete(best);
    pairs.push([area, best]);
  }
  return { pairs, extra: [...left] };
}

// The regions in the order they lie over each other.
const LAYERS = ["WINDOW", "PREVIEW", "CHANNELS", "SCRUBBING", "FOOTER", "ASSET_SHELF", "ASSET_SHELF_HEADER", "NAVIGATION_BAR", "EXECUTE", "HEADER", "TOOL_HEADER", "TOOLS", "UI", "HUD"];
const MAIN = new Set(["WINDOW", "PREVIEW"]);
// A pane for compare.mjs: Blender's regions, each at the same distance from its area's edges in Bylonder's. A toolbar
// lies over the main region, so it counts as far down as its tools go.
function paneOf(blender, bylonder) {
  const [x, y, w, h] = blender.rect;
  const toolbar = bylonder?.regions.find(({ type }) => type === "TOOLS")?.rect, tools = bylonder?.tools.length;
  const regions = blender.regions.toSorted((a, b) => LAYERS.indexOf(a.type) - LAYERS.indexOf(b.type)).map(({ type, rect: [rx, ry, rw, rh], alignment }) => {
    const height = type === "TOOLS" && toolbar && tools ? Math.min(rh, toolbar[1] - bylonder.rect[1] - (ry - y) + toolbar[3] * Math.max(1, blender.tools.length / tools)) : rh;
    const at = bylonder && [/RIGHT/.test(alignment) ? bylonder.rect[0] + bylonder.rect[2] - (x + w - rx) : bylonder.rect[0] + rx - x, /BOTTOM/.test(alignment) ? bylonder.rect[1] + bylonder.rect[3] - (y + h - ry) : bylonder.rect[1] + ry - y];
    return { type, rect: [rx, ry, rw, Math.round(height)], at };
  });
  return { blender: blender.rect, bylonder: bylonder?.rect ?? null, regions };
}
// The window's own bars: what lies over and under the areas, but for their edges.
const EDGES = 4;
function bars({ window: [width, height] = [1600, 950], areas }) {
  const top = Math.min(...areas.map(({ rect }) => rect[1])), bottom = Math.max(...areas.map(({ rect: [, y, , h] }) => y + h));
  const bar = (ui_type, rect) => ({ ui_type, rect, regions: [{ type: "HEADER", rect, alignment: "TOP" }], tools: [] });
  return [bar("TOPBAR", [0, 0, width, top]), ...(height - bottom > EDGES ? [bar("STATUSBAR", [0, bottom, width, height - bottom])] : [])];
}

async function look(page, dir, name, blender, bylonder, only = () => true) {
  const png = (side) => readFileSync(join(dir, `${side}-${name}.png`));
  const pairs = [...pairAreas(bars(blender), bars(bylonder)).pairs, ...pairAreas(blender.areas, bylonder.areas).pairs];
  const panes = pairs.map(([a, b]) => paneOf(a, b));
  const { regions, diff } = await comparePanes(page, png("blender"), png("bylonder"), panes);
  writeFileSync(join(dir, `diff-${name}.png`), diff);
  return pairs.map(([a, b], i) => ({
    rect: a.rect,
    regions: panes[i].regions.map(({ type }, j) => ({ type, ...regions[i][j], ...(MAIN.has(type) && b?.babylon && { babylon: true }) })).filter(({ type, pixels }) => pixels && only(type)),
  }));
}

// Bylonder's list with the buttons the page knows by their label named by Blender's identifier with that label. A
// data-block selector (template_ID) is one entry in Blender's list; the page has its browse button and the name, users,
// new, open and unlink buttons after it.
const SELECTOR = /^label:Browse (.+) to be linked/, OF_SELECTOR = /^(name|use_fake_user|\w+\.(\w+_)*(new|open|unlink)(_\w+)*|label:.*)$/;
function identified(blender = [], labels, bylonder = []) {
  const missing = (test) => blender.find((id) => !bylonder.includes(id) && test(labels[id])), names = [];
  let inSelector = false;
  for (const entry of bylonder) {
    const [, browsed] = SELECTOR.exec(entry) ?? [], known = blender.includes(entry);
    if (inSelector && !known && !browsed && OF_SELECTOR.test(entry)) continue;
    inSelector = !!browsed;
    const label = entry.startsWith("label:") ? entry.slice("label:".length) : null;
    names.push(browsed ? missing((text) => text && (text.includes(browsed) || browsed.includes(text))) ?? entry : label === null ? entry : missing((text) => text === label) ?? label);
  }
  return names;
}
// Panels of Blender's C code, which its Python does not list.
const IN_C = new RegExp(`^(${["PROPERTIES_PT_context", "IMAGE_PT_(uv|metadata)", "CLIP_PT_metadata", "SEQUENCER_PT_(gpencil|metadata)", "NODE_PT_node_tree_interface", "SPREADSHEET_PT_(data_set|filter|row_filters)",
  "FILE_PT_(operator|execution_buttons|asset_catalog_buttons)", "VIEW3D_PT_(transform|vgroup|curves)", "ACTION_PT_(properties|key_properties|modifiers)",
  "(GRAPH|NLA)_PT_(properties|key_properties|driven_property|drivers|modifiers|view|animdata|animated_strip_time|stripname|actionclip|evaluation)"].join("|")})$`);

// The rows two lists of names differ in: { what, blender, bylonder }, and how many of all names are the same.
function compareNames(what, a = [], b = []) {
  const rows = [], common = a.filter((name) => b.includes(name)), others = b.filter((name) => a.includes(name));
  const missing = a.filter((name) => !b.includes(name)), added = b.filter((name) => !a.includes(name));
  for (const name of missing) rows.push({ what, blender: name, bylonder: null });
  for (const name of added) rows.push({ what, blender: null, bylonder: name });
  if (JSON.stringify(common) !== JSON.stringify(others)) rows.push({ what: `${what}: order`, blender: common.join(" "), bylonder: others.join(" ") });
  return { rows, same: common.length, all: a.length + added.length };
}
const same = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a))
  : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, i) => same(v, b[i])) : a === b || (a ?? null) === (b ?? null));
function compareValues(what, a, b) {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])], rows = names.filter((name) => !same(a[name], b[name])).map((name) => ({ what: `${what} ${name}`, blender: a[name] ?? null, bylonder: b[name] ?? null }));
  return { rows, same: names.length - rows.length, all: names.length };
}
const PLACE = ["x", "y", "width", "height"];
const place = (rect) => Object.fromEntries(PLACE.map((name, i) => [name, rect[i]]));
const names = (panels) => panels.filter(([id]) => !IN_C.test(id)).map(([id, open]) => `${id}${open ? "" : " (closed)"}`);
function compareArea(a, b, sidebarOnly) {
  if (!b) return [{ rows: [{ what: "area", blender: a.ui_type, bylonder: null }], same: 0, all: 1 }];
  const regionsOf = (area) => Object.fromEntries(area.regions.map((region) => [region.type, region]));
  if (sidebarOnly) return a.ui_type === "PROPERTIES" ? [] : [compareNames("sidebar tab", a.tabs, b.tabs), compareNames("active tab", [a.tab].filter(Boolean), [b.tab].filter(Boolean)), compareNames("sidebar panel", names(a.panels.UI ?? []), names(b.panels.UI))];
  const ra = regionsOf(a), rb = regionsOf(b), sized = ["HEADER", "TOOL_HEADER", "UI", "FOOTER", "NAVIGATION_BAR", "CHANNELS", "ASSET_SHELF"].filter((type) => ra[type] && rb[type]);
  const besidesMain = (regions) => Object.keys(regions).filter((type) => type !== "WINDOW").sort();
  const thickness = ({ rect: [, , w, h] }) => Math.min(w, h);
  return [
    compareValues("area", place(a.rect), place(b.rect)),
    compareNames("region", besidesMain(ra), besidesMain(rb)),
    compareValues("region size", Object.fromEntries(sized.map((type) => [type, thickness(ra[type])])), Object.fromEntries(sized.map((type) => [type, Math.abs(thickness(ra[type]) - thickness(rb[type])) <= 1 ? thickness(ra[type]) : thickness(rb[type])]))),
    ...["HEADER", "TOOL_HEADER", "FOOTER"].map((type) => compareNames(type.toLowerCase().replace("_", " "), a.headers[type], identified(a.headers[type], a.labels, b.headers[type]))),
    compareNames("tool", a.tools, b.tools),
    ...(a.ui_type === "PROPERTIES" ? [compareNames("tab", a.tabs, b.tabs), compareNames("active tab", [a.tab], [b.tab]), compareNames("panel", names(a.panels.WINDOW ?? []), names(b.panels.WINDOW))] : []),
    ...(b.settings ? [compareValues("setting", a.settings, b.settings)] : []),
  ];
}
const joined = (parts) => ({ rows: parts.flatMap(({ rows }) => rows), same: parts.reduce((n, part) => n + part.same, 0), all: parts.reduce((n, part) => n + part.all, 0) });

// A summary's values by path, into its structs and the lists that hold structs.
const isStruct = (value) => !!value && typeof value === "object" && (!Array.isArray(value) || value.some((each) => isStruct(each)));
const flat = (value, path = "") => (isStruct(value) ? Object.assign({}, ...Object.entries(value).map(([key, each]) => flat(each, path ? `${path} > ${key}` : key))) : { [path]: value });
// What each step did otherwise: the numbers it changed on a side that differ after it, but for those both changed to
// values already told (an undo that brings a difference back). A step that failed on a side is one row.
function compareSteps(steps, blender, bylonder) {
  const told = new Set();
  let before = [{}, {}];
  const rowsOf = (a, b) => {
    const now = [a, b].map((side, i) => (side?.summary ? flat(side.summary) : before[i])), changed = (name) => now.filter((values, i) => !same(values[name], before[i][name])).length;
    const rows = compareValues("", ...now).rows.map(({ what, ...row }) => ({ what: what.trim(), ...row }))
      .filter((row) => changed(row.what) && !(changed(row.what) === 2 && told.has(JSON.stringify(row))));
    before = now;
    rows.forEach((row) => told.add(JSON.stringify(row)));
    return a?.summary && b?.summary ? rows : [{ what: "the step", blender: a?.error ?? "ran", bylonder: b?.error ?? "ran" }];
  };
  const start = rowsOf(blender.start, bylonder.start);
  return { start, steps: steps.map((step, i) => ({ name: step.name, in: step.in, rows: rowsOf(blender.steps[i], bylonder.steps[i]) })) };
}

const percent = (share) => `${(share * 100).toFixed(1)}%`;
const share = (regions, key) => { const all = regions.reduce((n, { pixels }) => n + pixels, 0); return all ? regions.reduce((n, region) => n + region[key] * region.pixels, 0) / all : 0; };
const shares = (regions) => Object.fromEntries(["differ", "real", "shade"].map((key) => [key, share(regions, key)]));

async function reportWorkspace(page, dir, { id, name, steps }) {
  const blender = read(join(dir, "blender.json")), bylonder = read(join(dir, "bylonder.json"));
  const start = await look(page, dir, "start", blender.start, bylonder.start);
  const open = await look(page, dir, "sidebars", blender.sidebars, bylonder.sidebars, (type) => type === "UI");
  const behavior = compareSteps(steps, blender, bylonder);
  const top = bars(blender.start).length, { pairs, extra } = pairAreas(blender.start.areas, bylonder.start.areas), sidebars = pairAreas(blender.sidebars.areas, bylonder.sidebars.areas).pairs;
  const order = (kind) => blender.start.areas.filter(({ ui_type }) => ui_type === kind).sort((a, b) => b.rect[2] * b.rect[3] - a.rect[2] * a.rect[3]);
  const panes = start.map(({ rect, regions }, i) => {
    const [a, b] = pairs[i - top] ?? [], hadSidebar = regions.some(({ type }) => type === "UI");
    const all = [...regions, ...(a && !hadSidebar ? open[i].regions : [])], main = all.filter(({ babylon }) => babylon), own = all.filter(({ babylon }) => !babylon);
    const mine = a ? behavior.steps.filter((step) => { const [type, index = 0] = step.in.split(" "); return type === a.ui_type && order(type)[index] === a; }) : [];
    return {
      pane: a?.ui_type ?? bars(blender.start)[i].ui_type, rect, shown: !a || !!b, regions: all,
      look: { ui: shares(own), ...(main.length && { main: shares(main) }) },
      data: a ? joined([...compareArea(a, b), ...compareArea(...sidebars[i - top], true)]) : joined(i ? [] : [compareNames("top bar", blender.start.topbar, bylonder.start.topbar)]),
      steps: { same: mine.filter(({ rows }) => !rows.length).length, all: mine.length },
    };
  });
  const barNames = (screen) => bars(screen).map(({ ui_type }) => ui_type);
  const screen = joined([compareNames("window bar", barNames(blender.start), barNames(bylonder.start)), compareValues("screen", { workspace: blender.start.workspace, mode: blender.start.mode }, { workspace: bylonder.start.workspace, mode: bylonder.start.mode }), compareNames("area", [], extra.map(({ ui_type }) => ui_type))]);
  const result = { id, name, screen, panes, behavior, errors: bylonder.errors };
  await sheet(page, dir, result, steps);
  return result;
}

const shadeText = ({ shade }) => (shade >= 0.001 ? `, ${percent(shade)} shade` : "");
const movedText = (regions) => regions.filter(({ moved }) => moved).map(({ type, moved }) => `, ${type.toLowerCase()} off by ${moved.join(" ")} px`).join("");
const lookText = ({ look: { ui, main }, regions }) => `${percent(ui.real)} (${percent(ui.differ - ui.real)} edges${shadeText(ui)})${main ? `, Babylon's main ${percent(main.real)}${shadeText(main)}` : ""}${movedText(regions)}`;
export const tableRows = (reports) => reports.flatMap(({ name, panes }) => panes.map((pane) => ({
  workspace: name, pane: pane.pane, look: pane.shown ? lookText(pane) : "not shown", data: `${pane.data.same}/${pane.data.all}`, behavior: pane.steps.all ? `${pane.steps.same}/${pane.steps.all}` : "", worst: worst(pane),
}))).sort((a, b) => b.worst - a.worst);
// How far a pane is from Blender's, its worst of the three.
const worst = ({ shown, look, data, steps }) => (shown ? Math.max(look.ui.real, look.ui.shade, look.main?.real ?? 0, look.main?.shade ?? 0, data.all ? 1 - data.same / data.all : 0, steps.all ? 1 - steps.same / steps.all : 0) : 1);

const show = (value) => { const text = typeof value === "string" ? value : JSON.stringify(value); return text?.length > 70 ? `${text.slice(0, 70)}...` : text ?? "none"; };
async function sheet(page, dir, { name, panes, behavior, screen, errors }, steps) {
  const png = (file) => (existsSync(join(dir, `${file}.png`)) ? readFileSync(join(dir, `${file}.png`)) : null);
  const three = (state, label) => ({ height: 500, items: [{ png: png(`blender-${state}`), label: `Blender, ${label}` }, { png: png(`bylonder-${state}`), label: `Bylonder, ${label}` },
    { png: png(`diff-${state}`), label: "Pane over pane: pink differs, yellow is an edge drawn otherwise, blue another shade" }] });
  const pairs = steps.map((step, i) => [{ png: png(`blender-${i}`), label: `${i + 1}. ${step.name}: Blender` }, { png: png(`bylonder-${i}`), label: behavior.steps[i].rows.length ? `Bylonder: ${behavior.steps[i].rows.length} numbers differ` : "Bylonder: same" }]);
  const rows = [
    { text: [name] }, three("start", "as it opens"), three("sidebars", "sidebars open"),
    { text: [...panes.toSorted((a, b) => worst(b) - worst(a)).map((pane) => `${pane.pane}: look ${pane.shown ? lookText(pane) : "not shown"} [${pane.regions.map(({ type, real }) => `${type.toLowerCase()} ${percent(real)}`).join(", ")}]; data ${pane.data.same}/${pane.data.all}; steps ${pane.steps.same}/${pane.steps.all}`),
      ...screen.rows.map(({ what, blender, bylonder }) => `${what}: Blender ${show(blender)}, Bylonder ${show(bylonder)}`), ...errors.map((error) => `Page error: ${error.split("\n")[0]}`)] },
    ...Array.from({ length: Math.ceil(pairs.length / 3) }, (_, i) => ({ height: 240, items: pairs.slice(i * 3, i * 3 + 3).flat() })),
    { text: behavior.steps.flatMap(({ name: step, rows: differ }, i) => differ.slice(0, 4).map(({ what, blender, bylonder }) => `${i + 1}. ${step}: ${what}: Blender ${show(blender)}, Bylonder ${show(bylonder)}`)) },
  ];
  writeFileSync(join(dir, "sheet.jpg"), await contactSheet(page, 2560, rows));
}

// Compares the workspaces: Blender's side captured by runBlender(plan file) where it is missing or `recapture` asks, Bylonder's
// always, unless `captured` keeps the last. Adds them to report.json in `out`, which keeps the others' results.
export async function compareWorkspaces({ out, workspaces, runBlender, recapture, captured, browser, url, options }) {
  const missing = workspaces.filter(({ id }) => recapture || !existsSync(join(out, id, "blender.json")));
  mkdirSync(out, { recursive: true });
  if (missing.length) {
    write(join(out, "plan.json"), blenderPlan(missing));
    await runBlender(join(out, "plan.json"), missing.length);
  }
  if (!browser) return [];
  const path = join(out, "report.json"), all = existsSync(path) ? read(path).workspaces : {}, page = await (await browser()).newPage();
  for (const workspace of workspaces) {
    const dir = join(out, workspace.id), started = Date.now();
    const log = (what) => console.log(`${workspace.id}: ${what} (${Math.round((Date.now() - started) / 1000)} s)`);
    try {
      if (!captured) await captureBylonder({ browser: await browser(), url: await url(), dir, workspace, blender: read(join(dir, "blender.json")), options, log });
      all[workspace.id] = await reportWorkspace(page, dir, workspace);
      write(path, { differ: `channels off by more than ${DIFFERENT} in sum`, edge: `such a pixel whose color each picture has within 1 pixel, ${EDGE} to spare per channel`, shade: `off by more than ${SHADE} in sum where neither has an edge`, workspaces: all });
      log("compared");
    } catch (error) {
      log(`failed: ${error.stack}`);
      process.exitCode = 1;
    }
  }
  return Object.values(all);
}
