<script setup>
// Blender's color square and strip (interface_draw.cc draw_but_HSVCUBE): one of the color's hue, saturation and value
// (or lightness) across it and one up it, or one of them alone. The value alone beside a wheel is a slider from black to
// white (draw_but_HSV_v). Neither is dimmed when it is disabled.
//   color: its display red, green and blue; model: HSV or HSL (color.js); across, up: 'h', 's' or its third
import { computed, ref, watchEffect } from "vue";
import { css, cursorStyle, sliderCursorStyle } from "../../color.js";
import { startDrag } from "../../drag.js";

const props = defineProps({ color: Array, model: Object, across: String, up: String, disabled: Boolean, name: String });
const emit = defineEmits(["change"]);

const CELLS = 24;
const canvas = ref(null), hue = ref(0);
const parts = computed(() => props.model.from(props.color, hue.value));
const isSlider = computed(() => !props.across && props.up === props.model.third);
const at = (x, y) => ({ ...parts.value, ...(props.across && { [props.across]: x }), ...(props.up && { [props.up]: y }) });
watchEffect(() => {
  const context = canvas.value?.getContext("2d");
  if (!context) return;
  for (let x = 0; x < CELLS; x++) {
    for (let y = 0; y < CELLS; y++) {
      const up = 1 - y / (CELLS - 1);
      context.fillStyle = css(isSlider.value ? [up, up, up] : props.model.to(at(x / (CELLS - 1), up)));
      context.fillRect(x, y, 1, 1);
    }
  }
}, { flush: "post" });
const mark = computed(() => {
  const top = (props.up ? (1 - parts.value[props.up]) * 100 : 50) + "%";
  return isSlider.value ? { top: `clamp(2px, ${top}, 100% - 2px)`, ...sliderCursorStyle(parts.value[props.up]) }
    : { left: (props.across ? parts.value[props.across] * 100 : 50) + "%", top, ...cursorStyle(props.color, parts.value[props.model.third]) };
});
const clamp = (value) => Math.min(1, Math.max(0, value));
function onPointerDown(event) {
  if (props.disabled) return;
  let picked = props.color;
  startDrag(event, {
    move({ x, y }) {
      const next = at(clamp(x), clamp(y));
      hue.value = next.h;
      picked = props.model.to(next);
      emit("change", picked, false);
    },
    end: () => emit("change", picked, true),
  });
}
</script>

<template>
  <div
    role="application" :aria-label="name" data-widget="color-field" class="relative min-w-0 flex-1 cursor-crosshair touch-none select-none"
    :class="isSlider || 'overflow-hidden rounded-sm shadow-[0_0_0_1px_var(--bl-wcol-outline)]'"
    @pointerdown="onPointerDown"
  >
    <canvas ref="canvas" :width="CELLS" :height="CELLS" class="absolute inset-0 size-full" :class="isSlider && 'border border-black'" />
    <span
      class="pointer-events-none absolute" :class="isSlider ? 'inset-x-0 h-[calc(var(--bl-row)*.4)] -translate-y-1/2' : 'size-[calc(var(--bl-row)*.6)] -translate-1/2 rounded-full'"
      :style="mark"
    />
  </div>
</template>
