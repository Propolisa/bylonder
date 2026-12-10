<script setup>
// The open file in the top bar, as Blender's window title names it: an icon for where it lives (a click opens its menu),
// its name (click to rename) and a dot for whether it is saved. The words are in the tooltips.
import { computed, nextTick, ref } from "vue";
import { TooltipProvider } from "reka-ui";
import BlIcon from "@/editors/interface/components/BlIcon.vue";
import { Tip } from "@/editors/interface/components/ui/tooltip";
import { megabytes, place } from "../place.js";
import { timeAgo } from "../relative-time.js";
import { SHARED, SHARED_NOTE } from "../site-storage.js";

const props = defineProps({ file: { type: Object, required: true } });
const emit = defineEmits(["rename", "save", "place"]);

const editing = ref(false), field = ref(null), draft = ref("");
async function edit() {
  draft.value = props.file.name;
  editing.value = true;
  await nextTick();
  field.value?.select();
}
function commit() {
  if (!editing.value) return;
  editing.value = false;
  const name = draft.value.trim();
  if (name && name !== props.file.name) emit("rename", name);
}

const PLACES = {
  file: () => ({ icon: "file_blend", label: `Local File: ${place.label}`, tip: "Saved to this .blend on your disk. Click to change where files are kept.", to: "to the file" }),
  folder: () => ({ icon: "file_folder", label: `Local Folder: ${place.label}`, tip: "Saved to this folder on your disk. Click to change where files are kept.", to: "to the folder" }),
  opfs: () => ({ icon: "disk_drive", label: "Browser Storage", tip: `Kept in this browser${place.quota ? `, ${megabytes(place.usage)} of ${megabytes(place.quota)} used` : ""}. Click to download a .blend or change where files are kept.`, to: "in this browser" }),
};
const shared = (w) => (SHARED && place.kind === "opfs" && !place.reconnect ? { ...w, icon: "error", tip: w.tip + SHARED_NOTE } : w);
const where = computed(() => shared(place.reconnect
  ? { icon: "error", label: `Reconnect ${place.reconnect}`, tip: `The browser asks again for access to ${place.reconnect}. Click to allow it.`, to: PLACES[place.kind]().to }
  : place.chosen ? PLACES[place.kind]()
  : { icon: "file_blank", label: "Not Saved Yet", tip: "This file has no place yet. Click to choose where it is saved; Ctrl S asks too.", to: "where you choose" }));
const saved = computed(() => (props.file.savedAt ? ` Last saved ${timeAgo(props.file.savedAt)}.` : ""));
const status = computed(() => ({
  saved: { label: "Saved", dot: "bg-status-done", tip: `Everything is saved ${where.value.to}.${saved.value}` },
  unsaved: { label: "Unsaved Changes", dot: "bg-status-partial", tip: `Click or press Ctrl S to save them ${where.value.to}.${saved.value}` },
  saving: { label: "Saving", dot: "bg-primary", tip: "Writing the changes now." },
  error: { label: "Not Saved", dot: "bg-error", tip: props.file.error },
})[props.file.state]);
const BUTTON = "flex h-(--bl-row) min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground";
</script>

<template>
  <TooltipProvider>
    <div class="bl-ui flex min-w-0 items-center gap-0.5 text-xs" data-file-title>
      <Tip :label="where.label" :text="where.tip">
        <button type="button" :class="[BUTTON, place.reconnect && 'bg-primary text-primary-foreground hover:bg-primary']" :aria-label="where.label" :data-place="place.kind"
          @click="(e) => emit('place', e.currentTarget)">
          <BlIcon :name="where.icon" />
        </button>
      </Tip>
      <input v-if="editing" ref="field" v-model="draft" aria-label="File name" class="h-(--bl-row) w-48 min-w-0 rounded-md bg-input px-1.5 text-foreground outline-none"
        @keydown.enter.prevent="commit" @keydown.esc.prevent="editing = false" @blur="commit">
      <Tip v-else label="File Name" text="Click to rename the file.">
        <button type="button" :class="[BUTTON, 'text-foreground']" :aria-label="`File ${file.name}`" data-file-name @click="edit">
          <span class="max-w-64 truncate">{{ file.name }}</span>
        </button>
      </Tip>
      <Tip :label="status.label" :text="status.tip">
        <button type="button" :class="BUTTON" :data-save-state="file.state" :data-saved-at="file.savedAt" :aria-label="status.label" @click="emit('save')">
          <span class="size-2 rounded-full" :class="status.dot" />
        </button>
      </Tip>
    </div>
  </TooltipProvider>
</template>
