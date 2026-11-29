// Blender's threads need cross-origin isolation (SharedArrayBuffer). Where the host cannot send its headers (GitHub
// Pages), the app's service worker adds them (workspace-sw.js): a page it does not control yet registers it, or asks
// an active one to claim it after a hard reload, and loads again once it is controlled. Without isolation Blender runs
// on one thread. The app starts once `isolated` settles: never where a second load is coming (so the first load makes
// nothing), and after all where the worker fails to install or takes too long. A started app never reloads.
self.isolated = !crossOriginIsolated && isSecureContext && navigator.serviceWorker && !navigator.serviceWorker.controller
  ? new Promise((started) => {
    const workers = navigator.serviceWorker;
    const reload = () => location.reload();
    const resolve = () => { workers.removeEventListener("controllerchange", reload); started(); };
    workers.addEventListener("controllerchange", reload, { once: true });
    workers.getRegistration().then(async (before) => {
      const registration = await workers.register(new URL("workspace-sw.js", document.baseURI), { scope: "./" });
      if (before?.active) return before.active.postMessage("claim");
      const worker = registration.installing ?? registration.waiting;
      worker?.addEventListener("statechange", () => { if (worker.state === "redundant") resolve(); });
    }).catch(resolve);
    setTimeout(resolve, 30000);
  })
  : Promise.resolve();
