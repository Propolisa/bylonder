// Bylonder's extensions of Babylon's drawing toward what Blender's realtime views draw, each a render setting of the
// Scene: a panel of its own in Properties > Render, marked with the Bylonder icon and switched by its header's checkbox,
// on by default. Saved in the .blend as `scene.<id>.use`, a custom property desktop Blender keeps
// (render-extension-settings.js). This file holds the state alone, which an exported page runs too.
import { Observable } from '@babylonjs/core';

// The engines Babylon renders as (EEVEE's and Workbench's looks), whose panels Bylonder's render settings join.
export const BABYLON_ENGINES = new Set(['BLENDER_EEVEE', 'BLENDER_WORKBENCH']);
// Registered extensions, whose settings render-extension-settings.js registers and pulls.
export const extensions = [];

// id: the Scene property's name (bylonder_...); label; description (the checkbox's tooltip); detail: the panel's text;
// pull(scene, struct): reads what else of Blender's scene (its RNA struct) the extension follows, as the scene changes.
export function renderExtension({ id, label, description, detail, pull = () => {} }) {
  const values = new WeakMap(); // Babylon scene -> on
  const extension = {
    id, label, description, detail, pull,
    // Told with the Babylon scene whose setting changed.
    changed: new Observable(),
    enabled: (scene) => values.get(scene) ?? true,
    set(scene, value) {
      if (extension.enabled(scene) === value) return;
      values.set(scene, value);
      extension.changed.notifyObservers(scene);
    },
  };
  extensions.push(extension);
  return extension;
}

