// Previews of IDs, cached and drawn as Blender's preview jobs are (render_preview.cc, preview_image.cc): each ID has
// a key of what it shows, found again only after the ID changed (debounced, as Blender restarts a preview job), and
// each slot (an ID at a kind and size: a panel's preview, an icon) shows the image of its ID's key, drawn when it is
// missing. Jobs run one at a time, a step per frame after the views' frame, the most recently shown first and a
// panel's before an icon's; a slot no longer shown waits. An edit draws once; an unchanged ID never again.
//
//   createPreviewCache({ engine, kindOf, contentKey, settingsKey, startJob }):
//     kindOf(pointer): the ID's kind ('MATERIAL', 'LIGHT', 'WORLD') or null where it has no preview
//     contentKey(record): what the ID ({ kind, pointer }) shows, as a string; null while it cannot be drawn
//     settingsKey(): what every preview shows besides its ID (the view transform)
//     startJob(slot, done(url)): a job drawing the slot ({ record, icon, width, height }), { step() } once a frame
//   gives { request({ pointer, icon, width, height }): the slot's image (its last while a new one draws, null before),
//     changed(addresses): IDs that changed (null: any may have), subscribe(fn), notify(), dispose() }
// A pointer is an ID's RNA pointer, [type, ID address, data].

// Updates within this time make one key, so one draw.
export const DEBOUNCE_MS = 200;
// A slot asked for within this time is shown.
const SHOWN_MS = 1000;
// Images kept beyond the slots that show them.
const CACHE_SIZE = 256;

export function createPreviewCache({ engine, kindOf, contentKey, settingsKey = () => '', startJob, revoke = (url) => URL.revokeObjectURL(url) }) {
  const ids = new Map(); // ID address -> { kind, pointer, key, dirtyAt }
  const slots = new Map(); // `${address}:${icon}:${width}x${height}` -> { record, icon, width, height, url, key, askedAt }
  const cache = new Map(); // full key -> image URL, least recently used first
  const listeners = new Set();
  let job = null, ticking = null, disposed = false;

  const wake = () => { ticking ??= engine.onEndFrameObservable.add(tick); };
  const touch = (record) => { record.dirtyAt = performance.now(); wake(); };
  const fullKey = (slot) => (slot.record.key === null ? null : `${slot.record.key}:${slot.icon}:${slot.width}x${slot.height}:${settingsKey()}`);

  function request({ pointer, icon = false, width, height }) {
    const address = pointer[1];
    if (!ids.has(address)) ids.set(address, { kind: kindOf(pointer), pointer, key: null, dirtyAt: 0 });
    const record = ids.get(address);
    if (!record.kind) return null;
    const id = `${address}:${icon}:${width}x${height}`;
    if (!slots.has(id)) slots.set(id, { record, icon, width, height, url: null, key: null, askedAt: 0 });
    const slot = slots.get(id);
    slot.askedAt = performance.now();
    if (record.key === null && !record.dirtyAt) touch(record);
    if (slot.key !== fullKey(slot)) wake();
    return slot.url;
  }

  // The next slot to draw: a shown one whose image is missing or stale, a panel's before an icon's, then the most
  // recently asked for. One whose image is cached shows it at once.
  function next(now) {
    let best = null;
    for (const slot of slots.values()) {
      const key = fullKey(slot);
      if (!key || slot.key === key) continue;
      if (cache.has(key)) { show(slot, key, cache.get(key)); continue; }
      if (now - slot.askedAt > SHOWN_MS) continue;
      if (!best || (best.icon && !slot.icon) || (best.icon === slot.icon && slot.askedAt > best.askedAt)) best = slot;
    }
    return best;
  }
  function show(slot, key, url) {
    cache.delete(key);
    cache.set(key, url);
    Object.assign(slot, { key, url });
    while (cache.size > CACHE_SIZE + slots.size) {
      const [oldest, old] = cache.entries().next().value;
      cache.delete(oldest);
      if (![...slots.values()].some((s) => s.url === old)) revoke(old);
    }
    listeners.forEach((fn) => fn());
  }

  function tick() {
    const now = performance.now();
    for (const record of ids.values()) {
      if (!record.dirtyAt || now - record.dirtyAt < DEBOUNCE_MS) continue;
      record.dirtyAt = 0;
      try { record.key = contentKey(record); } catch (error) { console.error(error); record.key = null; }
    }
    if (job) return job.step();
    const slot = next(now);
    if (!slot) {
      if (![...ids.values()].some((record) => record.dirtyAt)) { engine.onEndFrameObservable.remove(ticking); ticking = null; }
      return;
    }
    const key = fullKey(slot);
    const done = (url) => { job = null; if (!disposed && url) show(slot, key, url); };
    try { job = startJob(slot, done); } catch (error) {
      // Not tried again until what it shows changes.
      console.error(error);
      slot.key = key;
    }
  }

  return {
    request,
    changed(addresses) {
      const changed = addresses?.filter((address) => ids.has(address)).map((address) => ids.get(address)) ?? [...ids.values()];
      changed.forEach(touch);
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // Tells the subscribers of an image drawn elsewhere.
    notify: () => listeners.forEach((fn) => fn()),
    dispose() {
      disposed = true;
      if (ticking) engine.onEndFrameObservable.remove(ticking);
      for (const url of cache.values()) revoke(url);
    },
  };
}
