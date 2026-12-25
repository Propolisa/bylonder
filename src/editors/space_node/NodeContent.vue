<script setup>
// What a node's block drew (node-drawing.js): its shapes, the layouts Blender placed in it, its labels and the buttons
// beside them (the collapse arrow, a panel's header and check box).
import { onBeforeMount, onBeforeUpdate } from "vue";
import NodeShapes from "./NodeShapes.vue";
import { BlockView } from "@/editors/interface/block-view.js";

const CHECKBOX = 14;
const props = defineProps({ content: { type: Object, required: true }, ui: { type: Object, required: true } });
const at = ({ x, y, w, h }) => ({ left: x + "px", top: y + "px", width: w + "px", height: h + "px", lineHeight: h + "px" });
const units = ({ x, y, w }) => ({ left: `calc(var(--bl-row) * ${x})`, top: `calc(var(--bl-row) * ${y})`, width: `calc(var(--bl-row) * ${w})` });
// A widget that reads its data from Blender's button needs it alive as it draws.
const reading = () => { if (props.content.reads) props.ui.live(); };
onBeforeMount(reading);
onBeforeUpdate(reading);
</script>

<template>
  <NodeShapes :shapes="content.shapes" :scale="content.scale" />
  <span v-for="(label, i) in content.labels" :key="'label' + i" class="bl-node-label absolute truncate" :class="label.inactive && 'opacity-50'" :style="at(label)">{{ label.text }}</span>
  <div v-for="(tree, i) in content.trees" :key="i" class="bl-area-layout absolute flex flex-col" :style="units(tree)"><BlockView :tree="tree" :ui="ui" /></div>
  <div class="bl-area-layout">
    <template v-for="(press, i) in content.presses" :key="i">
      <input v-if="press.type === CHECKBOX" type="checkbox" class="bl-check absolute" :checked="press.selected" :title="press.tip" :style="{ left: press.x + 'px', top: press.y + 3 + 'px' }" @change="ui.press(press, $event)" />
      <button v-else type="button" class="absolute" :title="press.tip" :style="at(press)" @click="ui.press(press, $event)" />
    </template>
  </div>
  <i v-for="socket in content.sockets" :key="socket.key" class="absolute size-0" :data-socket="socket.key" :style="{ left: socket.x + 'px', top: socket.y + 'px' }" />
</template>
