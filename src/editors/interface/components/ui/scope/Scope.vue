<script setup>
// Blender's scopes (interface_draw.cc ui_draw_but_HISTOGRAM, _WAVEFORM and _VECTORSCOPE).
//   type: HISTOGRAM, WAVEFORM or VECTORSCOPE; state: button-data.js's: a histogram's channels, or clouds of points
import { computed, onMounted, onUpdated, ref } from "vue";

const props = defineProps({ type: String, state: Object, name: String });

const COLORS = { luma: "--bl-text", a: "--bl-text", r: "--bl-axis-x", g: "--bl-axis-y", b: "--bl-axis-z" };
const canvas = ref(null), root = ref(null);
const line = (values) => values.map((value, i) => `${i ? "L" : "M"}${(i * 100) / (values.length - 1)} ${100 - value * 100}`).join("");
const channels = computed(() => (props.state.channels ?? []).map(({ name, values }) => ({ name, d: props.state.line ? line(values) : `${line(values)}L100 100L0 100Z` })));

// A waveform's points stand across and up the scope (its channels side by side in a parade); a vectorscope's around it.
function draw() {
  const { clientWidth: width, clientHeight: height } = root.value, context = canvas.value?.getContext("2d");
  if (!context || !width || !height) return;
  Object.assign(canvas.value, { width, height });
  const style = getComputedStyle(root.value), { clouds, parade } = props.state, around = props.type === "VECTORSCOPE", size = Math.min(width, height);
  context.globalAlpha = 0.5;
  clouds.forEach(({ name, points }, k) => {
    context.fillStyle = style.getPropertyValue(COLORS[name]);
    const share = parade ? width / clouds.length : width, from = parade ? k * share : 0;
    for (let i = 0; i < points.length; i += 2) {
      const [x, y] = [points[i], points[i + 1]];
      context.fillRect(around ? width / 2 + x * size : from + x * share, around ? height / 2 - y * size : (1 - y) * height, 1, 1);
    }
  });
}
onMounted(draw);
onUpdated(draw);
</script>

<template>
  <div ref="root" role="img" :aria-label="name" :data-widget="type.toLowerCase()" class="relative min-w-0 flex-1 overflow-hidden rounded-md bg-wcol-text shadow-[inset_0_0_0_1px_var(--bl-wcol-outline)]">
    <svg v-if="type === 'HISTOGRAM'" class="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none">
      <path v-for="{ name: channel, d } in channels" :key="channel" :d="d" vector-effect="non-scaling-stroke" :style="state.line ? { fill: 'none', stroke: `var(${COLORS[channel]})` } : { fill: `var(${COLORS[channel]})`, opacity: 0.5, mixBlendMode: 'screen' }" />
    </svg>
    <canvas v-else ref="canvas" class="absolute inset-0 size-full" />
    <span v-if="type === 'VECTORSCOPE'" class="pointer-events-none absolute left-1/2 top-1/2 aspect-square h-full max-w-full -translate-1/2 rounded-full border border-wcol-outline" />
  </div>
</template>
