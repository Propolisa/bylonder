// Waits for what a test expects without counting on the machine's speed: `step` (a frame rendered, a window's tick) and
// a moment for timers and promises, again and again until `ready()`, a minute at most.
export async function until(ready, step = () => {}) {
  for (const end = performance.now() + 60000; !ready();) {
    if (performance.now() > end) throw new Error(`not in a minute: ${ready}`);
    step();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
