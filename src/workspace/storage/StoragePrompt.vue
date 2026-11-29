<script setup>
// Where to keep files: one .blend on disk (opened, or saved as a new one), a folder on disk for external files and
// linked libraries, or this browser's storage, into which a folder can be uploaded when it fits. A folder and browser
// storage then show their .blend files in Blender's File Browser. Shown at the first save and from the top bar's place
// button.
import { computed, onMounted } from "vue";
import { TooltipProvider } from "reka-ui";
import BlIcon from "@/editors/interface/components/BlIcon.vue";
import { Tip } from "@/editors/interface/components/ui/tooltip";
import { canOpenFiles, canOpenFolders, freeSpace, megabytes, place, updateStorage } from "../place.js";

// saving: Save As, where the open file goes from now on.
defineProps({ notice: String, saving: Boolean });
const emit = defineEmits(["open", "saveAs", "folder", "browser", "upload"]);
onMounted(() => updateStorage().catch(() => {}));
const files = canOpenFiles(), folders = canOpenFolders();
const free = computed(() => (place.quota ? `${megabytes(freeSpace())} free` : "free space unknown"));
const current = computed(() => ({ file: `the file ${place.label}`, folder: `the folder ${place.label}`, opfs: "this browser" })[place.kind]);
const BUTTON = "flex h-(--bl-row) items-center gap-1.5 rounded-md bg-secondary px-2 text-secondary-foreground hover:bg-accent";
</script>

<template>
  <TooltipProvider>
    <section class="bl-ui flex flex-col gap-2 text-xs text-foreground" data-storage-prompt>
      <h3 class="m-0 text-sm font-semibold">{{ saving ? "Save As" : "Where to keep your files" }}</h3>
      <p v-if="!files" class="m-0 text-muted-foreground">This browser cannot open files on disk, so files are kept in its own storage.</p>
      <p v-else-if="saving" class="m-0 text-muted-foreground">Choose where this file is saved from now on.</p>
      <p v-else class="m-0 text-muted-foreground">Blender saves to a .blend file. Open one or save this scene as a new one.</p>
      <div v-if="files" class="flex flex-wrap gap-1.5">
        <Tip v-if="!saving" label="Open" text="Open a .blend on your disk. Saving writes to it.">
          <button type="button" :class="BUTTON" @click="emit('open')"><BlIcon name="file_blend" />Open...</button>
        </Tip>
        <Tip label="Save As" text="Save this scene as a new .blend on your disk.">
          <button type="button" :class="BUTTON" @click="emit('saveAs')"><BlIcon name="file_tick" />Save As...</button>
        </Tip>
      </div>
      <h4 class="m-0 mt-1 font-semibold">Advanced</h4>
      <div class="flex flex-wrap gap-1.5">
        <Tip v-if="folders" label="Folder" text="For external files and linked libraries. Then choose or save a .blend in it. Avoid huge or private folders such as your home.">
          <button type="button" :class="BUTTON" @click="emit('folder')"><BlIcon name="file_folder" />Folder...</button>
        </Tip>
        <Tip label="Browser Storage" text="Keep .blend files in this browser. Download one to keep a copy elsewhere.">
          <button type="button" :class="BUTTON" @click="emit('browser')"><BlIcon name="disk_drive" />Browser Storage...</button>
        </Tip>
        <Tip v-if="!saving && place.kind === 'opfs'" label="Upload Folder" :text="`Copy a folder from your disk into browser storage as a new project, when it fits (${free}).`">
          <button type="button" :class="BUTTON" @click="emit('upload')"><BlIcon name="import" />Upload Folder...</button>
        </Tip>
      </div>
      <p v-if="notice" class="m-0 text-error" role="status">{{ notice }}</p>
      <p v-else-if="place.chosen" class="m-0 text-muted-foreground" role="status">Files are kept in {{ current }}.</p>
    </section>
  </TooltipProvider>
</template>
