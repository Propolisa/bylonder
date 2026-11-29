<script setup>
// A control's tooltip: its name, then one line on what it does, shown on hover or Tab, not on a focus a dialog gives. Inside
// a modal <dialog> it shows in the dialog, which a parent names by providing "tipPortal".
import { inject } from "vue";
import { TooltipRoot, TooltipTrigger } from "reka-ui";
import TooltipContent from "./TooltipContent.vue";

defineProps({ label: { type: String, required: true }, text: String, side: { type: String, default: "bottom" } });
const to = inject("tipPortal", "body");
</script>

<template>
  <TooltipRoot :delay-duration="400" disable-hoverable-content ignore-non-keyboard-focus>
    <TooltipTrigger as-child><slot /></TooltipTrigger>
    <TooltipContent :side="side" :to="to">
      <div data-tip>
        <div class="font-semibold">{{ label }}</div>
        <div v-if="text" class="text-muted-foreground">{{ text }}</div>
      </div>
    </TooltipContent>
  </TooltipRoot>
</template>
