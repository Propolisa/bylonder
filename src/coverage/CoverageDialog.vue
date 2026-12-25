<script setup>
import { computed, nextTick, ref, shallowRef } from "vue";
import { TreeItem, TreeRoot } from "reka-ui";
import { marked } from "marked";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/editors/interface/components/ui/dialog";
import { TooltipProvider } from "@/editors/interface/components/ui/tooltip";
import { Input } from "@/editors/interface/components/ui/input";
import { Button } from "@/editors/interface/components/ui/button";
import BlIcon from "@/editors/interface/components/BlIcon.vue";
import CoverageBar from "./CoverageBar.vue";
import { STATUS, coverage, works } from "./coverage.js";
import { AREA_ICONS, KIND_ICONS, KIND_LABELS, percent, plainCounts } from "./format.js";

const open = defineModel("open", { default: true });
const data = shallowRef(null);
const query = ref("");
const filter = ref("all");
const area = ref(null);
const expanded = ref([]);
const selected = ref(null);
const logo = import.meta.env.BASE_URL + "logo/bylonder.svg";

const LAYERS = {
  surface: () => import("./blender-surface.json"),
  module: () => import("./module.json"),
  observed: () => import("./observed.json"),
  seam: () => import("./seam.json"),
  web: () => import("./web.json"),
  policy: () => import("../windowmanager/operator-policy.json"),
  notes: () => import("../../docs/blender-coverage.md?raw"),
};
Promise.all(Object.entries(LAYERS).map(async ([name, load]) => [name, (await load()).default]))
  .then((layers) => (data.value = coverage(Object.fromEntries(layers))));
const blender = computed(() => data.value?.blender);
const unexplained = computed(() => data.value.bylonder.overrides.filter((row) => !row.reason).length);

const FILTERS = {
  all: { label: "All", test: () => true },
  works: { label: "Available", test: (n) => works(n.status) },
  withheld: { label: "Withheld", test: (n) => n.status === "withheld" },
  fails: { label: "Fails", test: (n) => n.status === "fails" },
  absent: { label: "Absent", test: (n) => n.status === "absent" },
  bylonder: { label: "Bylonder's", test: (n) => !!n.own },
  notes: { label: "Notes", test: (n) => !!n.note },
};
const COLORS = { ran: "bg-status-done", available: "bg-status-alt", withheld: "bg-status-partial", fails: "bg-status-partial", absent: "bg-status-track", web: "bg-transparent border border-border" };

const share = ({ counts, total }) => (counts.ran + counts.available) / (total || 1);
const areas = computed(() => [...(blender.value?.tree ?? [])].sort((a, b) => share(b) - share(a) || b.total - a.total));
const roots = computed(() => (area.value ? [area.value] : blender.value?.tree ?? []));
const filtering = computed(() => query.value.trim() !== "" || filter.value !== "all");

// The tree as shown: wrappers over coverage nodes, pruned to matches and their ancestors while filtering.
const items = computed(() => {
  const text = query.value.trim().toLowerCase();
  const keep = (n) => (!text || n.l?.toLowerCase().includes(text) || n.id.toLowerCase().includes(text)) && FILTERS[filter.value].test(n);
  const wrap = (n) => {
    const c = n.c?.map(wrap).filter(Boolean);
    return !filtering.value || keep(n) || c?.length ? { node: n, c: c?.length ? c : undefined } : null;
  };
  return roots.value.map(wrap).filter(Boolean);
});
const MAX_AUTO_EXPANDED = 400;
const shownExpanded = computed(() => {
  if (!filtering.value) return expanded.value;
  const keys = [];
  const walk = (w) => { if (w.c && keys.length < MAX_AUTO_EXPANDED) { keys.push(w.node.path); w.c.forEach(walk); } };
  items.value.forEach(walk);
  return keys;
});
const setExpanded = (keys) => { if (!filtering.value) expanded.value = keys; };

const notesHtml = (note) => marked.parseInline(note.text);
const ownText = ({ own }) => `${own.kind === "override" ? "Bylonder's own" : "Bylonder adds entries"}${own.reason ? `: ${own.reason}.` : "."}`;
const chooseArea = (a) => { area.value = a; expanded.value = a ? [a.path] : []; selected.value = null; };

async function reveal(node) {
  query.value = "";
  filter.value = "all";
  if (area.value && !node.path.startsWith(area.value.path + "/")) area.value = null;
  expanded.value = [...new Set([...expanded.value, ...node.ancestors.map((a) => a.path)])];
  selected.value = node.path;
  await nextTick();
  document.querySelector(`[data-coverage-key="${node.path}"]`)?.scrollIntoView({ block: "center" });
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="h-[min(880px,calc(100dvh-24px))] max-w-6xl">
      <TooltipProvider :delay-duration="300">
        <DialogHeader class="flex-row items-center gap-3">
          <img :src="logo" alt="" class="size-8 shrink-0" />
          <div class="min-w-0">
            <DialogTitle>Blender Coverage</DialogTitle>
            <DialogDescription>
              What Blender's own code does here of Blender {{ blender?.version ?? "" }}'s menus, panels, operators and key bindings, read from Blender itself, and
              apart from it what Bylonder runs in its place. Notes come from docs/blender-coverage.md.
            </DialogDescription>
          </div>
        </DialogHeader>
        <div v-if="!data" class="p-6 text-muted-foreground">Reading Blender's interface…</div>
        <div v-else class="grid min-h-0 flex-1 grid-rows-[auto_1fr] md:grid-cols-[340px_1fr] md:grid-rows-1">
          <aside class="max-h-[34dvh] overflow-auto border-b border-border p-3 md:max-h-none md:border-b-0 md:border-r">
            <div class="flex items-baseline gap-2">
              <span class="text-2xl font-semibold leading-none tabular-nums">{{ percent(blender) }}</span>
              <span class="text-muted-foreground">of {{ blender.total.toLocaleString() }} places available</span>
            </div>
            <ul class="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
              <li v-for="({ label, about }, status) in STATUS" :key="status" class="flex items-center gap-1.5" :title="about">
                <span :class="['size-2 shrink-0 rounded-[2px]', COLORS[status]]" />
                <span class="flex-1">{{ label }}</span>
                <span class="tabular-nums text-muted-foreground">{{ blender.counts[status].toLocaleString() }}</span>
              </li>
            </ul>
            <p class="mt-3 text-muted-foreground">
              Bylonder: {{ data.bylonder.overrides.length }} overrides<template v-if="unexplained"> ({{ unexplained }} without a reason)</template>,
              {{ data.bylonder.additions.length }} additions. In Blender Only: {{ plainCounts(data.bylonder) }}.
            </p>
            <h3 class="mb-1 mt-4 text-xs text-muted-foreground">Editors, strongest first</h3>
            <button
              type="button"
              :class="['flex w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-left hover:bg-accent', !area && 'bg-[var(--bl-list-active)]']"
              @click="chooseArea(null)"
            >
              <BlIcon name="bylonder" />
              <span class="w-36 shrink-0 truncate">All editors</span>
              <CoverageBar :node="blender" class="flex-1" />
            </button>
            <button
              v-for="a in areas"
              :key="a.path"
              type="button"
              :class="['flex w-full cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-left hover:bg-accent', area === a && 'bg-[var(--bl-list-active)]']"
              @click="chooseArea(a)"
            >
              <BlIcon :name="AREA_ICONS[a.id] ?? 'window'" />
              <span class="w-36 shrink-0 truncate" :title="a.l">{{ a.l }}</span>
              <CoverageBar :node="a" class="flex-1" />
            </button>
          </aside>
          <section class="flex min-h-0 min-w-0 flex-col">
            <div class="flex flex-wrap items-center gap-1.5 border-b border-border p-2">
              <Input v-model="query" placeholder="Search names and Blender ids" class="max-w-64 flex-1" aria-label="Search" />
              <Button v-for="(f, id) in FILTERS" :key="id" size="sm" :variant="filter === id ? 'default' : 'ghost'" @click="filter = id">{{ f.label }}</Button>
            </div>
            <p v-if="area?.own" class="m-2 mb-0 rounded-md border-l-2 border-status-alt bg-muted px-3 py-2">{{ ownText(area) }}</p>
            <div class="min-h-0 flex-1 overflow-auto p-1">
              <p v-if="!items.length" class="p-4 text-muted-foreground">Nothing matches.</p>
              <TreeRoot
                v-slot="{ flattenItems }"
                :items="items"
                :get-key="(w) => w.node?.path"
                :get-children="(w) => w.c"
                :expanded="shownExpanded"
                class="select-none"
                @update:expanded="setExpanded"
              >
                <TreeItem
                  v-for="item in flattenItems"
                  :key="item._id"
                  v-slot="{ isExpanded }"
                  v-bind="item.bind"
                  :data-coverage-key="item.value.node.path"
                  :style="{ paddingLeft: (item.level - 1) * 14 + 4 + 'px' }"
                  :class="['group rounded-sm pr-2 outline-none hover:bg-accent focus-visible:shadow-[inset_0_0_0_1px_var(--bl-select)]', selected === item.value.node.path && 'bg-[var(--bl-list-select)]']"
                >
                  <div class="flex h-6 items-center gap-1.5">
                    <BlIcon v-if="item.hasChildren" :name="isExpanded ? 'disclosure_tri_down' : 'disclosure_tri_right'" class="size-3 opacity-70" />
                    <span v-else class="w-3 shrink-0" />
                    <BlIcon v-if="item.value.node.k === 'area'" :name="AREA_ICONS[item.value.node.id] ?? 'window'" />
                    <BlIcon v-else-if="KIND_ICONS[item.value.node.k]" :name="KIND_ICONS[item.value.node.k]" class="opacity-70" />
                    <span v-else :class="['ml-1 mr-0.5 size-2 shrink-0 rounded-[2px]', COLORS[item.value.node.status]]" :title="STATUS[item.value.node.status]?.label" />
                    <span class="min-w-0 shrink truncate" :title="KIND_LABELS[item.value.node.k]">{{ item.value.node.l || item.value.node.id }}</span>
                    <kbd v-if="item.value.node.x" class="shrink-0 rounded-sm border border-border px-1 text-xs text-muted-foreground">{{ item.value.node.x }}</kbd>
                    <span class="hidden min-w-0 shrink-[2] truncate font-mono text-xs text-[var(--bl-text-off)] group-hover:text-muted-foreground sm:inline">{{ item.value.node.id }}</span>
                    <BlIcon v-if="item.value.node.own" name="bylonder" class="shrink-0" :title="ownText(item.value.node)" />
                    <span class="flex-1" />
                    <CoverageBar v-if="item.hasChildren || !item.value.node.status" :node="item.value.node" class="w-32 shrink-0" />
                    <span v-else class="shrink-0 text-xs text-muted-foreground" :title="item.value.node.reason">{{ STATUS[item.value.node.status].label }}</span>
                  </div>
                  <p v-if="item.value.node.reason" class="mb-1 ml-5 text-xs text-muted-foreground">{{ item.value.node.reason }}</p>
                  <div v-if="item.value.node.note" class="mb-1 ml-5 rounded-sm border-l-2 border-status-alt bg-muted px-2 py-1 text-xs text-muted-foreground">
                    <span v-html="notesHtml(item.value.node.note)" />
                    <button v-if="item.value.node.note.target" type="button" class="ml-1 cursor-pointer text-[var(--bl-select)] underline-offset-2 hover:underline" @click.stop="reveal(item.value.node.note.target)">
                      See {{ item.value.node.note.target.l }}
                    </button>
                  </div>
                </TreeItem>
              </TreeRoot>
            </div>
          </section>
        </div>
      </TooltipProvider>
    </DialogContent>
  </Dialog>
</template>
