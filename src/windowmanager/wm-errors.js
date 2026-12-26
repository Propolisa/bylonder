// The error tray: uncaught exceptions, unhandled rejections, traps of Blender's module and Blender's ERROR reports as
// small toasts. A repeat raises its entry's count; at most BURST new entries show per BURST_MS, the rest are in Info.
import { createApp, reactive } from 'vue';
import ErrorTray from '../editors/interface/components/ErrorTray.vue';

const BURST = 4, BURST_MS = 5000, SHOWN = 5;

// A thrown value's message, whatever was thrown (a Python exception's is its first argument).
export function errorText(error) {
  try { return String(error?.message || error?.__args__?.[0] || error); } catch { return Object.prototype.toString.call(error); }
}

// { kind: 'trap' | 'error', message, stack }: a trap or abort of Blender's module, which may answer no further calls, or
// another error, a trap the window went on from among them (`recovered`: its operator, or ''). By name, as an error may
// come from another window.
export function errorEntry(error) {
  if (typeof error?.recovered === 'string') {
    return { kind: 'error', message: `${error.recovered || 'A part of an editor'} stopped in Blender's code (${error.message}). The rest goes on.`, stack: error.stack };
  }
  const trap = error?.name === 'RuntimeError' || /^Aborted\(/.test(errorText(error));
  const message = typeof error?.message === 'string' && error.name ? `${error.name}: ${error.message}` : errorText(error);
  return { kind: trap ? 'trap' : 'error', message, stack: error?.stack };
}

// Calls add(entry) for each uncaught error and unhandled rejection of `win`, but for a request the code editor called
// off, as when its file changed meanwhile: Monaco rejects it so, and passes over it in its own error handling too.
export function catchErrors(win, add) {
  win.addEventListener('error', (e) => add(errorEntry(e.error ?? e.message)));
  win.addEventListener('unhandledrejection', (e) => (e.reason?.name === 'Canceled' ? e.preventDefault() : add(errorEntry(e.reason))));
}

// Mounts the tray. showLog() opens the Info log, reload() and reset() recover from a trap. Returns add({ kind, message,
// stack }), kind being 'trap', 'error' or 'report' (Blender's).
export function mountErrorTray({ showLog, reload, reset }) {
  const state = reactive({ entries: [], more: 0 });
  let id = 0, recent = [];
  function add({ kind, message, stack }) {
    const now = Date.now(), same = state.entries.find((e) => e.kind === kind && e.message === message);
    if (same) return void same.count++;
    recent = recent.filter((at) => now - at < BURST_MS);
    if (recent.length >= BURST) return void state.more++;
    recent.push(now);
    state.entries.unshift({ id: ++id, kind, message, stack, count: 1 });
    state.entries.splice(SHOWN);
  }
  createApp(ErrorTray, { state, showLog, reload, reset }).mount(document.body.appendChild(document.createElement('div')));
  return add;
}
