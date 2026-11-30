// A screen as a .blend keeps it (main-api.cc main_file_workspaces: each area's vertex rectangle [x1, y1, x2, y2] from
// the bottom left, its Area.ui_type and regions) as the dock's area tree. Blender's areas tile the screen, so each split
// is an edge that every area of it lies on one side of; sizes are the vertex distances, as runtime.js shares them.
const share = (a, b) => [100 * a / (a + b), 100 * b / (a + b)];

// The cut of rectangles along an axis (0: x, 1: y): an edge no rectangle crosses, else the one fewest cross.
function cutOf(rects, axis) {
  const low = Math.min(...rects.map((r) => r[axis])), high = Math.max(...rects.map((r) => r[axis + 2]));
  const crossing = (at) => rects.filter((r) => r[axis] < at && r[axis + 2] > at).length;
  const edges = [...new Set(rects.map((r) => r[axis + 2]))].filter((at) => at < high);
  return edges.map((at) => ({ axis, at, low, high, crossed: crossing(at) })).sort((a, b) => a.crossed - b.crossed)[0];
}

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
    sizes[id] = cut.axis === 0 ? share(cut.at - cut.low, cut.high - cut.at) : share(cut.high - cut.at, cut.at - cut.low);
    const children = cut.axis === 0 ? [low, high] : [high, low];
    return { id, children: children.map(build) };
  };
  return { tree: build(areas.map((_, slot) => slot)), sizes, horizontal };
}

// A file workspace's screen name, by its layout so another file's screen of the same name keeps its own edits.
export function fileScreenName(name, areas) {
  let hash = 5381;
  for (const c of JSON.stringify(areas)) hash = (hash * 33 + c.charCodeAt(0)) >>> 0;
  return `file:${name}:${hash.toString(36)}`;
}
