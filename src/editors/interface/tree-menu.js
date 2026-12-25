// Blender's menu trees (ui-tree.js) as menu.js entries, and the presses their buttons make, for the editors that open
// Blender's menus; without components, so that scripts and tests can lay menus out too.
//   ui: block-view.js's region contract; `runs(idname)` may say which operators ui.run takes (else all; Blender's own
//   runs the others), `unavailable(idname)` why one cannot run in its area, `adjust(tree)` may change a tree before its entries are made.
import { buttonMenu, buttonPress, buttonSearch, buttonSearchApply, buttonTextSet, inButtonContext } from './ui-tree.js';
import { pointerStruct } from '../../python/bpy_rna.js';
import '../../windowmanager/blender-operators.js';
import { defaultOperator, unavailableReason } from '../../windowmanager/wm-operators.js';
import { iconUrl, toolIconName } from './icon.js';
import { iconSource, isRendered, previewIconElement } from './preview-image.js';
import { BYLONDER_ICON } from '../../python/bpy_icons.js';

export const press = (b, ui, value = -1) => {
  ui.inContext((C) => buttonPress(C, b, value));
  ui.undoPush(b.text || b.tip || b.type, b);
  ui.refresh();
};

// An operator button, or a menu's entry (`invoke`), run in its region's context with the context store its layout gave
// it, by `ui.run`: who runs it is the registry's to say (wm-operators.js). Its call context invokes or executes it.
// A button's properties, but rna_type, which is no value to set.
const buttonProperties = (b) => Object.fromEntries(Object.entries(b.properties ?? {}).filter(([, value]) => value !== null));
// wm::OpCallContext: the contexts before ExecDefault invoke.
const EXEC_DEFAULT = 6;
export function runOperator(b, ui, event, { invoke: inMenu = false } = {}) {
  const context = b.context ?? (inMenu ? 0 : EXEC_DEFAULT), own = ui.run && (ui.runs?.(b.operator) ?? true);
  const run = own ? ui.run : (idname, props, at) => defaultOperator(idname)?.run(props, at);
  const at = { type: 'NONE', value: 'NOTHING', clientX: event?.clientX ?? event?.x, clientY: event?.clientY ?? event?.y, shiftKey: event?.shiftKey,
    ctrlKey: event?.ctrlKey, altKey: event?.altKey, metaKey: event?.metaKey, invoke: context < EXEC_DEFAULT, context, button: inMenu ? null : b };
  ui.inContext((C) => inButtonContext(C, b, () => run(b.operator, buttonProperties(b), { ...at, C })));
  if (!own) ui.refresh();
}

// The editor type menu's items (Area.ui_type's, by their labels) choose the area's editor, which the page's screen
// shows (screen/dock.js): an `editor-type` event from the menu's button asks it whether it has the editor
// (`available`), to show it (`choose`), and which of the page's own, Blender having none of them, follow (`own`:
// [{ label, icon, run }]).
function askScreen(owner, detail) {
  owner.dispatchEvent(new CustomEvent('editor-type', { bubbles: true, detail }));
  return detail;
}

// A menu tree's items as menu.js entries: operators, toggles and enum items, labels as headings, separators and
// sub-menus, opened when shown. `editorTypeOwner`: the editor type button that opened it.
export function treeMenu(tree, ui, editorTypeOwner) {
  ui.adjust?.(tree);
  const items = [];
  const visit = (node) => {
    if (node.kind !== 'button') return node.children?.forEach(visit);
    // A menu's entry shows its shortcut after UI_SEP_CHAR (ui_menu_block_set_keymaps).
    const [text, shortcut] = (node.text || node.display || '').split('|');
    const named = node.icon && node.icon !== 'NONE' ? node.icon : undefined, iconName = (named ?? toolIconName(node.icon_value)) === BYLONDER_ICON ? 'BYLONDER' : named;
    // A rendered icon (an ID's preview, a studio light's: template_icon_view's items) or a tool's, in its colors, as the
    // row's image.
    const rendered = isRendered(iconSource(node)) ? { imageEl: () => previewIconElement(iconSource(node)) } : iconName?.startsWith('tools/') ? { image: iconUrl(iconName) } : {};
    switch (node.type) {
      case 'SEPR': case 'SEPR_LINE': items.push('-'); break;
      case 'SEPR_SPACER': break;
      case 'LABEL': if (text) items.push({ heading: text }); break;
      case 'PULLDOWN': case 'MENU': case 'POPOVER': case 'BLOCK':
        items.push({ label: text, icon: iconName, keys: shortcut, blender: node.menu ?? node.operator, items: () => treeMenu(ui.inContext((C) => buttonMenu(C, node)) ?? { children: [] }, ui) });
        break;
      default:
        if (editorTypeOwner) {
          items.push({ label: text, icon: iconName, title: node.tip, keys: shortcut, enabled: () => !!askScreen(editorTypeOwner, { label: text }).available,
            run: () => askScreen(editorTypeOwner, { label: text, choose: true }) });
          break;
        }
        // What the page has unavailable, which Blender greys out, can become available while the menu is open (an add-on registers).
        const unavailable = () => node.operator && (ui.unavailable ?? unavailableReason)(node.operator), withheld = !!unavailable();
        items.push({
          label: text, icon: iconName, ...rendered, title: () => unavailable() || node.tip, blender: node.operator,
          enabled: () => (withheld || !node.disabled) && !unavailable(),
          ...(['TOGGLE', 'TOGGLE_N', 'ICON_TOGGLE', 'ICON_TOGGLE_N', 'CHECKBOX', 'CHECKBOX_N', 'ROW'].includes(node.type) && { checked: () => !!node.selected }),
          ...(node.operator && { keys: shortcut ?? ui.keys?.(node.operator, node.properties ?? {}) }),
          run: (event) => (node.operator ? runOperator(node, ui, event, { invoke: true }) : press(node, ui)),
        });
    }
  };
  visit(tree);
  const own = editorTypeOwner ? askScreen(editorTypeOwner, { own: [] }).own : [];
  if (own.length) items.push('-', { heading: 'Bylonder' }, ...own);
  return items.filter((item, i, all) => item !== '-' || (i > 0 && all[i - 1] !== '-' && i < all.length - 1));
}

// Every entry of a menu and its sub-menus, each sub-menu once, as menu.js's `search` takes them: { path: [sub-menu
// labels], item }. An enum property's items are no entries of their own.
export function menuEntries(items, path = [], seen = new Set()) {
  return items.flatMap((item) => {
    if (item === '-' || item.heading) return [];
    if (!item.items) return [{ path, item }];
    if (!item.blender || seen.has(item.blender)) return [];
    seen.add(item.blender);
    return menuEntries(item.items(), item.label ? [...path, item.label] : path, seen);
  });
}

// A search popup's tree (an ID selector's, template_common_search_menu: its search button over the space for its items)
// as menu.js's `find`: the items Blender's search gives for what is typed, the one chosen applied; else null.
export function treeSearch(tree, ui) {
  const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));
  const search = buttons(tree).find((b) => b.type === 'SEARCH_MENU' && !b.search);
  if (!search) return null;
  return (query) => ui.inContext((C) => buttonSearch(C, search, query)).map((item, index) => ({
    label: item.name.split('|')[0], icon: item.icon && item.icon !== 'NONE' ? item.icon : undefined, active: item.active,
    imageEl: isRendered(iconSource(item)) && (() => previewIconElement(iconSource(item))),
    enabled: () => !item.disabled,
    run: () => {
      ui.inContext((C) => buttonSearchApply(C, search, query, index));
      ui.undoPush(search.tip || item.name, search);
      ui.refresh();
    },
  }));
}

// A prop_search button's items (its search collection's, by name) as menu.js entries: the one chosen is set by its name
// as Blender's search box applies it (ui_but_string_set), a string property's text or a pointer property's item.
export function propSearchItems(b, ui) {
  const { pointer, prop } = b.search;
  return [...pointerStruct(...pointer)[prop]].map(({ name }) => ({
    label: name,
    run: () => {
      ui.inContext((C) => buttonTextSet(C, b, name));
      ui.undoPush(b.tip || b.rna?.prop || name, b);
      ui.refresh();
    },
  }));
}
