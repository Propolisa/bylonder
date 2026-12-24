// What of Blender's interface web.json names: settings (`Struct.property`), places (a menu's, panel's or operator's id) and
// keys, a name ending in * standing for all that start with the rest. `not-on-web`: it means nothing in a browser;
// `not-yet`: Bylonder keeps it but does not act on it. Operators' own are rows of windowmanager/operator-policy.json.
import table from './web.json' with { type: 'json' };

/** A lookup in such a table: the row of an id, { status, reason }, or undefined. */
export function webRows(rows = table) {
  const prefixes = Object.keys(rows).filter((id) => id.endsWith('*'));
  return (id) => rows[id] ?? rows[prefixes.find((prefix) => id.startsWith(prefix.slice(0, -1)))];
}
export const webRow = webRows();

// The Preferences editor greys its own settings, with their reasons (space_userpref/support.js).
const GREYED = /^(Preferences|StudioLight)/;
/** Why `struct.property`, drawn inactive, does nothing in Bylonder yet, or undefined where it works. */
export const unavailable = (struct, property) => (GREYED.test(struct) ? undefined : webRow(`${struct}.${property}`)?.reason);
