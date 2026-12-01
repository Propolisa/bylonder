// A dialog component of the interface's own (shadcn-vue), opened over the page with `props` and its code loaded on first
// use; it closes through its `open` model, which unmounts it.
export async function openDialog(load, props = {}) {
  const [{ createApp, h, ref, watch }, { default: component }] = await Promise.all([
    import("vue"),
    load(),
    import("@/editors/interface/components/tailwind.css"),
  ]);
  const host = document.body.appendChild(document.createElement("div"));
  const open = ref(true);
  const app = createApp({ render: () => h(component, { ...props, open: open.value, "onUpdate:open": (v) => (open.value = v) }) });
  watch(open, (v) => { if (!v) setTimeout(() => { app.unmount(); host.remove(); }, 0); });
  app.mount(host);
}
