<script setup>
// Blender's direction ball (interface_draw.cc ui_draw_but_UNITVEC, interface_handlers.cc ui_numedit_but_UNITVEC): a
// sphere lit from the direction, which a drag turns.
//   direction: its x, y (up) and z (to the viewer)
import { computed } from "vue";
import { startDrag } from "../../drag.js";

const props = defineProps({ direction: Array, disabled: Boolean, name: String });
const emit = defineEmits(["change"]);

const light = computed(() => {
  const length = Math.hypot(...props.direction) || 1, [x, y] = props.direction.map((v) => v / length);
  return `radial-gradient(circle at ${50 + 45 * x}% ${50 - 45 * y}%, var(--bl-wcol-text-item) 0, transparent 60%), radial-gradient(circle at ${50 + 45 * x}% ${50 - 45 * y}%, var(--bl-text), var(--bl-widget) 45%, var(--bl-field) 90%)`;
});
function onPointerDown(event) {
  if (props.disabled) return;
  const length = Math.hypot(...props.direction) || 1;
  let turned = props.direction;
  startDrag(event, {
    move({ x, y }) {
      const dx = 2 * x - 1, dy = 2 * y - 1, r = Math.hypot(dx, dy), front = r < 1 ? Math.sqrt(1 - r * r) : 0, over = Math.max(1, r);
      turned = [dx / over, dy / over, front].map((v) => v * length);
      emit("change", turned, false);
    },
    end: () => emit("change", turned, true),
  });
}
</script>

<template>
  <div class="flex min-w-0 justify-center">
    <div
      role="application" :aria-label="name" data-widget="direction" class="aspect-square h-full cursor-move touch-none select-none rounded-full shadow-[0_0_0_1px_var(--bl-wcol-outline)]"
      :class="disabled && 'opacity-50'" :style="{ background: light }" @pointerdown="onPointerDown"
    />
  </div>
</template>
