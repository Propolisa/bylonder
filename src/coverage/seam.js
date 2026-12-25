// What this window runs in the place of Blender's own, or adds to it, as rows by `what|id|space` (seam.json, which
// scripts/coverage.mjs --seam saves): { kind: 'override' or 'addition', reason, stays, replaced }. In Blender Only
// (windowmanager/blender-only.js) an addition stays only for the reason it gives (`stays`), and an editor that takes the
// place of Blender's (`replaced`) gives it back; the rows are then those of what shows.
import { EDITOR_ADDITIONS, EDITOR_OVERRIDES } from '../editors/screen/editors.js';
import { addedClasses } from '../python/bpy_rna.js';
import { blenderOnly } from '../windowmanager/blender-only.js';
import { describeOperators, menuAdditions } from '../windowmanager/wm-operators.js';

export function seam() {
  const rows = {}, additions = Object.values(EDITOR_ADDITIONS), added = new Set(addedClasses.map(({ id }) => id));
  for (const { id, kind } of addedClasses) rows[`${kind === 'Operator' ? 'operator' : 'type'}|${id}|`] = { kind: 'addition' };
  for (const { id, space, by, kind, reason, stays } of describeOperators()) if (by === 'bylonder') rows[`operator|${id}|${space ?? ''}`] = { kind, reason, stays };
  for (const [id, { by, reason }] of Object.entries(EDITOR_OVERRIDES)) if (by === 'bylonder') rows[`editor|${id}|`] = { kind: added.has(id) ? 'addition' : 'override', reason, ...(additions.some(({ uiType }) => uiType === id) && { replaced: true }) };
  for (const { item, reason } of additions) rows[`editor|${item}|`] = { kind: 'addition', reason };
  for (const { idname, side, stays } of menuAdditions) rows[`menu|${idname}|${side}`] = { kind: 'addition', stays };
  const shown = ([, { kind, stays, replaced }]) => !blenderOnly() || (kind === 'addition' ? stays : !replaced);
  return Object.fromEntries(Object.entries(rows).filter(shown).sort(([a], [b]) => (a < b ? -1 : 1)));
}
