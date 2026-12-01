// Settings Blender's panels show that Bylonder keeps but does not act on yet (unavailable.json, by panel): the panels
// draw them inactive with the reason in their tooltip, and the Blender Coverage view counts their panels as partial.
import byPanel from './unavailable.json' with { type: 'json' };

const reasons = new Map(Object.values(byPanel).flatMap(Object.entries));
export const unavailablePanels = new Set(Object.keys(byPanel));
/** Why `struct.property` does nothing in Bylonder yet, or undefined where it works. */
export const unavailable = (struct, property) => reasons.get(`${struct}.${property}`);
