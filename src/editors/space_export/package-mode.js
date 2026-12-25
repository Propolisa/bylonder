// The Export editor's Package mode (docs/features/export.md): the scene as File > Export > JavaScript writes it, in
// memory, loaded in a frame with plain Babylon and the page's own load(). Regenerate writes it again; after each edit,
// undo or redo, once idle, a Live page takes the patch of the next export (package-preview.js). Its page can be pulled
// out into a window of its own, which the same patches reach.
import { reactive } from 'vue';
import { createPackagePreview, previewPage } from './package-preview.js';
import { AbstractEngine } from '@babylonjs/core';
import { packagedFiles } from '../../io_scene_babylon/export.js';
import { publishedBabylon } from '../../io_scene_babylon/babylon-sources.js';
import { publishFiles, removeRun } from '../../workspace/module-host.js';
import { watchShown } from '../screen/area-shown.js';

/** `options`: the area's export options (export-view.js), read at each export; `live()`: whether the page takes edits. */
export function createPackageMode(section, { world, options, live }) {
  const state = reactive({ url: '', status: '', busy: false });
  // Pages exported before the one shown: their files go once the new page is ready, as the old one may still be loading.
  const retired = [];
  const removeRetired = () => retired.splice(0).forEach((url) => removeRun(url.slice(0, url.lastIndexOf('/') + 1)));
  const channel = `bylonder-package-view:${crypto.randomUUID()}`, patches = new BroadcastChannel(channel);
  const preview = createPackagePreview({
    world, options, live, report: (status) => { state.status = status; },
    set: (changes) => patches.postMessage({ set: changes }),
    // A patch in doubt: the page is exported again and loaded fresh.
    post: (patch, fresh) => (fresh ? regenerate() : patches.postMessage({ patch })),
    publish: async ({ files }) => {
      // Unbundled, its import map pointing Babylon at the app's copy of its modules.
      const babylon = await publishedBabylon(AbstractEngine.Version, publishFiles);
      const page = { ...(await packagedFiles(files, { ...options, bundle: false })), 'index.html': new TextEncoder().encode(previewPage(channel, babylon)) };
      if (state.url) retired.push(state.url);
      return `${await publishFiles(page)}index.html`;
    },
  });
  // The latest Regenerate's page shows, whichever export finishes last (an options change while one runs). A hidden area
  // exports once it shows: an area in a screen not shown costs nothing.
  let latest = 0, stale = false;
  const exportPage = async () => {
    const asked = ++latest;
    stale = false;
    state.busy = true;
    try {
      const url = await preview.reload();
      if (asked === latest) state.url = url;
    } catch (error) { state.status = `Not exported: ${error.message}`; } finally { if (asked === latest) state.busy = false; }
  };
  // The page draws only while the area is shown, or while it is in a window of its own: told on each change, and when a
  // page is ready.
  let shown = false, outside = false;
  const visible = () => shown || outside;
  const regenerate = () => (visible() ? exportPage() : (stale = true));
  const tell = () => patches.postMessage({ shown: visible() });
  const unwatch = watchShown(section, (now) => { shown = now; if (now && stale) exportPage(); tell(); });
  patches.onmessage = ({ data }) => { if (data.ready) { tell(); removeRetired(); } };
  return {
    state,
    regenerate,
    changed: () => (visible() ? preview.changed() : (stale ||= !!state.url)),
    /** The page in a window of its own (`win`), or back in the area (null). */
    window(win) {
      outside = !!win;
      if (win) win.location.href = state.url;
      tell();
    },
    dispose() { unwatch(); patches.close(); if (state.url) retired.push(state.url); removeRetired(); },
  };
}
