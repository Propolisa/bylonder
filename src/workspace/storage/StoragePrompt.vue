<script setup>
// Where to keep files: a folder on disk (picked or made in the picker), or this browser's storage, into which a folder
// can be uploaded when it fits. Shown on the first visit's splash and from the top bar's place button.
import { computed, onMounted } from "vue";
import { TooltipProvider } from "reka-ui";
import BlIcon from "@/editors/interface/components/BlIcon.vue";
import { Tip } from "@/editors/interface/components/ui/tooltip";
import { canOpenFolders, freeSpace, megabytes, place, updateStorage } from "../place.js";

defineProps({ notice: String });
const emit = defineEmits(["folder", "browser", "upload"]);
onMounted(() => updateStorage().catch(() => {}));
const folders = canOpenFolders();
const free = computed(() => (place.quota ? `${megabytes(freeSpace())} free` : "free space unknown"));
const current = computed(() => (place.kind === "folder" ? `Local Folder: ${place.label}` : "Browser Storage"));
const BUTTON = "flex h-(--bl-row) items-center gap-1.5 rounded-md bg-secondary px-2 text-secondary-foreground hover:bg-accent";
</script>

<template>
  <TooltipProvider>
    <section class="bl-ui flex flex-col gap-2 text-xs text-foreground" data-storage-prompt>
      <h3 class="m-0 text-sm font-semibold">Where to keep your files</h3>
      <p class="m-0 text-muted-foreground">
        For big projects with external resources and linked libraries, choose a folder (or create one and choose it) where everything will be stored.
        For safety, avoid giving access to huge or private folders like your home or Documents.
      </p>
      <p v-if="!folders" class="m-0 text-muted-foreground">This browser cannot open folders on disk, so files are kept in its own storage.</p>
      <div class="flex flex-wrap gap-1.5">
        <Tip v-if="folders" label="Choose Folder" text="Keep files in a folder on your disk. The picker can create a new one.">
          <button type="button" :class="BUTTON" @click="emit('folder')"><BlIcon name="file_folder" />Choose Folder...</button>
        </Tip>
        <Tip label="Use Browser Storage" text="Keep files in this browser. Download a .blend to keep a copy elsewhere.">
          <button type="button" :class="BUTTON" @click="emit('browser')"><BlIcon name="disk_drive" />Use Browser Storage</button>
        </Tip>
        <Tip v-if="place.kind === 'opfs'" label="Upload Folder" :text="`Copy a folder from your disk into browser storage as a new project, when it fits (${free}).`">
          <button type="button" :class="BUTTON" @click="emit('upload')"><BlIcon name="import" />Upload Folder...</button>
        </Tip>
      </div>
      <p v-if="notice" class="m-0 text-error" role="status">{{ notice }}</p>
      <p v-else-if="place.chosen" class="m-0 text-muted-foreground" role="status">Files are kept in {{ current }}.</p>
    </section>
  </TooltipProvider>
</template>
