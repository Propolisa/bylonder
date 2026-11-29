// SPDX-License-Identifier: MIT OR Apache-2.0
// The page's side of tracer-worker.js: one worker for the page, its messages by type.

let worker = null;
const listeners = new Map();
let ready = null;

/** The tracer's worker: `ready` (whether it has WebGPU), `post(message)`, `on(type, fn)` (returns its removal). */
export function tracer() {
  if (!worker) {
    worker = new Worker(new URL('./tracer-worker.js', import.meta.url), { type: 'module' });
    ready = new Promise((resolve) => listeners.set('ready', new Set([({ ok }) => resolve(ok)])));
    worker.onmessage = ({ data }) => listeners.get(data.type)?.forEach((fn) => fn(data));
    worker.onerror = (event) => listeners.get('error')?.forEach((fn) => fn({ message: event.message }));
  }
  return {
    ready,
    post: (message, transfer = []) => worker.postMessage(message, transfer),
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type).delete(fn);
    },
  };
}

/** A scene of readScene's as a message to the worker, its arrays copied into buffers it takes. */
export function sceneMessage(source) {
  const objects = source.objects.map((object) => ({ ...object, positions: object.positions.slice(), normals: object.normals.slice() }));
  return [{ type: 'scene', source: { ...source, objects } }, objects.flatMap(({ positions, normals }) => [positions.buffer, normals.buffer])];
}
