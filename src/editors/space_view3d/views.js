import { Viewport } from '@babylonjs/core';

// Renders one scene into several viewport canvases (Babylon engine views) at the cost of one scene render per
// visible view and no per-frame engine resizes:
// - The engine renders into a hidden working canvas. Its size follows an anchor: the view that shows the
//   compositor, or else the largest view. It changes only when the layout does.
// - Every other view renders into the working canvas's top-left corner through its camera viewport, and Babylon
//   copies that corner into the view's canvas. A view larger than the anchor renders at reduced resolution and
//   is scaled up by CSS (the compositor's frame graph ignores camera viewports, so it needs the full canvas).
// - Views stop rendering when nothing is happening: no input, no playback, no animated or loading content.
//
// A view is { canvas, camera, active (bool, renders or not), wantsCompositor (bool), beforeRender(), afterRender(), input
// (bool, default true: a 3D View taking the scene's input; an editor drawing a scene of its own takes none) }.
// Preferences > System > Bylonder > Low-Latency Views as last set, remembered for the views made before the preferences
// load (as the GPU backend is): a view added then draws straight to the screen, past the browser's compositor queue.
const LOW_LATENCY = 'bylonder-low-latency-views';
export const rememberLowLatency = (on) => { try { localStorage.setItem(LOW_LATENCY, on ? '1' : '0'); } catch { /* private window */ } };
const lowLatency = () => { try { return localStorage.getItem(LOW_LATENCY) === '1'; } catch { return false; } };

// settle(): whether the views draw one more frame when they would go idle.
export function createViews({ engine, scene, live = () => false, settle = () => false }) {
  const views = new Map(); // canvas -> { view, engineView }
  let anchor = null, workSize = [0, 0], lastWake = 0, inputView = null, focused = null, layoutDirty = true, idle = false, held = false, frozen = null; // canvas -> its image while frozen
  const scaling = () => engine.getHardwareScalingLevel();
  const copyOf = (canvas) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height);
    copy.getContext('2d').drawImage(canvas, 0, 0);
    return copy;
  };
  // Each canvas's CSS size as the last resize observed it: read every frame, a layout read there would force a layout
  // after the page's style changes.
  const sizes = new WeakMap();
  const cssSize = view => sizes.get(view.canvas) ?? [view.canvas.clientWidth, view.canvas.clientHeight];
  const pixelSize = view => cssSize(view).map(v => Math.max(1, Math.floor(v / scaling())));
  const visible = view => view.active && view.canvas.isConnected && cssSize(view).every(v => v > 0);

  // Working canvas size and every view's region; runs only when the layout changed.
  const layout = () => {
    layoutDirty = false;
    const shown = [...views.values()].map(v => v.view).filter(visible);
    if (!shown.length) return;
    anchor = shown.find(v => v.wantsCompositor) || null;
    const size = anchor ? pixelSize(anchor) : shown.map(pixelSize).reduce(([w, h], [a, b]) => [Math.max(w, a), Math.max(h, b)], [1, 1]);
    workSize = size;
    if (engine.getRenderWidth() !== size[0] || engine.getRenderHeight() !== size[1]) engine.setSize(size[0], size[1]);
    for (const view of shown) {
      const [w, h] = pixelSize(view);
      const k = Math.min(1, workSize[0] / w, workSize[1] / h);
      const pw = Math.max(1, Math.floor(w * k)), ph = Math.max(1, Math.floor(h * k));
      if (view.canvas.width !== pw || view.canvas.height !== ph) { view.canvas.width = pw; view.canvas.height = ph; }
      view.scale = k / scaling(); // render pixels per CSS pixel, for picks under a pointer
      view.region = view === anchor ? new Viewport(0, 0, 1, 1) : new Viewport(0, 1 - ph / workSize[1], pw / workSize[0], ph / workSize[1]);
    }
  };
  const observer = new ResizeObserver((entries) => {
    for (const { target } of entries) sizes.set(target, [target.clientWidth, target.clientHeight]);
    layoutDirty = true; api.wake();
  });
  // Anything else resizing the engine (hardware scaling, engine.resize() in user code) re-runs the layout.
  const resized = engine.onResizeObservable.add(() => { if (!held) { layoutDirty = true; api.wake(); } });
  // A light added outside an input (Material Preview's studio sun, once its world is read) shows.
  const lit = scene.onNewLightAddedObservable.add(() => api.wake());

  // Views may share a camera (camera view, compositor backdrop), so each applies its region as it renders.
  const before = engine.onBeforeViewRenderObservable.add(engineView => {
    const view = views.get(engineView.target)?.view;
    if (!view) return;
    if (view.region) view.camera.viewport = view.region;
    view.beforeRender?.();
  });
  const after = engine.onAfterViewRenderObservable.add(engineView => {
    views.get(engineView.target)?.view.afterRender?.();
    const image = frozen?.get(engineView.target);
    if (image) engineView.target.getContext('2d').drawImage(image, 0, 0, engineView.target.width, engineView.target.height);
  });
  // Decide, once per frame, which views render.
  const frame = engine.onBeginFrameObservable.add(() => {
    if (held) return;
    if (layoutDirty) layout();
    // Busy while anything changes, and while a material compiles (a mesh is not drawn until its shader is ready) and a
    // moment after, to draw what it compiled.
    if (!scene.isReady(false)) api.wake();
    const busy = !!frozen || live() || performance.now() - lastWake < 500 || scene.getWaitingItemsCount() > 0 || settle();
    idle = !busy;
    for (const { view, engineView } of views.values()) {
      engineView.enabled = busy && visible(view);
      engineView.camera = view.camera;
    }
  });

  // Keys go to the area under the mouse, as Blender sends them: hovering a view focuses it, unless text is being typed
  // elsewhere (a field or the code editor, in this window or the workspace around it).
  const typing = (element) => !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName));
  const takeKeys = (canvas) => {
    if (typing(document.activeElement) || (window.parent !== window && typing(window.parent.document.activeElement))) return;
    canvas.focus({ preventScroll: true });
  };
  const api = {
    add(view) {
      view.cssSize = () => cssSize(view);
      // Babylon copies each frame into the view with the canvas's 2D context, which keeps the attributes it was first made with.
      if (lowLatency()) view.canvas.getContext('2d', { desynchronized: true, alpha: false });
      const engineView = engine.registerView(view.canvas, view.camera);
      // Our layout owns sizes; Babylon must not resize per view.
      engineView.customResize = () => {};
      views.set(view.canvas, { view, engineView });
      observer.observe(view.canvas);
      layoutDirty = true;
      if (view.input === false) { api.wake(); return view; }
      const enter = () => { api.setInput(view); takeKeys(view.canvas); };
      // A pointer already over the view when the window gets focus back (a file dialog closed over it) enters no more.
      const move = () => { if (!document.hasFocus()) enter(); };
      const down = () => { api.setInput(view); if (focused !== view) { focused = view; api.onFocus?.(view); } };
      view.canvas.addEventListener('pointerenter', enter);
      view.canvas.addEventListener('pointermove', move);
      view.canvas.addEventListener('pointerdown', down, true);
      view.detach = () => {
        view.canvas.removeEventListener('pointerenter', enter);
        view.canvas.removeEventListener('pointermove', move);
        view.canvas.removeEventListener('pointerdown', down, true);
      };
      if (!inputView) api.setInput(view);
      api.wake();
      return view;
    },
    remove(view) {
      const entry = views.get(view.canvas); if (!entry) return;
      observer.unobserve(view.canvas);
      view.detach?.();
      engine.unRegisterView(view.canvas);
      views.delete(view.canvas);
      if (focused === view) focused = null;
      if (inputView === view) { inputView = null; const next = [...views.values()].find(({ view: v }) => v.input !== false)?.view; if (next) api.setInput(next); }
      layoutDirty = true; api.wake();
    },
    // The view under the pointer receives Babylon's scene input (gizmos, camera controls) and defines
    // scene.activeCamera between frames.
    setInput(view) {
      if (inputView === view || held) return;
      inputView = view;
      engine.inputElement = view.canvas;
      view.camera.getScene().activeCamera = view.camera;
      api.wake();
    },
    get input() { return inputView; },
    // The view last clicked; it keeps the compositor while the pointer moves over other views.
    get focused() { return focused || inputView; },
    get all() { return [...views.values()].map(v => v.view); },
    get anchor() { return anchor; },
    get idle() { return idle; },
    // Keeps views rendering for a short while; call on any change that should show.
    wake() { lastWake = performance.now(); },
    relayout() { layoutDirty = true; api.wake(); },
    // A render in the live scene holds the engine: the views leave its size and camera alone until it lets go.
    hold(on) { held = on; if (!on) api.relayout(); },
    // While frozen (a light cache baking) the views keep drawing, each frame setting the scene up for them as for any
    // frame, but show the image they had.
    freeze(on) {
      frozen = on ? new Map([...views.keys()].map((canvas) => [canvas, copyOf(canvas)])) : null;
      if (!on) api.wake();
    },
    // Client coordinates as pixels of the view's render target (what overlays project to).
    pickPoint(view, clientX, clientY) {
      const rect = view.canvas.getBoundingClientRect(), k = (view.scale ?? 1);
      return { x: (clientX - rect.left) * k, y: (clientY - rect.top) * k };
    },
    // Client coordinates as Babylon's scene.pick takes them: render pixels times the hardware scaling it divides by, so
    // a phone's high device pixel ratio picks under the finger.
    scenePoint(view, clientX, clientY) {
      const { x, y } = api.pickPoint(view, clientX, clientY);
      return { x: x * scaling(), y: y * scaling() };
    },
    dispose() {
      engine.onBeforeViewRenderObservable.remove(before);
      engine.onAfterViewRenderObservable.remove(after);
      engine.onBeginFrameObservable.remove(frame);
      engine.onResizeObservable.remove(resized);
      scene.onNewLightAddedObservable.remove(lit);
      for (const { view } of [...views.values()]) api.remove(view);
      observer.disconnect();
    },
  };
  return api;
}
