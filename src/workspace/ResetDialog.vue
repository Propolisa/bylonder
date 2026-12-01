<script setup>
import { ref } from "vue";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/editors/interface/components/ui/dialog";
import { Button } from "@/editors/interface/components/ui/button";
import { Checkbox } from "@/editors/interface/components/ui/checkbox";

const props = defineProps({ reset: Function, cancel: Function });
const open = defineModel("open", { default: true });
const projects = ref(false), resetting = ref(false);
const confirm = () => { resetting.value = true; props.reset(projects.value); };
const close = () => { open.value = false; props.cancel?.(); };
</script>

<template>
  <Dialog :open="open" @update:open="(v) => !v && !resetting && close()">
    <DialogContent class="max-w-md">
      <DialogHeader>
        <DialogTitle>Reset App</DialogTitle>
        <DialogDescription>
          Starts Bylonder clean: the settings and caches it keeps in this browser are deleted. Your projects, their media
          and recovery data are kept unless you choose otherwise.
        </DialogDescription>
      </DialogHeader>
      <div class="flex flex-col gap-4 px-4 pb-4">
        <label class="flex items-center gap-2">
          <Checkbox v-model="projects" :disabled="resetting" />
          Also delete my projects and their media
        </label>
        <p class="text-muted-foreground">This cannot be undone.</p>
        <div class="flex justify-end gap-2">
          <Button variant="secondary" :disabled="resetting" @click="close">Cancel</Button>
          <Button variant="destructive" :disabled="resetting" @click="confirm">{{ resetting ? "Resetting…" : "Reset App" }}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
