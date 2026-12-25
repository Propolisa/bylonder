// Which code runs an operator, by idname: Bylonder's entry for the context area's space, else Bylonder's for every space,
// else Blender's own (blender-operators.js), which only a row of operator-policy.json, or a failure this session, withholds.
// Operators Blender lacks (Bylonder's project and code features) are registered as `bylonder.*` and become Blender's
// operator types (python/bpy_interface.js), and appendMenu adds them to Blender's menus, as add-ons extend Blender.
import { operatorKeys, setProperties } from './input/keymap.js';
import { blenderKeys } from './keyconfig.js';
import { blenderOnly } from './blender-only.js';
import rnaOperators from '../makesrna/rna-operators.json' with { type: 'json' };
import policy from './operator-policy.json' with { type: 'json' };

const operators = new Map(), spaceOperators = new Map();
// Who is told of each registration (bpy_interface.js, which makes Blender's types of Bylonder's operators).
const registrations = new Set(), unregistrations = new Set();
export const onRegister = (fn) => { registrations.add(fn); for (const [idname, operator] of [operators, ...spaceOperators.values()].flatMap((m) => [...m])) fn(idname, operator); };
export const onUnregister = (fn) => unregistrations.add(fn);
// Counts what changes who runs an operator (a registration, one withheld), for what is kept by it.
let revision = 0;
export const operatorsRevision = () => revision;

// An operator: run(props, event, context), optionally poll(props, event) (the event when a key or click ran it), keys(props) for its shortcut when no keymap binds it, supports(props) when Bylonder runs it
// with some properties only and enumItems(prop) for its enum properties' items where they differ from Blender's
// (src/makesrna/rna-operators.json), as [identifier, name, description, icon]. One with `unavailable` (the reason) never
// polls: Blender's menus show it greyed out. One with
// when() is Bylonder's only while that is true (a session of its own), Blender's otherwise. `reason` says why Bylonder has
// its own where operator-policy.json does not (describeOperators), `description` is the tooltip of one Blender has not, and `stays` why Blender Only still shows it (appendMenu); `blender: true` marks one that runs Blender's code, which Blender's window runs too. One registered for a space type
// ('GRAPH_EDITOR') runs when the context area is of that space, as Blender's operators act on the context area's space
// (transform in a Graph Editor moves keys); elsewhere the operator registered without one runs.
export function registerOperator(idname, operator, space = null) {
  if (space) (spaceOperators.get(space) ?? spaceOperators.set(space, new Map()).get(space)).set(idname, operator);
  else operators.set(idname, operator);
  revision++;
  registrations.forEach((fn) => fn(idname, operator));
}

// `reason`: the one of those that give none.
export function registerOperators(table, space = null, reason) {
  for (const [idname, operator] of Object.entries(table)) registerOperator(idname, reason && !operator.reason ? { ...operator, reason } : operator, space);
}
// Bylonder's registration of an operator gone, so Blender's own runs (one an add-on registered since).
export const unregisterOperator = (idname) => { operators.delete(idname); revision++; unregistrations.forEach((fn) => fn(idname)); };

// The space type operators run in: the context area's; without one, or where the area is a 3D View itself, the 3D View's.
export const spaceOf = (area) => (typeof area?.space === 'string' ? area.space : 'VIEW_3D');
const contextSpace = () => spaceOf(area);
const now = (operator) => ((operator?.when?.() ?? true) ? operator : undefined);
const registeredFor = (idname, space) => now(spaceOperators.get(space)?.get(idname)) ?? now(operators.get(idname));
// The registration that takes a call's properties: a space's that does not leaves it to the one for every space.
const registeredWith = (idname, space, props) => {
  const own = now(spaceOperators.get(space)?.get(idname)), other = now(operators.get(idname));
  return own && supports(own, props) ? own : other ?? own;
};
// What `when` tells changed.
export const ownershipChanged = () => { revision++; };

// Blender's own operators, set once by blender-operators.js: operator(idname), an operator as registered ones are or null
// where the module has none, and names(), every idname the module has.
let blender = { operator: () => null, names: () => [] };
export const setDefaultOperator = (operator, names) => { blender = { operator, names }; };

// What withholds Blender's own operator in a space: { status, reason }, from the policy or a failure this session, or
// undefined. `page`: the page must own it, so Blender's never runs behind it; `crash`, `missing`: the module cannot run it;
// `web`: it means nothing in a browser.
const failed = new Map();
const withheld = (idname, space) => failed.get(idname) ?? (!policy[idname]?.spaces || policy[idname].spaces.includes(space) ? policy[idname] : undefined);
export const defaultOperator = (idname, space = contextSpace()) => (withheld(idname, space) ? null : blender.operator(idname));

// The failures of Blender's operators this session: { id, space, kind, message }, kind 'gap' (a function the module
// lacks), 'trap' (its code stopped) or 'error' (a script's). One that failed in the module is withheld from then on.
// operatorFailed records one once; whether it was new.
export const operatorFailures = [];
export function operatorFailed(id, error, space = contextSpace()) {
  const kind = error instanceof WebAssembly.RuntimeError ? 'trap' : /is not in this WebAssembly module$/.test(error.message) ? 'gap' : 'error';
  const message = String(error.message ?? error);
  if (kind === 'trap') error.recovered = id ?? '';
  if (operatorFailures.some((known) => known.id === id && known.space === space && known.message === message)) return false;
  operatorFailures.push({ id, space, kind, message });
  if (!id || kind === 'error') return true;
  failed.set(id, { status: kind === 'trap' ? 'crash' : 'missing', reason: `Failed in this session: ${error.message}` });
  revision++;
  return true;
}

const supports = (operator, props) => !operator.unavailable && (operator.supports?.(props) ?? true);
const takes = (operator, props, event) => supports(operator, props) && (operator.poll?.(props, event) ?? true);
// The operator that takes a call: Bylonder's where it supports the properties and polls (object.mode_set into a mesh's
// Edit Mode), else Blender's own where that polls (an armature's Pose Mode), else null. One registered for the space that
// does not poll means no: it asked in the event's region, where Blender's would run in the area's main one.
function operatorFor(idname, props = {}, event) {
  const space = contextSpace(), own = registeredWith(idname, space, props);
  if (own && takes(own, props, event)) return own;
  const refused = own && (own.blender || own.unavailable || (spaceOperators.get(space)?.get(idname) === own && supports(own, props)));
  const next = refused ? null : defaultOperator(idname);
  return next && takes(next, props, event) ? next : null;
}
// Why an operator cannot run here, shown with it greyed out in Blender's menus, or undefined.
export function unavailableReason(idname) {
  const space = contextSpace(), own = registeredFor(idname, space);
  return own ? own.unavailable : withheld(idname, space)?.reason;
}
// Whether an operator runs here, Bylonder's way or as Blender's own.
export const runsOperator = (idname) => !!(registeredFor(idname, contextSpace()) ?? defaultOperator(idname));
// Whether Bylonder runs an operator its own way, not Blender's code (`blender: true`).
export const ownsOperator = (idname, space = contextSpace()) => { const own = registeredFor(idname, space); return !!own && !own.blender; };
// For Blender's window in a space: whether it runs an operator, else whether the page takes the event of a keymap item
// of it (a button's when a button is hovered); the event goes on to Blender's next handler when neither does.
export const windowRuns = (idname, space) => !ownsOperator(idname, space) && !withheld(idname, space);
export const pageTakes = (idname, space) => withheld(idname, space)?.status === 'page' || (ownsOperator(idname, space) && (registeredFor(idname, space).supports?.({}) ?? true));

// Who is told of each finished operator (wm-reports.js, in the realm that runs Blender).
const finishedListeners = new Set();
export const onOperatorFinished = (fn) => finishedListeners.add(fn);
const finished = (idname, props, result) => {
  if ((result ?? 'FINISHED') === 'FINISHED') finishedListeners.forEach((fn) => fn(idname, props));
  return result;
};
export function runOperator(idname, props = {}, context) {
  const operator = operatorFor(idname, props) ?? registeredWith(idname, contextSpace(), props) ?? defaultOperator(idname);
  if (!operator) throw new Error(`${idname} does not run here: ${unavailableReason(idname) ?? 'Blender\'s module does not have it'}`);
  return finished(idname, props, operator.run(props, undefined, context));
}
// Whether an operator can run now with those properties (WM_operator_poll).
export const pollOperator = (idname, props = {}) => !!operatorFor(idname, props);

// Every operator as rows, for the Blender Coverage view: { id, space (null: every other space), by: 'blender' or
// 'bylonder', kind, status, reason, stays (appendMenu's) }. kind: 'default' (Blender's own runs), 'withheld' (it does not, with the status and
// reason), 'override' (Bylonder's runs in its place) or 'addition' (Blender has none).
export function describeOperators() {
  const names = new Set(blender.names()), rows = [];
  const own = (id, space, operator) => rows.push(operator.unavailable ? { id, space, by: 'blender', kind: 'withheld', status: 'missing', reason: operator.unavailable }
    : { id, space, by: operator.blender ? 'blender' : 'bylonder', kind: operator.blender ? 'default' : names.has(id) ? 'override' : 'addition', reason: operator.reason ?? policy[id]?.reason, stays: operator.stays });
  for (const [id, operator] of operators) own(id, null, operator);
  for (const [space, table] of spaceOperators) for (const [id, operator] of table) own(id, space, operator);
  for (const id of names) {
    if (operators.has(id)) continue;
    const { spaces, status, reason } = failed.get(id) ?? policy[id] ?? {};
    if (!status || spaces) rows.push({ id, space: null, by: 'blender', kind: 'default' });
    if (status) for (const space of spaces ?? [null]) if (!spaceOperators.get(space)?.has(id)) rows.push({ id, space, by: 'blender', kind: 'withheld', status, reason });
  }
  return rows;
}

// Runs an operator from an event (a keymap item's) when Bylonder runs it with these properties and it polls. Returns
// false when it did not run, else what run returned, as Blender's operators do: 'FINISHED' (or nothing),
// 'CANCELLED' or 'PASS_THROUGH', after which the event goes on to the next handler. run and poll get the event too.
// An operator with `confirm: { title, button }` asks first, as WM_operator_confirm_ex does, unless its confirm property
// (default from Blender's RNA) is off.
export function invokeOperator(idname, props, event, context) {
  const operator = operatorFor(idname, props, event);
  if (!operator) return false;
  const confirm = operator.confirm && (props.confirm ?? rnaOperators[idname]?.properties.confirm?.default ?? true);
  if (!confirm) return finished(idname, props, operator.run(props, event, context)) ?? 'FINISHED';
  import('../editors/interface/menu.js').then(({ openMenu }) =>
    openMenu([{ label: operator.confirm.button, run: () => finished(idname, props, operator.run(props, event)) }], event, operator.confirm.title));
  return 'FINISHED';
}

// The area an event is handled in, Blender's context area: an editor sets it while its keymaps run, so operators act
// on that editor. An area is { space: its Blender space type, inContext(fn(C)): fn with Blender's context in it, ui: what its
// menus and popups draw and run with (block-view.js), menu(idname): the opener of a menu it draws itself, ... }.
let area = null;
export function inArea(handled, run) {
  const outer = area;
  area = handled;
  try {
    return run();
  } finally {
    area = outer;
  }
}
export const contextArea = () => area;

// Menu.append and Menu.prepend: draw(self, context), drawing into self.layout; given to Blender's menu types once
// Blender's Python has loaded (extendMenus, bpy_interface.js).
let extend = null;
const pending = [];
// The menus Bylonder adds entries to, for the Blender Coverage view: { idname, side, stays }.
export const menuAdditions = [];
// Blender Only (blender-only.js) leaves an addition's entries out, unless it `stays` (the reason). `addition: false`:
// entries Blender's own menu would have there.
const add = (idname, side, draw, { addition = true, stays } = {}) => {
  if (addition) menuAdditions.push({ idname, side, stays });
  const safe = (self, context) => {
    if (addition && !stays && blenderOnly()) return;
    draw(new Proxy(self, { get: (target, key) => (key === 'layout' ? iconFallback(target.layout) : target[key]) }), context);
  };
  return extend ? extend(idname, side, safe) : pending.push([idname, side, safe]);
};
export const appendMenu = (idname, draw, options) => add(idname, 'append', draw, options);
export const prependMenu = (idname, draw, options) => add(idname, 'prepend', draw, options);

// A layout whose calls with an icon Blender does not know draw without it, so one entry never hides those after it;
// development warns once per icon.
const warnedIcons = new Set();
export function iconFallback(layout) {
  return new Proxy(layout, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function') return value;
      return (...list) => {
        try {
          return value.apply(target, list);
        } catch (error) {
          const { icon, ...rest } = list.at(-1) ?? {};
          if (!icon) throw error;
          if (import.meta.env?.DEV && !warnedIcons.has(icon)) { warnedIcons.add(icon); console.warn(`Unknown icon ${icon} in a menu entry, drawn without it:`, error); }
          return value.apply(target, [...list.slice(0, -1), rest]);
        }
      };
    },
  });
}
export function extendMenus(fn) {
  extend = fn;
  pending.splice(0).forEach((args) => fn(...args));
}

// An operator button's tooltip from its properties, as a Python operator's description(context, properties) gives
// one (the user count's objects): `tip(properties)` by idname.
const tips = new Map();
export const registerOperatorTip = (idname, tip) => tips.set(idname, tip);
export const operatorTip = (idname, properties = {}) => tips.get(idname)?.(properties);

// Edit Source (ui.editsource, in a button's context menu with Preferences > Interface > Developer Extras): Blender opens
// the C or Python source that drew the button; Bylonder opens what it has a source for (game code), by its handlers,
// each `(button) => opened` for a layout tree's button.
const sources = [];
export const registerEditSource = (handler) => sources.push(handler);
export const editSource = (button) => sources.some((handler) => handler(button));

// Transforms and the macros that end in one, whose modal steps move elements without changing topology or selection.
export const moves = (idname) => /^transform\.|_(move|slide|shrink_fatten)$/.test(idname ?? '');

// Python keyword arguments for a layout call from JS, as Transcrypt passes them.
export const kw = (keywords) => ({ ...keywords, __kwargtrans__: null });

// An operator's own keys(props) as a binding of the properties it reads: a button setting others has no shortcut.
function ownKeys(operator, props) {
  if (!operator?.keys) return undefined;
  const read = new Set(), keys = operator.keys(new Proxy(props, { get: (target, name) => (read.add(name), target[name]) }));
  return Object.keys(props).every((name) => read.has(name)) ? keys : undefined;
}

// What an editor's menus and buttons ask of the operators, and the Blender keymaps whose shortcuts they show where
// Bylonder binds none (keymaps() giving their names, in the order Blender's handlers run).
export const menuUI = ({ keymaps = () => ['Window', 'Screen'] } = {}) => ({
  // An entry that invokes its operator (an invoke call context, event.invoke) has its popups open.
  run: (idname, props, event) => (event?.invoke ? invokeOperator(idname, props, event) : runOperator(idname, props)),
  // An operator button's shortcut, as Blender's buttons find it: a binding whose properties are the ones the button sets.
  keys: (idname, props) => ownKeys(registeredFor(idname, contextSpace()), setProperties(idname, props)) ?? operatorKeys(idname, props) ?? blenderKeys(keymaps(), idname, props, true),
  enumItems: (idname, prop) => registeredFor(idname, contextSpace())?.enumItems?.(prop) ?? defaultOperator(idname)?.enumItems?.(prop) ?? rnaOperators[idname]?.properties[prop]?.items ?? [],
});
