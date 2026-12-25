<script setup>
// Where a file is opened from or saved to: one .blend on disk, a folder on disk for external files and linked
// libraries, or this browser's storage, into which a folder can be uploaded when it fits. A folder and browser storage
// then show their .blend files in Blender's File Browser. Titled by what asked for it (MODES): File > Open, the first
// Save, File > Save As, or the top bar's place icon.
import { computed, onMounted } from "vue";
import { TooltipProvider } from "reka-ui";
import BlIcon from "@/editors/interface/components/BlIcon.vue";
import { Tip } from "@/editors/interface/components/ui/tooltip";
import { canOpenFiles, canOpenFolders, freeSpace, megabytes, place, updateStorage } from "../place.js";
import { install, installable } from "../install.js";
import { SHARED, SHARED_NOTE } from "../site-storage.js";

const MODES = {
  open: { title: "Open", intro: "Open a .blend file. Saving writes back to it.", open: true },
  save: { title: "Save", intro: "Choose where this file is saved.", save: "Save..." },
  saveAs: { title: "Save As", intro: "Choose where this file is saved from now on.", save: "Save As..." },
  place: { title: "Where to keep your files", intro: "Blender saves to a .blend file. Open one or save this scene as a new one.", open: true, save: "Save As...", upload: true },
};
const props = defineProps({ notice: String, mode: { type: String, default: "place" } });
const emit = defineEmits(["open", "saveAs", "folder", "browser", "upload"]);
onMounted(() => updateStorage().catch(() => {}));
const files = canOpenFiles(), folders = canOpenFolders();
const asked = computed(() => MODES[props.mode]);
const verb = computed(() => (asked.value.save ? "save" : "choose"));
const free = computed(() => (place.quota ? `${megabytes(freeSpace())} free` : "free space unknown"));
const current = computed(() => ({ file: `the file ${place.label}`, folder: `the folder ${place.label}`, opfs: "this browser" })[place.kind]);
const BUTTON = "flex h-(--bl-row) items-center gap-1.5 rounded-md bg-secondary px-2 text-secondary-foreground hover:bg-accent";
</script>

<template>
  <TooltipProvider>
    <!-- The dialog focuses the section, not a button whose tooltip would open over it. -->
    <section class="bl-ui flex flex-col gap-2 text-xs text-foreground outline-none" tabindex="-1" autofocus data-storage-prompt>
      <h3 class="m-0 text-sm font-semibold">{{ asked.title }}</h3>
      <p class="m-0 text-muted-foreground">{{ files || asked.open ? asked.intro : "This browser cannot save files on disk, so files are kept in its own storage." }}</p>
      <p v-if="SHARED" class="m-0 text-status-partial" data-shared-storage>{{ SHARED_NOTE.trim() }}</p>
      <div v-if="installable && files" class="flex flex-wrap items-center gap-1.5 rounded-md bg-muted p-1.5" data-install-offer data-bylonder>
        <span class="flex-1 text-muted-foreground">Install Bylonder first to keep access to your files and folders between visits.</span>
        <Tip label="Install" text="Install Bylonder as an app. It keeps the files and folders you allow, so it asks once.">
          <button type="button" :class="BUTTON" @click="install"><BlIcon name="BYLONDER" />Install</button>
        </Tip>
      </div>
      <div v-if="asked.open || (files && asked.save)" class="flex flex-wrap gap-1.5">
        <Tip v-if="asked.open" label="Open" text="Open a .blend from your disk. Saving writes to it.">
          <button type="button" :class="BUTTON" @click="emit('open')"><BlIcon name="file_blend" />Open .blend...</button>
        </Tip>
        <Tip v-if="files && asked.save" :label="asked.save.slice(0, -3)" text="Save this scene as a .blend on your disk. Saving writes to it.">
          <button type="button" :class="BUTTON" @click="emit('saveAs')"><BlIcon name="file_tick" />{{ asked.save }}</button>
        </Tip>
      </div>
      <h4 class="m-0 mt-1 font-semibold">Advanced</h4>
      <div class="flex flex-wrap gap-1.5">
        <Tip v-if="folders" label="Folder" :text="`For external files and linked libraries: ${verb} a .blend in a folder in Blender's File Browser. Avoid huge or private folders such as your home.`">
          <button type="button" :class="BUTTON" @click="emit('folder')"><BlIcon name="file_folder" />Folder...</button>
        </Tip>
        <Tip label="Browser Storage" :text="`${verb === 'save' ? 'Save' : 'Choose'} a .blend kept in this browser, in Blender's File Browser. Download one to keep a copy elsewhere.`">
          <button type="button" :class="BUTTON" @click="emit('browser')"><BlIcon name="disk_drive" />Browser Storage...</button>
        </Tip>
        <Tip v-if="asked.upload && place.kind === 'opfs'" label="Upload Folder" :text="`Copy a folder from your disk into browser storage as a new project, when it fits (${free}).`">
          <button type="button" :class="BUTTON" @click="emit('upload')"><BlIcon name="import" />Upload Folder...</button>
        </Tip>
      </div>
      <p v-if="notice" class="m-0 text-error" role="status">{{ notice }}</p>
      <p v-else-if="place.chosen" class="m-0 text-muted-foreground" role="status">Files are kept in {{ current }}.</p>
    </section>
  </TooltipProvider>
</template>
