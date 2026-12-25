<script setup>
// Blender's hue and saturation circle (interface_draw.cc draw_but_HSVCIRCLE, hsvcircle_vals_from_pos), at the color's
// value or lightness: the hue around it from its bottom, the saturation from its center. It is not dimmed when it is
// disabled.
//   color: its display red, green and blue; model: HSV or HSL (color.js)
import { computed, ref } from "vue";
import { css, cursorStyle } from "../../color.js";
import { startDrag } from "../../drag.js";
import { blenderOnly } from "../../../../../windowmanager/blender-only.js";

const props = defineProps({ color: Array, model: Object, disabled: Boolean, name: String });
const emit = defineEmits(["change"]);

// A gray's hue is the last one picked, as Blender's color picker keeps it.
const hue = ref(0);
const parts = computed(() => props.model.from(props.color, hue.value));
// A black color (in HSL a white one too) shows and picks the hues in full: at its own value, as Blender draws it, every
// place is that color.
const third = computed(() => (!blenderOnly() && props.model.hides(parts.value[props.model.third]) ? props.model.vivid : parts.value[props.model.third]));
const at = (h, s) => props.model.to({ h, s, [props.model.third]: third.value });
const wheel = computed(() => {
  const gray = at(0, 0), hues = Array.from({ length: 7 }, (_, i) => css(at(i / 6, 1)));
  return `radial-gradient(closest-side, ${css(gray)}, ${css(gray, 0)}), conic-gradient(from 180deg, ${hues.join(", ")})`;
});
const mark = computed(() => {
  const angle = (parts.value.h - 0.5) * 2 * Math.PI;
  return { left: 50 + 50 * parts.value.s * Math.sin(angle) + "%", top: 50 - 50 * parts.value.s * Math.cos(angle) + "%", ...cursorStyle(props.color, parts.value[props.model.third]) };
});
function onPointerDown(event) {
  if (props.disabled) return;
  let picked = props.color;
  startDrag(event, {
    move({ x, y }) {
      const dx = 2 * x - 1, dy = 2 * y - 1;
      hue.value = Math.atan2(dx, dy) / (2 * Math.PI) + 0.5;
      picked = at(hue.value, Math.min(1, Math.hypot(dx, dy)));
      emit("change", picked, false);
    },
    end: () => emit("change", picked, true),
  });
}
</script>

<template>
  <div class="flex min-w-0 justify-center">
    <div
      role="application" :aria-label="name" data-widget="color-wheel" class="relative aspect-square h-full cursor-crosshair touch-none select-none rounded-full shadow-[0_0_0_1px_var(--bl-wcol-outline)]"
      :style="{ background: wheel }" @pointerdown="onPointerDown"
    >
      <span class="pointer-events-none absolute size-[calc(var(--bl-row)*.6)] -translate-1/2 rounded-full" :style="mark" />
    </div>
  </div>
</template>
