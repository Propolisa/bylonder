// The background of a header that lies over its area's main region (interface_button_sections.cc
// region_button_sections_draw): a line along the region it belongs to, and a back behind each group of buttons between
// the layout's spacers, the view showing through elsewhere.
import { h } from 'vue';

// UI_BUTTON_SECTION_MERGE_DISTANCE and uiStyle.buttonspacex, in UI units.
const MERGE = 3, PAD = 0.4;

const buttonsOf = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttonsOf));

// blender-port: interface_button_sections.cc button_section_bounds_calc: [left, right] of each section in UI units, in a
// region `width` units wide.
export function sectionBounds(trees, width) {
  const sections = [];
  let open = null;
  const finish = () => {
    if (!open) return;
    if (sections.length && Math.abs(sections.at(-1)[1] - open[0]) < MERGE) sections.at(-1)[1] = open[1];
    else sections.push(open);
    const last = sections.at(-1);
    if (last[0] <= MERGE) last[0] = 0;
    if (last[1] >= width - MERGE) last[1] = width;
    open = null;
  };
  for (const { type, x, w } of trees.flatMap(buttonsOf)) {
    if (type === 'SEPR_SPACER') finish();
    else if (x !== undefined) open = open ? [Math.min(open[0], x), Math.max(open[1], x + w)] : [x, x + w];
  }
  finish();
  return sections.map(([left, right]) => [Math.max(0, left - PAD), Math.min(width, right + PAD)]);
}

// A region's width in UI units.
export const unitsAcross = (element) => element.clientWidth / parseFloat(getComputedStyle(element).getPropertyValue('--bl-row'));

// `edge`: where the region it belongs to lies, 'top' (a tool header under its header) or 'bottom' (an asset shelf's).
export const buttonSections = (trees, width, edge) => h('div', { class: `bl-button-sections is-${edge}` }, sectionBounds(trees, width).map(([left, right]) => h('div', {
  class: [left > 0 && 'has-left', right < width && 'has-right'], style: { left: `calc(var(--bl-row) * ${left})`, width: `calc(var(--bl-row) * ${right - left})` },
})));
