// What Blender's status bar tells on its right (STATUSBAR_HT_header's template_status_info, laid out by Blender): the
// version, and what Preferences > Interface > Status Bar adds to it, for the app page's bar in Blender Only
// (windowmanager/blender-only.js): { stats, offline: whether online access is off, which Blender shows as an icon }.
import { AnimArea, RGN_TYPE_HEADER } from '../animation/anim-area.js';
import { regionHeader } from '../interface/ui-tree.js';

const SPACE_STATUSBAR = 22, HEADER_HEIGHT = 26;
const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));

export function createStatusInfo(main) {
  const area = new AnimArea(main, SPACE_STATUSBAR);
  return () => {
    area.layout(RGN_TYPE_HEADER, 0, 0, innerWidth, HEADER_HEIGHT);
    const all = area.inContext(RGN_TYPE_HEADER, (C) => regionHeader(C)).flatMap(buttons);
    const info = all.slice(all.findLastIndex(({ type }) => type === 'SEPR_SPACER') + 1), told = info.filter(({ type }) => type === 'LABEL').map(({ text }) => text);
    // The extensions' button, whose operator is there once Python started, draws as its name before.
    return { stats: told.join(' ').split(/\s*\|\s*/).filter((part) => part && !part.includes('_OT_')).join(' | '), offline: info.some(({ text = '', icon }) => icon === 'INTERNET_OFFLINE' || text.includes('_OT_userpref_show_online')) };
  };
}
