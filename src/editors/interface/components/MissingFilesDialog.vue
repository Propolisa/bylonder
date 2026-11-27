<script setup>
// Find Missing Files (file.find_missing_files): what the open .blend misses, by kind and by name, and one way to find
// them all, a folder picked or dropped here. `search(source)` searches one ("pick", "remembered" or a drop's
// DataTransfer) and gives { found, missing } or null; the dialog stays open while files are still missing.
import { computed, ref } from "vue";
import { Button } from "./ui/button";
import BlIcon from "./BlIcon.vue";

const props = defineProps({ missing: Array, remembered: String, search: Function });
const emit = defineEmits(["done"]);
const missing = ref(props.missing), found = ref(0), busy = ref(false), over = ref(false), error = ref("");
const PLURAL = { Library: "libraries" };
const kinds = computed(() => Object.entries(Object.groupBy(missing.value, (ref) => ref.kind))
  .map(([kind, { length }]) => `${length} ${length > 1 ? PLURAL[kind] ?? kind.toLowerCase() + "s" : kind.toLowerCase()}`).join(", "));
const baseName = (path) => path.split(/[\\/]/).pop();

async function look(source) {
  busy.value = true;
  error.value = "";
  try {
    const result = await props.search(source);
    if (!result) return;
    found.value += result.found;
    missing.value = result.missing;
    if (!result.found) error.value = "None of the missing files are in that folder.";
    if (!missing.value.length) emit("done");
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
const drop = (e) => { over.value = false; look(e.dataTransfer); };
</script>

<template>
  <div class="bl-ui fixed inset-0 z-[2000] grid place-items-center bg-black/30" @pointerdown.self="emit('done')" @keydown.esc="emit('done')">
    <div role="dialog" aria-label="Find Missing Files"
      class="flex w-[420px] flex-col gap-3 rounded-md border bg-background p-3 text-sm text-foreground shadow-[var(--bl-shadow-popup)]"
      :class="over ? 'border-primary' : 'border-border'"
      @dragover.prevent="over = true" @dragleave="over = false" @drop.prevent="drop">
      <div class="flex items-center gap-2 font-semibold"><BlIcon name="file_folder" /> Find Missing Files</div>
      <p v-if="missing.length">This file uses {{ missing.length }} files that are not in the project: {{ kinds }}.
        Pick or drop the folder that holds them; Bylonder searches it and its subfolders and copies what it finds into the project.</p>
      <p v-else>Every external file this file uses is in the project.</p>
      <p v-if="found" class="text-muted-foreground">Found {{ found }} so far.</p>
      <ul v-if="missing.length" class="max-h-40 overflow-auto rounded border border-border px-2 py-1 font-mono text-xs text-muted-foreground">
        <li v-for="ref in missing" :key="ref.file" :title="ref.path" class="truncate">{{ ref.kind }}: {{ baseName(ref.path) }}</li>
      </ul>
      <p v-if="error" class="text-destructive">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <Button variant="ghost" @click="emit('done')">{{ missing.length ? "Not Now" : "Close" }}</Button>
        <Button v-if="remembered && missing.length" variant="secondary" :disabled="busy" @click="look('remembered')">Look in {{ remembered }}</Button>
        <Button v-if="missing.length" :disabled="busy" @click="look('pick')">{{ found ? "Choose Another Folder..." : "Choose Folder..." }}</Button>
      </div>
    </div>
  </div>
</template>
