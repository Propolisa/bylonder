// The popups an operator's invoke opens in the module (operator_popup: wm_operators.cc's confirmations, enum menus and
// properties dialogs, the menus Blender's code builds with popup_menu_begin to popup_menu_end or calls by name, and the
// searches and dialogs it makes with popup_block_invoke),
// drawn by Bylonder's window manager from the layout trees Blender's uiLayout made (ui-tree.cc).
import { createApp, h, reactive, markRaw } from 'vue';
import { openMenu } from '../editors/interface/menu.js';
import { BlockView, treeMenu } from '../editors/interface/block-view.js';
import { treeSearch } from '../editors/interface/tree-menu.js';
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { onBack } from './wm-back.js';
import '../editors/interface/layout-view.css';

// Opens a popup at a client point `at`. finish(props) ends the operator waiting on it: its exec with the properties
// chosen ({} for a properties dialog, which edits them in place), or cancelled with null. A popup menu's operators run
// as run(idname, props); `enumItems(prop)` lists an enum's items as [identifier, name, description, icon]; its buttons
// apply in the context `C`, or in the region `ui` (block-view.js's contract) where one is given.
export function openPopup({ type, title, text }, { idname, at, finish, run, enumItems, C, ui: region }) {
  const ui = region ?? popupUI(C, run);
  if (type === 'PROPS') return openPropsPopup(title, text, at, finish, popupUI(C, run));
  if (type === 'LAYOUT') {
    finish(null);
    const tree = JSON.parse(text), find = treeSearch(tree, ui);
    if (find) return openMenu([], at, title, { find });
    if (hasTextField(tree)) return openDialog(title, tree, at, ui, { closed: () => blenderModule.exports.ui_popup_closed() });
    return openMenu(treeMenu(tree, ui), at, title);
  }
  const items = type === 'CONFIRM' ? [{ label: text, run: () => finish({}) }]
    : enumItems(text).map(([value, label, , icon]) => ({ label, icon: icon && icon !== 'NONE' ? icon : undefined, run: () => finish({ [text]: value }) }));
  let done = false;
  const menu = openMenu(items.map((item) => ({ ...item, run: () => { done = true; item.run(); } })), at, title);
  new MutationObserver((_, observer) => { if (!menu.isConnected) { observer.disconnect(); if (!done) finish(null); } }).observe(menu.parentNode ?? document.body, { childList: true });
  return menu;
}

const popupUI = (C, run, refresh = () => {}) => markRaw({ inContext: (fn) => fn(C), refresh, undoPush: refresh, report: () => {}, run });

const hasTextField = (node) => (node.kind === 'button' ? node.type === 'TEXT' : !!node.children?.some(hasTextField));

// WM_operator_props_popup and the properties dialogs: the operator's properties as its dialog lays them out (`text`:
// { confirm, layout }), its buttons on the running operator's properties, with its confirm button, which runs it.
function openPropsPopup(title, text, at, finish, base) {
  const { confirm, layout } = JSON.parse(text);
  openDialog(title, layout, at, base, { confirm, finish });
}

// A dialog of a layout tree, closed by a press outside, Escape, its `confirm` button if it has one, or a press in it
// after which Blender's code closed it (`closed()`).
function openDialog(title, layout, at, base, { confirm, finish = () => {}, closed = () => false }) {
  const state = reactive({ revision: 0 }), pressed = (name) => (...args) => {
    base[name]?.(...args);
    state.revision++;
    if (closed()) close(false);
  };
  const ui = markRaw(Object.create(base, { refresh: { value: pressed('refresh') }, undoPush: { value: pressed('undoPush') } }));
  const popup = Object.assign(document.createElement('div'), { className: 'bl-ui wm-popup', role: 'dialog' });
  popup.setAttribute('aria-label', title);
  Object.assign(popup.style, { left: at.x + 'px', top: at.y + 'px' });
  const close = (confirmed) => {
    if (!popup.isConnected) return;
    app.unmount();
    popup.remove();
    removeEventListener('pointerdown', outside, true);
    releaseBack();
    finish(confirmed ? {} : null);
  };
  const releaseBack = onBack(() => (close(false), true));
  const outside = (e) => { if (!popup.contains(e.target) && !e.target.closest?.('.bl-menu')) close(false); };
  const app = createApp({ render: () => {
    void state.revision;
    return [title && h('div', { class: 'wm-popup-title' }, title), h(BlockView, { tree: layout, ui }),
      confirm && h('button', { type: 'button', class: 'bl-tool flex h-unit w-full items-center justify-center rounded-md px-1.5 text-xs', onClick: () => close(true) }, confirm)];
  } });
  app.mount(popup);
  popup.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') close(false);
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur?.(); if (confirm) setTimeout(() => close(true)); }
  });
  document.body.append(popup);
  addEventListener('pointerdown', outside, true);
  popup.tabIndex = -1;
  (popup.querySelector('input[type=text], input:not([type])') ?? popup).focus();
}
