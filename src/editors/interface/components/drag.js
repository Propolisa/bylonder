// A press on an element and its drag, for the widgets whose value is a place in them (curves, ramps, color pickers):
// `move(place, event)` for the press and each motion, `end()` once at the release. A place is { x, y, dx, dy }: where
// the pointer is in the element, 0 to 1 from its bottom left, and how far it moved since the last, in the same unit.
export function startDrag(event, { move, end = () => {} }) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const { left, bottom, width, height } = event.currentTarget.getBoundingClientRect();
  let last = null;
  const place = (e) => {
    const x = (e.clientX - left) / width, y = (bottom - e.clientY) / height, at = { x, y, dx: x - (last?.x ?? x), dy: y - (last?.y ?? y) };
    last = at;
    return at;
  };
  const moved = (e) => move(place(e), e);
  const done = () => {
    removeEventListener("pointermove", moved);
    removeEventListener("pointerup", done);
    removeEventListener("pointercancel", done);
    end();
  };
  addEventListener("pointermove", moved);
  addEventListener("pointerup", done);
  addEventListener("pointercancel", done);
  move(place(event), event);
}
