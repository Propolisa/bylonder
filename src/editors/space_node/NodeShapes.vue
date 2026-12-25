<script setup>
// Shapes Blender drew (region-draw.js), from their origin, in region pixels with y up; linkScale: what its links' thickness is times.
import { onMounted, ref, watch } from "vue";
import { drawRecording } from "@/editors/interface/region-draw.js";
import { SvgContext } from "@/editors/interface/svg-context.js";

const props = defineProps({ shapes: { type: Array, required: true }, scale: { type: Number, default: 1 }, linkScale: { type: Number, default: 1 } });
const svg = ref(null);
const draw = () => {
  const ctx = new SvgContext(1, 1);
  drawRecording(ctx, { draw: props.shapes }, { height: 0, linkScale: props.linkScale });
  ctx.flush(svg.value);
};
onMounted(draw);
watch(() => [props.shapes, props.linkScale], draw, { flush: "post" });
</script>

<template>
  <svg ref="svg" class="absolute left-0 top-0 origin-top-left overflow-visible" :style="scale !== 1 && { transform: `scale(${scale})` }" />
</template>
