<script setup>
// A node's buttons as Blender lays them out (node-buttons.js), in the node: what they measure is the node's height.
import { onBeforeUnmount, onBeforeUpdate, onMounted, ref } from "vue";
import { BlockView } from "@/editors/interface/block-view.js";
import "@/editors/interface/layout-view.css";

const props = defineProps({ layout: { type: Object, required: true }, tree: { type: Object, required: true } });
const emit = defineEmits(["measured"]);
const root = ref(null);
const observer = new ResizeObserver(() => {
  const height = root.value?.offsetHeight;
  if (!height || height === props.layout.height) return;
  props.layout.height = height;
  emit("measured");
});
props.layout.drawing();
onBeforeUpdate(() => props.layout.drawing());
onMounted(() => observer.observe(root.value));
onBeforeUnmount(() => observer.disconnect());
</script>

<template>
  <div ref="root" class="w-full py-0.5" @pointerdown.stop @dblclick.stop>
    <BlockView :tree="tree" :ui="layout.ui" />
  </div>
</template>
