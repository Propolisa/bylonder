import { webRows } from './unavailable.js';

// Bylonder against Blender's interface, from layers of data that never overwrite each other (docs/blender-coverage.md):
//   surface    blender-surface.json: what Blender shows, from Blender itself (tools/blender-reference/surface.py)
//   module     module.json: where Blender's module, drawing the same places, differs (scripts/coverage.mjs)
//   observed   observed.json: what each operator did when it was tried in each state (scripts/coverage.mjs --sweep)
//   policy     windowmanager/operator-policy.json: the operators of Blender's that the page withholds, and why
//   web        web.json: what means nothing in a browser
//   seam       seam.json: what Bylonder runs in Blender's place or adds (scripts/coverage.mjs --seam)
// Menus, panels, operators and key bindings count one each; areas, modes, groups and keymaps only contain them.
export const STATUS = {
  ran: { label: 'Ran', about: "Blender's code ran there when it was tried" },
  available: { label: 'Available', about: 'in Blender\'s module, and nothing withholds it' },
  withheld: { label: 'Withheld', about: 'the page keeps it for itself' },
  fails: { label: 'Fails', about: 'Blender\'s code stops, or needs code its module does not have' },
  absent: { label: 'Absent', about: 'not in Blender\'s module' },
  web: { label: 'Not relevant on the web', about: 'left out of the total' },
};
export const works = (status) => status === 'ran' || status === 'available';
const COUNTED = new Set(['menu', 'panel', 'op', 'key']);
const CONTAINERS = new Set(['menu', 'panel', 'keymap']);
// The space type of each editor (Area.ui_type) that is not named as its space.
const SPACE_OF = { TIMELINE: 'DOPESHEET_EDITOR', DOPESHEET: 'DOPESHEET_EDITOR', FCURVES: 'GRAPH_EDITOR', DRIVERS: 'GRAPH_EDITOR', ShaderNodeTree: 'NODE_EDITOR',
  CompositorNodeTree: 'NODE_EDITOR', GeometryNodeTree: 'NODE_EDITOR', UV: 'IMAGE_EDITOR', FILES: 'FILE_BROWSER', ASSETS: 'FILE_BROWSER' };

/** The operator an id names, with or without a value (object.modifier_add:ARRAY), or undefined; some of Blender's scripts
 * name theirs as its C does (FONT_OT_text_insert_unicode). */
export const operatorOf = (id) => /^\w+\.\w+/.exec(id.replace(/^([A-Z_]+)(_OT_|\.)/, (_, prefix) => prefix.toLowerCase() + '.'))?.[0];

// The surface's nodes with what they are in: `ancestors`, `context` (the editor, or the 3D View's mode) and `key`, which
// names the place whatever its position: context|container|kind|id|keys. The same place under two menus has one key.
function located(surface) {
  const visit = (node, ancestors, context, container, path) => {
    const own = node.k === 'area' || node.k === 'mode' ? node.id : context;
    const out = { ...node, ancestors, context: own, path, key: [context, container, node.k, node.id, node.x ?? ''].join('|') };
    const inside = CONTAINERS.has(node.k) ? node.id : container;
    out.c = node.c?.map((child, i) => visit(child, [...ancestors, out], own, inside, `${path}/${i}`));
    return out;
  };
  return surface.tree.map((area, i) => visit(area, [], '', '', String(i)));
}
const flat = (nodes) => nodes.flatMap((node) => [node, ...flat(node.c ?? [])]);
/** Every place of the surface that counts. */
export const places = (surface) => flat(located(surface)).filter((node) => COUNTED.has(node.k));

// "## key" headings, then an optional "See:" line, then free text. A key is a path of ids or labels separated by " > ";
// the last segment names the node, earlier ones any of its ancestors, in order.
export function parseNotes(markdown) {
  return markdown.split(/^## /m).slice(1).map((block) => {
    const [heading, ...lines] = block.split('\n'), see = lines.find((l) => l.startsWith('See:'));
    return { path: segments(heading), see: see?.slice(4).trim(), text: lines.filter((l) => l !== see).join('\n').trim() };
  });
}
const segments = (key) => key.trim().split(/\s+>\s+/);
// As written: the note of OUTLINER is not one of every panel labelled Outliner.
const names = (node) => [node.id, node.l];
function matches(path, node) {
  if (!names(node).includes(path.at(-1))) return false;
  let i = 0;
  for (const a of node.ancestors) if (i < path.length - 1 && names(a).includes(path[i])) i++;
  return i === path.length - 1;
}

const MODIFIERS = /^(?:(?:Any|Shift|Ctrl|Alt|Oskey) )+/;
// What the page withholds of Blender's operators: `page`, it keeps them; `crash` and `missing`, they cannot run.
const POLICY = { page: 'withheld', crash: 'fails', missing: 'fails', web: 'web' };

const EVERYWHERE = 'info';

// How Blender's own code does at a place, { status, reason }: nothing here knows of Bylonder's.
function blenderStatus({ module = {}, observed = {}, policy = {}, web = {} }) {
  const webRow = webRows(web);
  const states = Object.entries(observed.states ?? {});
  // The states of a context, a whole 3D View's being all its modes'. What finished in the one without an editor's data
  // (EVERYWHERE) runs in every other.
  const statesOf = (context) => new Set(states.filter(([, of]) => of === context || of?.startsWith(context + ':') || context === 'TOPBAR').map(([state]) => state));
  const cache = new Map(), inContext = (context) => cache.get(context) ?? cache.set(context, statesOf(context)).get(context);
  return (node) => {
    const none = webRow(node.id) ?? (node.x && webRow(node.x.replace(MODIFIERS, '')));
    if (none?.status === 'not-on-web') return { status: 'web', reason: none.reason };
    const id = operatorOf(node.id), space = node.context.split(':')[0], row = id && policy[id];
    if (row?.status === 'web') return { status: 'web', reason: row.reason };
    const deviation = module[node.key];
    if (deviation) return deviation;
    if (row && (!row.spaces || row.spaces.includes(SPACE_OF[space] ?? space))) return { status: POLICY[row.status], reason: row.reason };
    const seen = id && observed.operators?.[node.k === 'op' ? node.id : id], here = inContext(node.context);
    if (!seen) return { status: 'available' };
    const message = (outcomes = {}) => Object.entries(outcomes).find(([, states]) => states.some((state) => here.has(state)))?.[0];
    const didHere = (outcome) => seen[outcome]?.some((state) => here.has(state)), did = (outcome) => didHere(outcome) || seen[outcome]?.includes(EVERYWHERE);
    const failure = message(seen.fails);
    // One that asked for input and then failed when run does not work; one that finished may still fail as an event runs it.
    if (failure && !didHere('finished')) return { status: 'fails', reason: failure };
    if (!did('finished') && !did('interactive')) return { status: 'available' };
    const differs = message(seen.differs), undoDiffers = message(seen.undoDiffers);
    const reasons = [failure && `Run another way it stops: ${failure}`, differs && `After it the page and Blender's data differ: ${differs}`,
      !differs && undoDiffers && `After its undo the page and Blender's data differ: ${undoDiffers}`].filter(Boolean);
    return { status: 'ran', reason: reasons.length ? reasons.join('. ') : undefined };
  };
}

/** How Blender's own code does at an operator the surface does not place, by its idname, wherever it was tried. */
export const operatorStatus = (layers) => { const status = blenderStatus(layers); return (id) => status({ k: 'op', id, context: 'TOPBAR', key: '' }); };

// What Bylonder runs in Blender's place, or adds, at a place: seam.json's rows, by `what|id|space`.
export const seamRows = (seam) => Object.entries(seam).map(([key, row]) => { const [what, id, space] = key.split('|'); return { what, id, space, ...row }; });
function bylonderAt(seam) {
  return (node) => {
    if (node.k === 'area') return seam[`editor|${node.id}|`];
    const id = operatorOf(node.id), area = node.context.split(':')[0];
    if (id) return seam[`operator|${id}|${SPACE_OF[area] ?? area}`] ?? seam[`operator|${id}|`];
    return seam[`menu|${node.id}|append`] ?? seam[`menu|${node.id}|prepend`];
  };
}

/** Coverage as two results that do not depend on each other. `blender`: how Blender's own code does, as the surface's
 * `tree` of nodes with their status, reason, note, counts by status and total (what is relevant on the web). `bylonder`:
 * its `overrides` and `additions`, as rows, and those of `blenderOnly` (windowmanager/blender-only.js), where only an
 * addition that `stays` shows; a node's `own` is the row that applies there. */
export function coverage({ surface, seam = {}, notes = '', ...layers }) {
  const status = blenderStatus(layers), own = bylonderAt(seam), parsed = parseNotes(notes);
  const tree = located(surface), all = flat(tree);
  for (const node of all) {
    if (COUNTED.has(node.k)) Object.assign(node, status(node));
    node.own = own(node);
    node.note = parsed.find(({ path }) => matches(path, node));
  }
  for (const { note } of all) if (note?.see) note.target ??= all.find((node) => matches(segments(note.see), node));
  const rows = seamRows(seam), of = (wanted, shown = () => true) => rows.filter((row) => row.kind === wanted && shown(row));
  return {
    blender: { version: surface.blender, tree, ...roll(tree) },
    bylonder: { overrides: of('override'), additions: of('addition'), blenderOnly: { overrides: of('override', ({ replaced }) => !replaced), additions: of('addition', ({ stays }) => stays) } },
  };
}
// Each node's counts by status over what it holds, and the total of those relevant on the web.
function roll(nodes, status) {
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, 0]));
  if (status) counts[status]++;
  for (const node of nodes) for (const [k, n] of Object.entries(Object.assign(node, roll(node.c ?? [], node.status)).counts)) counts[k] += n;
  return { counts, total: Object.entries(counts).reduce((sum, [k, n]) => sum + (k === 'web' ? 0 : n), 0) };
}
