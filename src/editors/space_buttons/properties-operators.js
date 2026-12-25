// The Properties editor's operators (buttons_ops.cc, and the modifier panels' in object_modifier.cc), run by Blender's
// "Property Editor" keymap in the editor's context area (editor.js), and on the operator buttons its panels draw. The
// area is { properties: the editor, modifier(): the modifier panel under the pointer or the active one, ... }.
import { registerOperators, contextArea } from '../../windowmanager/wm-operators.js';

const editor = () => contextArea()?.properties;
const modifier = () => contextArea()?.modifier?.();

const SLOTS = "A slot holds Babylon's material beside Blender's", MODIFIERS = "The page evaluates a mesh's modifiers, Bylonder's own among them, off the main thread";

registerOperators({
  'buttons.start_filter': { reason: 'The page draws the search field', supports: () => !!editor(), run: () => editor().startFilter() },
});
registerOperators({
  'material.new': { supports: () => !!editor()?.materials(), run: () => editor().materials().newMaterial() },
  'object.material_slot_add': { supports: () => !!editor()?.materials(), run: () => editor().materials().add() },
  'object.material_slot_remove': { supports: () => !!editor()?.materials()?.count(), run: () => editor().materials().remove() },
  'object.material_slot_move': { supports: () => (editor()?.materials()?.count() ?? 0) > 1, run: ({ direction = 'UP' }) => editor().materials().move(direction === 'UP' ? -1 : 1) },
}, null, SLOTS);
registerOperators({
  'object.modifier_remove': { supports: () => !!modifier(), run: () => modifier().remove() },
  'object.modifier_copy': { supports: () => !!modifier(), run: () => modifier().duplicate() },
  'object.modifier_apply': { supports: () => !!modifier(), run: () => modifier().apply() },
}, null, MODIFIERS);
