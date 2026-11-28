<script setup>
// An Export area (export-view.js): its header (the mode's menu, Live or Static, Controls, the window) and its body, a
// Package page in a frame or a game's canvas, or a note while it is in a window of its own.
import { onBeforeUnmount, ref, watch } from "vue";
import BlIcon from "../interface/components/BlIcon.vue";
import { Button } from "../interface/components/ui/button";
import { openMenu } from "../interface/menu.js";

const props = defineProps({ area: Object, view: Object, canvas: Object, header: Object, modes: Array, evaluations: Array });
const emit = defineEmits(["mode", "live", "controls", "regenerate", "popOut", "dock", "play", "pause", "stop", "reset", "evaluation"]);
const host = ref(null);
const label = (id) => props.modes.find(([mode]) => mode === id)?.[1];
// The mode's menu, as the 3D View's Object Mode menu.
const modeMenu = (event) => openMenu(props.modes.map(([id, name, description]) => ({ label: name, icon: "BYLONDER", note: description,
  checked: () => props.area.mode === id, run: () => emit("mode", id) })), event.currentTarget);
// The game takes keys while its canvas has focus; until a click gives it focus, the area says so. A touch screen has no
// such step: a finger on the game is the game's input at once.
const focused = ref(false), touchScreen = window.matchMedia?.("(pointer: coarse)").matches;
const focus = () => { focused.value = true; }, blur = () => { focused.value = false; };
// The run's canvas in the area, unless the area is in a window of its own (export-view.js moves it there).
const attach = (canvas, old) => {
  old?.removeEventListener("focus", focus);
  old?.removeEventListener("blur", blur);
  if (old && old !== canvas && old.parentElement === host.value) old.remove();
  focused.value = false;
  if (!canvas || !host.value || props.area.outside) return;
  host.value.prepend(canvas);
  canvas.addEventListener("focus", focus);
  canvas.addEventListener("blur", blur);
};
watch(() => [props.canvas, props.area.outside, host.value], ([canvas], [old] = []) => attach(canvas, old), { flush: "post" });
onBeforeUnmount(() => attach(null, props.canvas));
</script>

<template>
  <Teleport :to="header">
    <div class="bl-ui flex min-w-0 flex-1 items-center gap-2 text-sm text-foreground select-none">
      <Button size="sm" variant="secondary" data-blender="EXPORT_mode" title="The Export editor's mode" @click="modeMenu">
        <BlIcon name="BYLONDER" /><span>{{ label(area.mode) }}</span><BlIcon name="DOWNARROW_HLT" />
      </Button>
      <span class="flex items-center gap-0.5">
        <Button size="sm" :variant="area.live ? 'default' : 'secondary'" title="Edits reach the page as you make them" @click="!area.live && emit('live', true)">Live</Button>
        <Button size="sm" :variant="area.live ? 'secondary' : 'default'" title="The page stays as it was exported" @click="area.live && emit('live', false)">Static</Button>
      </span>
      <Button v-if="!area.live" size="sm" variant="secondary" :disabled="view.busy" title="Export the scene again" @click="emit('regenerate')">Regenerate</Button>
      <Button size="sm" :variant="area.controls ? 'default' : 'secondary'" title="Include the exported page's control panel" @click="emit('controls', !area.controls)">Controls</Button>
      <Button size="sm" variant="secondary" :title="area.outside ? 'Bring the page back into this area' : 'Pull the page out into a window of its own'"
        @click="emit(area.outside ? 'dock' : 'popOut')">
        <BlIcon :name="area.outside ? 'FULLSCREEN_EXIT' : 'WINDOW'" /><span>{{ area.outside ? "Dock" : "Window" }}</span>
      </Button>
      <template v-if="area.mode === 'GAME'">
        <Button size="sm" variant="secondary" :disabled="view.busy || (view.running && !view.paused)" title="Play the scene as an exported page runs it" @click="emit(view.running ? 'pause' : 'play')">
          <BlIcon name="PLAY" />
        </Button>
        <Button size="sm" variant="secondary" :disabled="!view.running || view.paused" title="Pause the game" @click="emit('pause')"><BlIcon name="PAUSE" /></Button>
        <Button size="sm" variant="secondary" :disabled="!view.running || view.busy" title="Stop the game and free what it uses" aria-label="Stop" @click="emit('stop')">
          <BlIcon name="SNAP_FACE" />
        </Button>
        <Button size="sm" variant="secondary" :disabled="!view.running || view.busy" title="Reset the game to the scene as it is now" @click="emit('reset')">Reset</Button>
        <span class="flex items-center gap-0.5" title="Which modifier stack the game's package evaluates (the scene's export setting)">
          <Button v-for="[id, name, description] in evaluations" :key="id" size="sm" :variant="view.evaluation === id ? 'default' : 'secondary'" :disabled="view.busy"
            :title="description" @click="view.evaluation !== id && emit('evaluation', id)">{{ name }}</Button>
        </span>
      </template>
      <span class="truncate text-muted-foreground">{{ view.status }}</span>
      <span v-if="view.shared" class="ml-auto truncate text-muted-foreground">{{ view.shared }}</span>
    </div>
  </Teleport>
  <div v-if="area.outside" class="bl-ui flex h-full flex-col items-center justify-center gap-2 bg-background p-4 text-muted-foreground">
    <span>The page is in a window of its own.</span>
    <Button size="sm" variant="secondary" @click="emit('dock')">Dock back</Button>
  </div>
  <div v-else-if="area.mode === 'PACKAGE'" class="bl-ui flex h-full flex-col bg-background text-foreground">
    <iframe v-if="view.url" :src="view.url" title="Export" class="min-h-0 flex-1 border-0" />
    <p v-else class="p-4 text-muted-foreground">{{ view.busy ? view.status || "Exporting the scene" : view.status }}</p>
  </div>
  <!-- The whole area is the game's: the window's touch layer leaves its fingers alone (wm-touch.js). -->
  <div v-else ref="host" class="bl-ui relative h-full bg-background text-foreground" data-game-input>
    <!-- While Play exports, its status shows here too: in Focus Mode the header is hidden. -->
    <p v-if="!view.running" class="absolute inset-0 p-4 text-muted-foreground">{{ view.busy ? view.status || "Exporting the scene" : "Play runs the scene as File > Export > JavaScript ships it; edits reach it as you make them." }}</p>
    <button v-else-if="!focused && !touchScreen" type="button" class="absolute inset-0 flex items-center justify-center bg-background/40 text-foreground"
      @pointerdown.prevent="canvas.focus()">
      <span class="rounded-sm bg-background/80 px-3 py-1.5">Click to play</span>
    </button>
  </div>
</template>
