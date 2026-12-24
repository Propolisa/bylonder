<script setup>
// Blender's curve map and bevel profile (interface_draw.cc ui_draw_but_CURVE, interface_handlers.cc ui_do_but_CURVE): a
// press on a point selects and drags it (Shift adds to the selection), one on the curve or with Ctrl adds a point there,
// one beside it drags the view, and Delete, over it, removes the selected ones.
//   state: { view: the shown part, line: the evaluated curve's points, points: [{ x, y, selected }] }
import { computed, ref } from "vue";
import { startDrag } from "../../drag.js";

const props = defineProps({ state: Object, disabled: Boolean, name: String });
const emit = defineEmits(["select", "add", "move", "pan", "remove", "commit"]);

// How near a press takes a point and the curve, in pixels (ui_do_but_CURVE).
const POINT_REACH = 14, CURVE_REACH = 8, GRID = 4;
const root = ref(null);
const span = computed(() => ({ x: props.state.view.xmax - props.state.view.xmin, y: props.state.view.ymax - props.state.view.ymin }));
const across = (x) => ((x - props.state.view.xmin) / span.value.x) * 100;
const up = (y) => 100 - ((y - props.state.view.ymin) / span.value.y) * 100;
const path = computed(() => props.state.line.map(([x, y], i) => `${i ? "L" : "M"}${across(x)} ${up(y)}`).join(""));
const grid = Array.from({ length: GRID - 1 }, (_, i) => ((i + 1) * 100) / GRID);
const valueAt = ({ x, y }) => [props.state.view.xmin + x * span.value.x, props.state.view.ymin + y * span.value.y];

function onPointerDown(event) {
  if (props.disabled) return;
  const { width, height } = root.value.getBoundingClientRect();
  const distance = ([x, y], place) => Math.hypot((across(x) / 100 - place.x) * width, (1 - up(y) / 100 - place.y) * height);
  let pressed = false, held = false, edited = false;
  startDrag(event, {
    move(place, e) {
      if (!pressed) {
        pressed = true;
        const near = props.state.points.map((point, i) => ({ i, away: distance([point.x, point.y], place) })).sort((a, b) => a.away - b.away)[0];
        const onCurve = props.state.line.some((point) => distance(point, place) < CURVE_REACH);
        if (!e.ctrlKey && near?.away < POINT_REACH) { held = true; if (e.shiftKey || !props.state.points[near.i].selected) emit("select", near.i, e.shiftKey); }
        else if (e.ctrlKey || onCurve) { emit("add", valueAt(place)); held = edited = true; }
        return;
      }
      if (!place.dx && !place.dy) return;
      const by = [place.dx * span.value.x, place.dy * span.value.y];
      if (!held) return emit("pan", by);
      edited = true;
      emit("move", by);
    },
    end: () => { if (edited) emit("commit"); },
  });
}
// It takes these keys while the pointer is over it (data-takes-keys: main.js acceptsKey), but not from a field being
// edited; its region has the keyboard again after.
const REMOVE_KEYS = ["Delete", "Backspace", "x", "X"];
function onPointerEnter() {
  if (!document.activeElement?.matches("input, textarea")) root.value.focus({ preventScroll: true });
}
function onPointerLeave() {
  if (document.activeElement === root.value) root.value.parentElement.closest("[tabindex]")?.focus({ preventScroll: true });
}
function onKeydown(event) {
  if (!REMOVE_KEYS.includes(event.key) || props.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  emit("remove");
  emit("commit");
}
</script>

<template>
  <div
    ref="root" tabindex="-1" role="application" :aria-label="name" data-widget="curve" :data-takes-keys="REMOVE_KEYS.join(' ')"
    class="relative min-w-0 flex-1 cursor-crosshair touch-none select-none overflow-hidden rounded-md bg-wcol-text shadow-[inset_0_0_0_1px_var(--bl-wcol-outline)] outline-none"
    :class="disabled && 'opacity-50'" @pointerdown="onPointerDown" @pointerenter="onPointerEnter" @pointerleave="onPointerLeave" @keydown="onKeydown"
  >
    <svg class="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none" fill="none">
      <g class="stroke-wcol-outline"><path v-for="at in grid" :key="at" vector-effect="non-scaling-stroke" :d="`M${at} 0V100M0 ${at}H100`" /></g>
      <path :d="path" vector-effect="non-scaling-stroke" class="stroke-foreground" stroke-width="1.5" />
    </svg>
    <span
      v-for="(point, i) in state.points" :key="i" data-point :data-selected="point.selected || undefined"
      class="pointer-events-none absolute size-1.5 -translate-1/2 rounded-full ring-1 ring-wcol-outline" :class="point.selected ? 'bg-text-sel' : 'bg-muted-foreground'"
      :style="{ left: across(point.x) + '%', top: up(point.y) + '%' }"
    />
  </div>
</template>
