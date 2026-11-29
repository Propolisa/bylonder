<script setup>
// Blender's "Blender File View" window (wm_handler_fileselect_do opens it 800 by 600 at 1x scale; wider here, so the file
// list and the file name keep their room beside the two side regions): the File Browser area that mount(element) puts in it, and, when given, From Disk to bring in files from outside. Closing it emits close.
import { onBeforeUnmount, ref, watch } from "vue";
import { TooltipProvider } from "reka-ui";
import { Dialog, DialogContent, DialogTitle } from "@/editors/interface/components/ui/dialog";
import { Tip } from "@/editors/interface/components/ui/tooltip";
import BlIcon from "@/editors/interface/components/BlIcon.vue";

const props = defineProps({ title: String, mount: Function, fromDisk: Function });
const emit = defineEmits(["close"]);
const section = ref(null);
let area = null;
// The dialog's content renders after the window mounts.
watch(section, (element) => { if (element && !area) area = props.mount(element); }, { flush: "post" });
onBeforeUnmount(() => area?.dispose());
</script>

<template>
  <Dialog :open="true" @update:open="(open) => open || emit('close')">
    <!-- Keys go to the area under the pointer, as Blender's do, not to the window's first button. -->
    <DialogContent class="h-[min(calc(var(--bl-row)*30),calc(100dvh-24px))] max-w-[calc(var(--bl-row)*54)] gap-0 rounded-md p-0" :aria-describedby="undefined" @open-auto-focus.prevent>
      <DialogTitle class="relative flex h-(--bl-header-h) shrink-0 items-center justify-center bg-header text-sm font-normal">
        {{ title }}
        <TooltipProvider v-if="fromDisk">
          <Tip label="From Disk" text="Choose files on your computer: they are copied into the folder shown here and used.">
            <button type="button" class="absolute left-2 flex h-(--bl-row) items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" data-from-disk @click="fromDisk()">
              <BlIcon name="import" />From Disk...
            </button>
          </Tip>
        </TooltipProvider>
      </DialogTitle>
      <div ref="section" class="min-h-0 flex-1" />
    </DialogContent>
  </Dialog>
</template>
