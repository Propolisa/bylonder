// The operators that open Blender's menus, for every editor: the context area's menus (wm-operators.js inArea).
import { contextArea, registerOperator } from './wm-operators.js';

// wm.call_menu: one of Blender's menus as a popup, from the area that has it.
registerOperator('wm.call_menu', {
  reason: 'The page draws Blender\'s menus',
  supports: ({ name }) => !!contextArea()?.menu?.(name),
  run: ({ name }, event) => contextArea().menu(name)(event),
});
