// Startup work spread over frames so no single frame holds the page: `await frameDue()` waits for the next frame once
// the work since the last one has run past a frame budget. Without frames to draw (a hidden page, Node) it goes on.
const BUDGET_MS = 30;
let since = performance.now();
const drawing = () => typeof document !== 'undefined' && document.visibilityState === 'visible';

// After the next frame is drawn, or a moment where the page draws none.
export const nextFrame = () => new Promise((resolve) => {
  if (drawing()) requestAnimationFrame(() => setTimeout(resolve));
  setTimeout(resolve, drawing() ? 100 : 0);
});

export async function frameDue() {
  if (!drawing() || performance.now() - since < BUDGET_MS) return;
  await nextFrame();
  since = performance.now();
}
