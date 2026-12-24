<script setup>
// Blender's color ramp (interface_draw.cc ui_draw_but_COLORBAND, interface_handlers.cc ui_do_but_COLORBAND): a press
// takes the nearest stop, which a drag moves; with Ctrl it adds one there.
//   state: { band: colors from its start to its end, stops: [{ position, color }], current }
import { computed, ref } from "vue";
import { css, toDisplay } from "../../color.js";
import { startDrag } from "../../drag.js";

const props = defineProps({ state: Object, disabled: Boolean, name: String });
const emit = defineEmits(["select", "add", "move", "commit"]);

const shown = (color) => css(toDisplay(color), color[3]);
const gradient = computed(() => `linear-gradient(to right, ${props.state.band.map(shown).join(", ")})`);
const band = ref(null);

function onPointerDown(event) {
  if (props.disabled) return;
  let from = null, edited = false;
  startDrag(event, {
    move({ x }, e) {
      if (from === null) {
        from = x;
        const { stops } = props.state;
        if (e.ctrlKey) { emit("add", x); edited = true; }
        else emit("select", stops.reduce((near, stop, i) => (Math.abs(stop.position - x) < Math.abs(stops[near].position - x) ? i : near), 0));
      } else if (x !== from) { emit("move", x); edited = true; }
    },
    end: () => { if (edited) emit("commit"); },
  });
}
</script>

<template>
  <div
    ref="band" role="slider" :aria-label="name" :aria-valuenow="state.stops[state.current]?.position" data-widget="color-ramp"
    class="relative min-w-0 flex-1 cursor-ew-resize touch-none select-none rounded-md shadow-[inset_0_0_0_1px_var(--bl-wcol-outline)]"
    :class="disabled && 'opacity-50'" :style="{ background: `${gradient}, repeating-conic-gradient(var(--bl-widget-hi) 0 25%, var(--bl-widget) 0 50%) 0 0 / 8px 8px` }"
    @pointerdown="onPointerDown"
  >
    <span
      v-for="(stop, i) in state.stops" :key="i" data-stop :data-selected="i === state.current || undefined"
      class="pointer-events-none absolute -inset-y-0.5 w-1.5 -translate-x-1/2 rounded-sm ring-1" :class="i === state.current ? 'z-10 ring-text-sel' : 'ring-wcol-outline'"
      :style="{ left: stop.position * 100 + '%', background: css(toDisplay(stop.color)) }"
    />
  </div>
</template>
