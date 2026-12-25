<script setup>
// The Node Editor's main region with a tree of Blender's: what Blender's node_draw.cc drew of it (node-drawing.js), its
// grid, links, nodes and path, at the region's view. Blender's window takes the input (node-editor.js), but over the
// widgets in the nodes, which are the page's.
import { computed } from "vue";
import NodeContent from "./NodeContent.vue";
import NodeShapes from "./NodeShapes.vue";
import { BlockView } from "@/editors/interface/block-view.js";
import { U } from "./node-drawing.js";

const props = defineProps({ state: { type: Object, required: true }, ui: { type: Object, required: true } });
const drawn = computed(() => props.state.drawn);
const view = computed(() => props.state.view);
const world = computed(() => `translate(${view.value.x}px, ${view.value.y}px) scale(${view.value.zoom})`);
const css = ([r, g, b, a = 1]) => `rgb(${[r, g, b].map((c) => Math.round(c * 255)).join(" ")} / ${a})`;

// view2d_dot_grid_draw: dots every NODE_GRID_STEP_SIZE and at each power of 5 of it, fainter the closer they are.
const STEP = 5, SMALLEST = 2, LARGEST = 3;
const grid = computed(() => {
  const { zoom, x, y } = view.value, { levels, back } = drawn.value, level = Math.log(U / zoom) / Math.log(STEP), dots = [];
  for (let below = 0; levels && below <= levels && Math.trunc(level) - below >= 0; below++) {
    const by = STEP ** (Math.trunc(level) - below), size = SMALLEST * by * zoom, shown = Math.ceil(Math.min(LARGEST, Math.max(SMALLEST, size))), tile = U * by * zoom;
    const alpha = Math.min(1, 1.01 * (size / shown) ** 2 - 0.01) * (below === levels ? 1 - (level % 1) : 1);
    if (alpha <= 0) break;
    dots.push({ image: `radial-gradient(circle, color-mix(in srgb, var(--bl-node-grid) ${Math.round(alpha * 100)}%, transparent) ${shown / 2 - 0.5}px, transparent ${shown / 2 + 0.5}px)`, tile });
  }
  return { backgroundColor: back && css(back), backgroundImage: dots.map(({ image }) => image).join() || "none", backgroundSize: dots.map(({ tile }) => `${tile}px ${tile}px`).join(), backgroundPosition: dots.map(({ tile }) => `${x - tile / 2}px ${y - tile / 2}px`).join() };
});

// A link is as thick on the screen however far zoomed out (nodelink_get_draw_config).
const linkScale = computed(() => Math.max(1, 1 / view.value.zoom));

// The scroll bars (view2d_scrollers_draw): what the region shows of all there is.
const bars = computed(() => {
  const { tot, k } = drawn.value, { zoom, x, y } = view.value, { size: [w, h] } = props.state;
  const bar = (from, to, shown, length) => { const part = (v) => Math.min(1, Math.max(0, (v - from) / (to - from))) * length; return [part(shown[0]), part(shown[1])]; };
  if (!(tot.xmax > tot.xmin) || !(tot.ymax > tot.ymin)) return null;
  const [left, right] = bar(tot.xmin / k, tot.xmax / k, [-x / zoom, (w - x) / zoom], w - 17), [top, bottom] = bar(-tot.ymax / k, -tot.ymin / k, [-y / zoom, (h - y) / zoom], h - 17);
  return { across: { left: 8 + left + "px", width: right - left + "px" }, down: { top: 1 + top + "px", height: bottom - top + "px" } };
});
</script>

<template>
  <div class="bl-ui bl-node-editor bl-nodes absolute inset-0 select-none overflow-hidden" :style="{ ...grid, '--bl-row': U + 'px' }">
    <div class="absolute left-0 top-0 origin-top-left" :style="{ transform: world }">
      <NodeShapes :shapes="drawn.under" :scale="drawn.scale" />
      <NodeShapes :shapes="drawn.links" :scale="drawn.scale" :link-scale="linkScale" />
      <div v-for="node in drawn.nodes" :key="node.id" class="absolute" :data-node="node.idname" :style="{ left: node.x + 'px', top: node.y + 'px', width: node.width + 'px', height: node.height + 'px' }">
        <NodeContent :content="node.content" :ui="ui" />
      </div>
      <NodeShapes :shapes="drawn.dragged" :scale="drawn.scale" :link-scale="linkScale" />
      <svg v-if="state.annotations.length" class="pointer-events-none absolute left-0 top-0 size-px overflow-visible">
        <polyline v-for="(a, i) in state.annotations" :key="i" :points="a.points.map((p) => p.join(',')).join(' ')" fill="none" stroke-linecap="round" stroke-linejoin="round"
          :stroke="css([...a.color, a.opacity])" :stroke-width="a.thickness / view.zoom" />
      </svg>
    </div>
    <div v-if="drawn.path" class="bl-node-path pointer-events-none absolute left-4" :style="{ top: drawn.path.top + 'px' }">
      <BlockView v-for="(tree, i) in drawn.path.trees" :key="i" :tree="tree" :ui="ui" header />
    </div>
    <template v-if="bars">
      <div class="bl-node-bar absolute bottom-0.5 h-1.25" :style="bars.across" />
      <div class="bl-node-bar absolute right-0.5 w-1.25" :style="bars.down" />
    </template>
  </div>
</template>

<style>
/* Presses go through to Blender's window, but on the widgets of the nodes and the path; a node keeps them from those
   behind it (BLOCK_CLIP_EVENTS). */
.bl-nodes * {
  pointer-events: none;
}
.bl-nodes [data-node],
.bl-nodes .bl-area-layout :is(button, input, label, canvas, [role="button"], [role="spinbutton"], [role="slider"]) {
  pointer-events: auto;
}
.bl-node-bar {
  border-radius: 3px;
  background: var(--bl-node-scroll);
}
</style>
