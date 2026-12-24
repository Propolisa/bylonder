<script setup>
// The grip under a list (template_list's Grip button, ui_do_but_GRIP): a drag down shows more rows. Its value is the
// list's height in Blender's units, `row` of them each.
import { startDrag } from "../../drag.js";

const props = defineProps({ value: Number, row: Number, disabled: Boolean });
const emit = defineEmits(["change"]);

function onPointerDown(event) {
  if (props.disabled) return;
  const from = props.value, start = event.clientY, pixels = parseFloat(getComputedStyle(event.currentTarget).getPropertyValue("--bl-row"));
  startDrag(event, { move: (place, e) => {
    const value = Math.round(from + ((e.clientY - start) / pixels) * props.row);
    if (e !== event && value !== props.value) emit("change", value);
  } });
}
</script>

<template>
  <button type="button" aria-label="Resize List" title="Resize List" data-widget="list-grip" class="flex h-full w-full min-w-0 cursor-ns-resize touch-none items-center justify-center" :disabled="disabled" @pointerdown="onPointerDown"><slot /></button>
</template>
