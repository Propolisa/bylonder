// The tabs Blender draws at an area's edges for its hidden regions (area.cc region_draw_azone_tab_arrow): a press shows
// the region again, through its space's setting.
import { h } from 'vue';
import { RGN_TYPE_ASSET_SHELF, RGN_TYPE_CHANNELS, RGN_TYPE_FOOTER, RGN_TYPE_TOOLS, RGN_TYPE_UI } from '../../windowmanager/wm-window.js';

// RGN_ALIGN_*, and the space's settings (SpaceView3D.show_region_ui) with the regions' names in Blender's View menus.
const EDGES = { 1: 'top', 2: 'bottom', 3: 'left', 4: 'right' };
const SETTINGS = { [RGN_TYPE_UI]: ['show_region_ui', 'Sidebar'], [RGN_TYPE_TOOLS]: ['show_region_toolbar', 'Toolbar'], [RGN_TYPE_CHANNELS]: ['show_region_channels', 'Channels'],
  [RGN_TYPE_FOOTER]: ['show_region_footer', 'Footer'], [RGN_TYPE_ASSET_SHELF]: ['show_region_asset_shelf', 'Asset Shelf'] };

// `hidden`: the area's hidden regions (wm-window.js Area.hiddenRegions); `show(setting)`: sets one of the space's settings.
export const regionTabs = (hidden, show) => hidden.filter(([type]) => SETTINGS[type]).map(([type, edge]) => {
  const [setting, label] = SETTINGS[type];
  return h('button', { key: setting, type: 'button', class: `bl-region-toggle is-${EDGES[edge]}`, title: `Show ${label}`, 'data-blender': setting, onClick: () => show(setting) });
});
