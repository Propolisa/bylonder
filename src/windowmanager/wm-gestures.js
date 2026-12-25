// The box, circle, lasso and lines Blender's window's gesture operators draw as they run (wm_gesture_draw), from the
// shapes the module gives (Window.gestures, page pixels).
const SVG = 'http://www.w3.org/2000/svg';
const SHAPES = {
  BOX: ({ rect: [left, top, right, bottom] }) => ['rect', { x: left, y: top, width: right - left, height: bottom - top }],
  CIRCLE: ({ center: [cx, cy], radius: r }) => ['circle', { cx, cy, r }],
  LASSO: ({ points }) => ['polygon', { points: points.join(' ') }],
  LINES: ({ points }) => ['polyline', { points: points.join(' ') }],
};
let view = null;
export function drawGestures(gestures) {
  if (!gestures.length) { view?.remove(); view = null; return; }
  view ??= document.body.appendChild(document.createElementNS(SVG, 'svg'));
  view.setAttribute('class', 'bl-select-lasso');
  view.replaceChildren(...gestures.map((gesture) => {
    const [name, attributes] = SHAPES[gesture.type](gesture), shape = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
    return shape;
  }));
}
