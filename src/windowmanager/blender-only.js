// Blender Only: the interface as Blender lays it out, without what Bylonder adds to it. Additions are hidden by what
// registers them, not by the features: appendMenu's entries and registerOperator's `bylonder.*` (wm-operators.js), a
// class registerClass gets from Bylonder (python/bpy_rna.js), EDITOR_ADDITIONS (editors/screen/editors.js) and OWN_SCREENS
// (file-screen.js), addonPanels, and in the page what is marked `data-bylonder` or has the Bylonder icon (theme.css). What
// a hidden feature made stays in the file.
// The setting is Bylonder's preference `blender_only` (workspace/preferences.js), kept for the page in the browser's
// storage, as the page starts before the Preferences are read. The address chooses for one visit without changing the
// setting: #ui=blender or #ui=bylonder, beside other parts of it (#example=chess&ui=blender).
const KEY = 'bylonder-blender-only', CHOICES = { blender: true, bylonder: false };

// The app's window, whose address it is; this window is the scene's inside it or that one itself.
const app = () => { try { return globalThis.top?.location?.hash === undefined ? null : globalThis.top; } catch { return null; } };
/** An address's hash in two, each '' or with its #: this choice, and the `rest`, which is others' to read. */
export function splitHash(hash) {
  const isChoice = (part) => part.startsWith('ui='), parts = hash.slice(1).split('&').filter(Boolean);
  const joined = (list) => (list.length ? `#${list.join('&')}` : '');
  return { choice: joined(parts.filter(isChoice)), rest: joined(parts.filter((part) => !isChoice(part))) };
}
/** The address's choice, true or false, or undefined where it makes none. */
export const addressed = (hash = app()?.location.hash ?? '') => CHOICES[splitHash(hash).choice.slice('#ui='.length)];

const kept = () => { try { return globalThis.localStorage?.getItem(KEY) === '1'; } catch { return false; } };
let on = addressed() ?? kept();
const listeners = new Set();
export const blenderOnly = () => on;
export const onBlenderOnly = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

const mark = () => globalThis.document?.documentElement?.classList.toggle('bl-blender-only', on);
mark();
function set(value) {
  if (on === value) return;
  on = value;
  mark();
  listeners.forEach((fn) => fn(on));
}
/** What another window of the app shows: the page follows the scene's, a scene kept loaded the page's. */
export const showBlenderOnly = set;

// The address's choice stands over the preference until the user makes another.
let preference;
export function leaveAddress() {
  const page = app();
  if (page && addressed() !== undefined) page.history.replaceState(page.history.state, '', page.location.pathname + page.location.search + splitHash(page.location.hash).rest);
}
/** The preference, on each change of the Preferences. */
export function followPreference(value) {
  if (preference !== undefined && preference !== value) leaveAddress();
  preference = value;
  try { globalThis.localStorage?.setItem(KEY, value ? '1' : '0'); } catch { /* Storage blocked. */ }
  followAddress();
}
/** The address, once it changed. */
export const followAddress = () => set(addressed() ?? preference ?? kept());
/** `fn` with every addition shown, for lists of all there is, made once. */
export function withAdditions(fn) {
  const before = on;
  on = false;
  try { return fn(); } finally { on = before; }
}
