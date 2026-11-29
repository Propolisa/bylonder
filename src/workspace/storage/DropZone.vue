<script setup>
// The highlight while files from disk are dragged over the app, its scene windows included (watch(window) for each).
import { ref } from "vue";
import BlIcon from "@/editors/interface/components/BlIcon.vue";

const emit = defineEmits(["drop"]);
const over = ref(false);
const carriesFiles = (e) => e.dataTransfer?.types.includes("Files");
function enter(e) {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  over.value = true;
}
// A drag that leaves the page or ends elsewhere hides it.
window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) over.value = false; });
window.addEventListener("dragend", () => (over.value = false));
const watch = (target) => target.addEventListener("dragenter", enter);
watch(window);
defineExpose({ watch });
function drop(e) {
  over.value = false;
  if (e.dataTransfer.files.length) emit("drop", { files: [...e.dataTransfer.files], x: e.clientX, y: e.clientY });
}
</script>

<template>
  <div v-if="over" class="bl-ui fixed inset-0 z-50 flex items-center justify-center bg-background/60 p-4" data-drop-zone
    @dragover.prevent @dragleave.self="over = false" @drop.prevent="drop">
    <div class="pointer-events-none flex size-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-primary/10 text-sm text-foreground">
      <BlIcon name="import" />
      <span class="font-semibold">Drop to open or import</span>
      <span class="text-xs text-muted-foreground">A .blend opens, links or appends. Images and models are imported. Files dropped together are kept side by side.</span>
    </div>
  </div>
</template>
