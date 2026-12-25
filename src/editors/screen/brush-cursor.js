// The active brush's cursor in the paint modes, which Blender draws at the pointer (paint_cursor.cc, wm-api.cc
// wm_brush_cursor) over an area's main region: its size, color and shape follow the brush, in Sculpt Mode the surface.
import { SvgContext } from '../interface/svg-context.js';
import { drawRecording } from '../interface/region-draw.js';

//   host: the element that takes the area's events; region(): its main region's element; area(): the area (wm-window.js)
export function createBrushCursor(host, { region, area }) {
  const svg = host.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  svg.setAttribute('class', 'bl-brush-cursor');
  let pointer = null, queued = 0;
  const draw = () => {
    queued = 0;
    const rect = region()?.getBoundingClientRect(), recording = pointer && rect?.width ? area()?.brushCursor(pointer.clientX, pointer.clientY) : null;
    region()?.classList.toggle('has-brush-cursor', !!recording);
    if (!recording) return svg.replaceChildren();
    const at = host.getBoundingClientRect(), context = new SvgContext(rect.width, rect.height);
    Object.assign(svg.style, { left: `${rect.left - at.left}px`, top: `${rect.top - at.top}px` });
    drawRecording(context, recording, { height: rect.height });
    context.flush(svg);
  };
  const later = () => { queued ||= requestAnimationFrame(draw); };
  const over = (e) => { pointer = region()?.contains(e.target) ? e : null; later(); };
  const left = () => { pointer = null; later(); };
  // A key, a press or the wheel changes the brush, the tool or the view.
  const events = { pointermove: over, pointerleave: left, pointerdown: later, pointerup: later, wheel: later, keydown: later, keyup: later };
  for (const [type, listener] of Object.entries(events)) host.addEventListener(type, listener, { passive: true });
  // redraw(): the mode or the brush changed without the pointer.
  return { redraw: later, dispose() { cancelAnimationFrame(queued); for (const [type, listener] of Object.entries(events)) host.removeEventListener(type, listener); svg.remove(); } };
}
