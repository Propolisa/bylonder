// Find Missing Files' dialog (components/MissingFilesDialog.vue): resolves once it closes.
export async function missingFilesDialog({ missing, remembered, search }) {
  const [{ createApp, h }, { default: MissingFilesDialog }] = await Promise.all([
    import('vue'),
    import('./components/MissingFilesDialog.vue'),
    import('./components/tailwind.css'),
  ]);
  const host = document.body.appendChild(document.createElement('div'));
  return new Promise((resolve) => {
    const app = createApp({ render: () => h(MissingFilesDialog, { missing, remembered, search, onDone: () => { app.unmount(); host.remove(); resolve(); } }) });
    app.mount(host);
  });
}
