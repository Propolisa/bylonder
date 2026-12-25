// Blender's Preferences that do not apply in a browser or that Bylonder does not honor yet (coverage/web.json): the
// Preferences editor shows them greyed out (never hidden), each with its reason as the tooltip's last line. Everything
// else works: read by Blender's own code in the module (editing, animation, undo, keymaps, input events), or mapped by
// Bylonder (themes, drawing, navigation).
import { webRow } from '../../coverage/unavailable.js';
import { THEMED } from '../interface/theme-tokens.js';
import { BYLONDER_ICON } from '../../python/bpy_icons.js';
import { blenderOnly } from '../../windowmanager/blender-only.js';
import { unavailableReason } from '../../windowmanager/wm-operators.js';

const UNTHEMED = 'No part of the interface Bylonder draws takes this color yet';
export const unsupported = (owner, prop) => webRow(`${owner}.${prop}`)?.reason
  ?? (owner.startsWith('Theme') && !THEMED[owner]?.has(prop) ? UNTHEMED : null);

// Bylonder's own add-on in Blender's list of add-ons, a box each.
const isOwnAddon = (node) => (node.kind === 'button' ? node.type === 'LABEL' && node.text === 'System: Bylonder' : !!node.children?.some(isOwnAddon));

// A Preferences region's tree with the buttons of unsupported settings and operators disabled and their reason in
// their tooltip.
export function greyUnsupported(node) {
  // It carries the Bylonder icon there, as Bylonder's own UI does, and is hidden with it.
  if (node.kind === 'button' && isOwnAddon(node)) node.icon = BYLONDER_ICON;
  if (blenderOnly() && node.children) node.children = node.children.filter((child) => child.kind !== 'box' || !isOwnAddon(child));
  if (node.kind === 'button') {
    const reason = node.rna ? unsupported(node.rna.owner, node.rna.prop) : node.operator && unavailableReason(node.operator);
    if (reason) Object.assign(node, { disabled: true, tip: node.tip ? `${node.tip}\n${reason}` : reason });
  }
  node.children?.forEach(greyUnsupported);
  node.parts?.forEach((part) => greyUnsupported(part.layout));
  return node;
}
