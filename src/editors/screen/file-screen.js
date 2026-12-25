// A screen as a .blend keeps it (file-workspaces.js: each area's vertex rectangle [x1, y1, x2, y2] from the bottom left,
// its Area.ui_type and its space's settings) as the dock's area tree. Blender's areas tile the screen, so each split
// is an edge that every area of it lies on one side of; sizes are the vertex distances, as the dock shares them.
const share = (a, b) => [100 * a / (a + b), 100 * b / (a + b)];
// The least height stacked areas get, the Timeline's in Blender's Layout: a lower one (Compositing's Timeline, a header
// and a row on Blender's screen) would fold away in a smaller window (dock.js).
const LEAST = 77;
const stacked = (a, b) => (a + b < 2 * LEAST ? share(a, b) : a < LEAST ? share(LEAST, a + b - LEAST) : b < LEAST ? share(a + b - LEAST, LEAST) : share(a, b));

// The cut of rectangles along an axis (0: x, 1: y): an edge no rectangle crosses, else the one fewest cross.
function cutOf(rects, axis) {
  const low = Math.min(...rects.map((r) => r[axis])), high = Math.max(...rects.map((r) => r[axis + 2]));
  const crossing = (at) => rects.filter((r) => r[axis] < at && r[axis + 2] > at).length;
  const edges = [...new Set(rects.map((r) => r[axis + 2]))].filter((at) => at < high);
  return edges.map((at) => ({ axis, at, low, high, crossed: crossing(at) })).sort((a, b) => a.crossed - b.crossed)[0];
}

// A workspace's id, by which its screen is known.
export const workspaceId = (name) => name.toLowerCase().replaceAll(' ', '-');

// Bylonder's own screens, which Blender Only (windowmanager/blender-only.js) has no tab for. Game, for a project with game
// code: the 3D Viewport beside a large Export area, and the Outliner over the Properties editor (where Object properties >
// Behaviors is) as in Layout.
export const OWN_SCREENS = [
  { name: 'Game', areas: [
    { rect: [0, 21, 662, 1054], ui_type: 'VIEW_3D' }, { rect: [662, 21, 1577, 1054], ui_type: 'export' },
    { rect: [1577, 863, 1919, 1054], ui_type: 'OUTLINER' }, { rect: [1577, 21, 1919, 863], ui_type: 'PROPERTIES' },
  ] },
];

export function areaTree(areas) {
  const sizes = {}, horizontal = {};
  const build = (slots) => {
    if (slots.length === 1) return slots[0];
    const rects = slots.map((slot) => areas[slot].rect);
    const cut = [cutOf(rects, 0), cutOf(rects, 1)].filter(Boolean).sort((a, b) => a.crossed - b.crossed)[0];
    const before = (slot) => { const r = areas[slot].rect; return (r[cut.axis] + r[cut.axis + 2]) / 2 < cut.at; };
    const [low, high] = [slots.filter(before), slots.filter((slot) => !before(slot))];
    if (!high.length) high.push(low.pop());
    const id = 'file:' + Object.keys(sizes).length;
    // Side by side left first; stacked top first, where Blender's y grows upwards.
    horizontal[id] = cut.axis === 1;
    sizes[id] = cut.axis === 0 ? share(cut.at - cut.low, cut.high - cut.at) : stacked(cut.high - cut.at, cut.at - cut.low);
    const children = cut.axis === 0 ? [low, high] : [high, low];
    return { id, children: children.map(build) };
  };
  return { tree: build(areas.map((_, slot) => slot)), sizes, horizontal };
}

// An area as a project saved it before its whole space was kept: its regions' visibility and a 3D View's shading.
const settingsOf = ({ regions = {}, shading = {}, space }) => ({
  ...Object.fromEntries(Object.entries(regions).map(([type, shown]) => [`regions.${type}.shown`, shown])),
  ...Object.fromEntries(Object.entries(shading).map(([name, value]) => [`shading.${name}`, value])), ...space,
});

// A screen of { rect, ui_type, space } areas for the dock: each area the item editorOf(ui_type) gives its type, the largest
// of a type the item itself (its editor, which every screen shares), another an area of its own ([id, item] in `extras`).
// places: what the screen says of each area, by its id.
export function dockScreen(name, areas, items, editorOf) {
  const { tree, sizes, horizontal } = areaTree(areas);
  const size = ({ rect: [x0, y0, x1, y1] }) => (x1 - x0) * (y1 - y0), types = areas.map(({ ui_type }) => editorOf(ui_type));
  const first = (type) => types.map((each, slot) => (each === type ? slot : -1)).filter((slot) => slot >= 0).reduce((a, b) => (size(areas[b]) > size(areas[a]) ? b : a));
  const order = types.map((type, slot) => (first(type) === slot ? type : `area:${name}:${slot}`));
  const hidden = items.filter((id) => !order.includes(id));
  return {
    tree,
    extras: order.map((id, slot) => [id, types[slot]]).filter(([id, type]) => id !== type),
    places: Object.fromEntries(order.map((id, slot) => [id, { ui_type: areas[slot].ui_type, space: settingsOf(areas[slot]) }])),
    headerless: order.filter((_, slot) => settingsOf(areas[slot])['regions.HEADER.shown'] === false),
    defaults: () => ({ order: [...order, ...hidden], hidden: [...hidden], sizes: structuredClone(sizes), horizontal: { ...horizontal } }),
  };
}

// A file workspace's screen name, by its layout so another file's screen of the same name keeps its own edits.
export function fileScreenName(name, areas) {
  let hash = 5381;
  for (const c of JSON.stringify(areas)) hash = (hash * 33 + c.charCodeAt(0)) >>> 0;
  return `file:${name}:${hash.toString(36)}`;
}
