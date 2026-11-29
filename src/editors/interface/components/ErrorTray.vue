<script setup>
// The error tray's toasts (windowmanager/wm-errors.js), newest on top: a click opens the Info log, the arrow the stack.
// Bylonder's own errors carry its icon, Blender's reports Blender's.
import { ref } from "vue";
import { TooltipProvider } from "reka-ui";
import BlIcon from "./BlIcon.vue";
import { Button } from "./ui/button";
import { Tip } from "./ui/tooltip";

const props = defineProps({ state: Object, showLog: Function, reload: Function, reset: Function });
const open = ref(new Set());
const toggle = (id) => (open.value.has(id) ? open.value.delete(id) : open.value.add(id));
const dismiss = (entry) => props.state.entries.splice(props.state.entries.indexOf(entry), 1);
const clearMore = () => { props.state.more = 0; props.showLog(); };
</script>

<template>
  <TooltipProvider>
    <div v-if="state.entries.length || state.more" class="bl-ui fixed right-2 bottom-10 z-50 flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-1" role="log" aria-label="Errors" data-error-tray>
      <div v-for="entry in state.entries" :key="entry.id" class="rounded-md border border-border bg-popover text-xs text-popover-foreground shadow-lg" data-error>
        <div class="flex items-start gap-1.5 p-1.5">
          <BlIcon :name="entry.kind === 'report' ? 'error' : 'bylonder'" class="mt-0.5 shrink-0" />
          <Tip label="Show in Info" text="Opens the Info log, which keeps every report and error.">
            <button type="button" class="min-w-0 flex-1 cursor-pointer text-left" :class="open.has(entry.id) ? 'break-words' : 'line-clamp-2'" @click="showLog()">
              {{ entry.message }}
            </button>
          </Tip>
          <span v-if="entry.count > 1" class="shrink-0 rounded bg-error px-1 text-error-foreground" :aria-label="`${entry.count} times`">{{ entry.count }}</span>
          <Tip v-if="entry.stack" :label="open.has(entry.id) ? 'Hide Details' : 'Details'">
            <Button variant="ghost" size="icon" class="size-5 shrink-0" @click="toggle(entry.id)">
              <BlIcon :name="open.has(entry.id) ? 'disclosure_tri_down' : 'disclosure_tri_right'" />
            </Button>
          </Tip>
          <Tip label="Dismiss">
            <Button variant="ghost" size="icon" class="size-5 shrink-0" @click="dismiss(entry)"><BlIcon name="panel_close" /></Button>
          </Tip>
        </div>
        <pre v-if="open.has(entry.id)" class="max-h-40 overflow-auto border-t border-border p-1.5 text-[0.9em] whitespace-pre-wrap text-muted-foreground">{{ entry.stack }}</pre>
        <div v-if="entry === state.entries.find((e) => e.kind === 'trap')" class="flex flex-wrap items-center justify-end gap-1 border-t border-border p-1.5">
          <span class="w-full text-muted-foreground">Blender's module stopped. Reload; File > Recover has your autosave.</span>
          <Tip label="Reload" text="Restarts the app on your project as last saved.">
            <Button size="sm" @click="reload()"><BlIcon name="file_refresh" />Reload</Button>
          </Tip>
          <Tip label="Reset App" text="As Help > Reset App: deletes the projects and settings kept in this browser, after asking.">
            <Button size="sm" variant="secondary" @click="reset()">Reset App...</Button>
          </Tip>
        </div>
      </div>
      <button v-if="state.more" type="button" class="bl-ui cursor-pointer self-end text-xs text-muted-foreground hover:text-foreground" @click="clearMore">
        {{ state.more }} more in the Info log
      </button>
    </div>
  </TooltipProvider>
</template>
