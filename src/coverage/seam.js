// What this window runs in the place of Blender's own, or adds to it, as rows by `what|id|space` (seam.json, which
// scripts/coverage.mjs --seam saves): { kind: 'override' or 'addition', reason }.
import { EDITOR_OVERRIDES } from '../editors/screen/editors.js';
import { registered } from '../python/bpy_interface.js';
import { describeOperators, menuAdditions } from '../windowmanager/wm-operators.js';

export function seam() {
  const rows = {};
  for (const { id, space, by, kind, reason } of describeOperators()) if (by === 'bylonder') rows[`operator|${id}|${space ?? ''}`] = { kind, reason };
  for (const [id, { by, reason }] of Object.entries(EDITOR_OVERRIDES)) if (by === 'bylonder') rows[`editor|${id}|`] = { kind: 'override', reason };
  for (const { idname, side } of menuAdditions) rows[`menu|${idname}|${side}`] = { kind: 'addition' };
  for (const id of Object.keys(registered)) if (/bylonder|_babylon$/i.test(id) && !id.includes('.')) rows[`type|${id}|`] = { kind: 'addition' };
  return Object.fromEntries(Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : 1)));
}
