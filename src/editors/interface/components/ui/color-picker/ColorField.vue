<script setup>
// Blender's color square and strip (interface_draw.cc draw_but_HSVCUBE): one of the color's hue, saturation and value
// (or lightness) across it and one up it, or one of them alone.
//   color: its display red, green and blue; model: HSV or HSL (color.js); across, up: 'h', 's' or its third
import { computed, ref, watchEffect } from "vue";
import { css } from "../../color.js";
import { startDrag } from "../../drag.js";

const props = defineProps({ color: Array, model: Object, across: String, up: String, disabled: Boolean, name: String });
const emit = defineEmits(["change"]);

const CELLS = 24;
const canvas = ref(null), hue = ref(0);
const parts = computed(() => props.model.from(props.color, hue.value));
const at = (x, y) => ({ ...parts.value, ...(props.across && { [props.across]: x }), ...(props.up && { [props.up]: y }) });
watchEffect(() => {
  const context = canvas.value?.getContext("2d");
  if (!context) return;
  for (let x = 0; x < CELLS; x++) {
    for (let y = 0; y < CELLS; y++) {
      context.fillStyle = css(props.model.to(at(x / (CELLS - 1), 1 - y / (CELLS - 1))));
      context.fillRect(x, y, 1, 1);
    }
  }
}, { flush: "post" });
const mark = computed(() => ({ left: (props.across ? parts.value[props.across] * 100 : 50) + "%", top: (props.up ? (1 - parts.value[props.up]) * 100 : 50) + "%" }));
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
    role="application" :aria-label="name" data-widget="color-field" class="relative min-w-0 flex-1 cursor-crosshair touch-none select-none overflow-hidden rounded-sm shadow-[0_0_0_1px_var(--bl-wcol-outline)]"
    :class="disabled && 'opacity-50'" @pointerdown="onPointerDown"
  >
    <canvas ref="canvas" :width="CELLS" :height="CELLS" class="absolute inset-0 size-full" />
    <span class="pointer-events-none absolute size-2 -translate-1/2 rounded-full ring-1 ring-text-sel outline-1 outline-wcol-outline" :style="mark" />
  </div>
</template>
