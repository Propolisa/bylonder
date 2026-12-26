// The IDs that stand for Bylonder's data in the module's Blender world (the realm's BlenderMain, which curves' fonts
// are in too): an object for each Bylonder object, by key ('object:' and its node id), whoever asks first (the scene
// sync, main-sync.js, or animation data for an object not built yet). An object made again with another type keeps its animation.
import { blenderMain, blenderModule } from '../bmesh/bmesh-wasm.js';
import { ID_OB } from './main-evaluated.js';

const { exports: x } = blenderModule;

export function createBlenderIDs(blender = blenderMain()) {
  const objects = new Map(); // key -> { ob, type }
  const adopted = new Map();
  const clearListeners = new Set();
  return {
    blender,
    get scene() { return blender.scene; },
    // The object for a key, of a type (EMPTY when not given and none exists yet).
    object(key, type, name = key) {
      const entry = objects.get(key);
      if (entry && (!type || entry.type === type)) return entry.ob;
      const ob = blender.add(type ?? 'EMPTY', name);
      if (entry) {
        x.anim_animdata_move(blender.bmain, entry.ob, ob);
        blender.remove(entry.ob);
      }
      objects.set(key, { ob, type: type ?? 'EMPTY' });
      return ob;
    },
    // An object Main already holds (a read file's) as the one for a key.
    adopt(key, ob, type) { objects.set(key, { ob, type }); },
    // The Main IDs a read file made Babylon's own of (materials, worlds), by their Babylon owner, for the scene sync
    // to take; and whether a file's scene settings and collections wait for it.
    adopted,
    read: false,
    has: (key) => objects.has(key),
    find: (key) => objects.get(key)?.ob ?? null,
    // Removes the object for a key; one that has animation stays, hidden, as Bylonder keeps keys of objects it lost.
    remove(key) {
      const entry = objects.get(key);
      if (!entry) return;
      if (x.anim_fcurves(entry.ob, 0) > 0) blender.setBase(entry.ob, { visible: false });
      else {
        blender.remove(entry.ob);
        objects.delete(key);
      }
    },
    // Drops the object for a key that Blender's code freed (an Outliner delete).
    forget: (key) => objects.delete(key),
    // The same for every one Main no longer holds, before the scene sync has seen what Blender's code did.
    forgetFreed() {
      const held = new Set(blender.ids(ID_OB));
      for (const [key, { ob }] of objects) if (!held.has(ob)) objects.delete(key);
    },
    // Forgets every object and adopted ID, as Main was replaced (a .blend read freed them); onClear's listeners drop what
    // they held of Main.
    clear() {
      objects.clear();
      adopted.clear();
      clearListeners.forEach((fn) => fn());
    },
    onClear: (fn) => clearListeners.add(fn),
    entries: () => [...objects].map(([key, { ob, type }]) => ({ key, ob, type })),
  };
}
