// The Top Bar's menus (space_topbar.py's TOPBAR_MT_editor_menus) laid out by Blender in a Top Bar area of the scene
// window, where Main is, for the app page's topbar (workspace/topbar.js), which draws them as tree-menu.js's menus with
// this area's `ui`.
// The app page's own operators and menu entries come in through host(): its operators Blender and the scene lack
// become the scene's (and so Blender's operator types), and its draw functions are Menu.append's.
import { markRaw } from 'vue';
import { AnimArea, RGN_TYPE_HEADER } from '../animation/anim-area.js';
import { menuTree } from '../interface/ui-tree.js';
import { treeMenu } from '../interface/tree-menu.js';
import { invokeOperator, registerOperator, ownsOperator, inArea, appendMenu, prependMenu } from '../../windowmanager/wm-operators.js';
import { blenderKeys } from '../../windowmanager/keyconfig.js';
import { blenderWindow } from '../../windowmanager/wm-areas.js';
import { blenderOnly, onBlenderOnly } from '../../windowmanager/blender-only.js';
import { bylonderIcon } from '../../python/bpy_icons.js';

const SPACE_TOPBAR = 21;
const TEMPLATES = '/blender/scripts/startup/bl_app_templates_system', paths = () => globalThis.__py_modules['os.path'];
const mountTemplates = (names) => paths()._mount(TEMPLATES, names);
const unmountTemplate = (name) => { const { _directories: listed } = paths(), path = `${TEMPLATES}/${name}`; if (listed.includes(path)) listed.remove(path); };
// HEADERY: a header region's height in pixels at 1x scale.
const HEADER_HEIGHT = 26;

//   main: the scene's BlenderMain; sync: its Main sync (main-sync.js), made current before Blender reads it.
export function createTopbarArea(main, sync) {
  const area = new AnimArea(main, SPACE_TOPBAR);
  let edited = () => {};
  // The Top Bar as the context area.
  const TOPBAR = { space: 'TOPBAR', get ui() { return ui; } };
  const ui = markRaw({
    inContext: (fn) => {
      sync?.flush();
      area.layout(RGN_TYPE_HEADER, 0, 0, innerWidth, HEADER_HEIGHT);
      return area.inContext(RGN_TYPE_HEADER, fn);
    },
    refresh: () => { sync?.view(); edited(); },
    undoPush: () => sync?.view(),
    report: (error) => console.warn(error),
    run: (idname, props, event) => { inArea(TOPBAR, () => invokeOperator(idname, props, event)); sync?.view(); },
    keys: (idname, props) => blenderKeys(['Window', 'Screen'], idname, props),
  });
  const menu = (name) => ui.inContext((C) => menuTree(C, name));
  const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));
  return {
    ui,
    // Whether the status bar shows; `edited` runs after a menu changed a setting.
    get statusbar() { return blenderWindow().statusbar; },
    onEdit(fn) { edited = fn; },
    // The app page's operators ({ idname: { run, poll, keys } }), draw functions ([idname, 'append' or 'prepend', draw, options]) and
    // application templates (File > New's, bpy.utils.app_template_paths), by name: Blender's own and those added to them.
    host(operators, extensions, templates, added = []) {
      for (const [idname, operator] of Object.entries(operators)) if (!ownsOperator(idname)) registerOperator(idname, operator);
      for (const [idname, side, draw, options] of extensions) (side === 'prepend' ? prependMenu : appendMenu)(idname, draw, options);
      mountTemplates(templates);
      const showAdded = () => (blenderOnly() ? added.forEach(unmountTemplate) : mountTemplates(added));
      showAdded();
      onBlenderOnly(showAdded);
    },
    // Bylonder's icon for the app page's entries (icon_value=), from this window's icons.
    bylonderIcon,
    // The menus of the bar: { label, menu } for each.
    bar: () => buttons(menu('TOPBAR_MT_editor_menus') ?? {}).filter((b) => b.menu).map((b) => ({ label: b.text, menu: b.menu })),
    // A menu's tree (ui-tree.js), or null without the menu.
    menu,
    // A menu's entries for menu.js, built here: their sub-menus are laid out by this window's module.
    items: (name) => treeMenu(menu(name) ?? { children: [] }, ui),
  };
}
