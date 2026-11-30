// Preferences > System > Bylonder > Low-Latency Views, remembered for what draws before the preferences load (as the
// GPU backend is): the canvases the app draws 3D on present straight to the screen, past the browser's compositor
// queue (desynchronized canvases), about 15 to 20 ms sooner. On by default. A WebGPU canvas has no such mode.
const KEY = 'bylonder-low-latency-views';

export const rememberLowLatency = (on) => { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private window */ } };
export const lowLatency = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
/** The context attributes a canvas the app draws 3D on asks for. */
export const lowLatencyContext = () => (lowLatency() ? { desynchronized: true } : {});
/** The same as page source, for a page the app serves in a frame of its own (the Export editor's Package mode). */
export const LOW_LATENCY_CONTEXT_SOURCE = `(() => { try { return localStorage.getItem('${KEY}') === '0' ? {} : { desynchronized: true }; } catch { return { desynchronized: true }; } })()`;
