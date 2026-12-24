<script setup>
// The scroll bar beside a list longer than its rows (template_list's Scroll button), and the wheel over the list
// (ui_handle_list_event).
//   value: the first row shown; max: the last one can be; rows: how many the list shows
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { startDrag } from "../../drag.js";

const props = defineProps({ value: Number, max: Number, rows: Number });
const emit = defineEmits(["change"]);

const root = ref(null);
const total = computed(() => props.max + props.rows);
const set = (value) => {
  const next = Math.min(props.max, Math.max(0, Math.round(value)));
  if (next !== props.value) emit("change", next);
};
function onPointerDown(event) {
  // The bar goes on from where it stood, a press beside it brings it there.
  let grabbed = null;
  startDrag(event, { move({ y }) {
    const row = (1 - y) * total.value;
    grabbed ??= row >= props.value && row < props.value + props.rows ? row - props.value : props.rows / 2;
    set(row - grabbed);
  } });
}
function onWheel(event) {
  if (event.ctrlKey) return;
  event.preventDefault();
  event.stopPropagation();
  set(props.value + Math.sign(event.deltaY));
}
let list = null;
onMounted(() => { list = root.value.closest(".bl-box") ?? root.value.parentElement; list.addEventListener("wheel", onWheel, { passive: false }); });
onBeforeUnmount(() => list?.removeEventListener("wheel", onWheel));
</script>

<template>
  <div ref="root" role="scrollbar" aria-label="Scroll" :aria-valuenow="value" :aria-valuemax="max" data-widget="list-scroll" class="relative w-full touch-none rounded-md bg-wcol-text" @pointerdown="onPointerDown">
    <span class="pointer-events-none absolute inset-x-0 rounded-md bg-secondary" :style="{ top: (value / total) * 100 + '%', height: (rows / total) * 100 + '%' }" />
  </div>
</template>
