// The app's own scene render observers. The views draw on while any other exists (main.js live()): a project's, which
// may move something each frame. The app's draw on change instead, so each registers here as it is made.
const own = new WeakSet();
const renderObservers = (scene) => [...scene.onBeforeRenderObservable.observers, ...scene.onAfterRenderObservable.observers];

/** Registers an observer of the app's; gives it. */
export const appObserver = (observer) => (own.add(observer), observer);

/** Calls `make` and registers the scene render observers it added, Babylon's own too (a cascaded shadow's); gives its result. */
export function appObservers(scene, make) {
  const before = new Set(renderObservers(scene)), made = make();
  for (const observer of renderObservers(scene)) if (!before.has(observer)) own.add(observer);
  return made;
}

/** Whether a scene has a render observer that is not the app's. */
export const projectObserving = (scene) => renderObservers(scene).some((observer) => !own.has(observer));
