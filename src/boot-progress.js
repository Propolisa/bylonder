// The start's steps on the workspace's loading screen (index.html bootProgress), from any frame of the page: what the
// time goes into, and its share of the way done. Nothing in a worker, which has no page.
const shown = (() => { try { return globalThis.top?.bootProgress ?? null; } catch { return null; } })();
export const bootStep = (text, fraction) => shown?.(text, fraction);
