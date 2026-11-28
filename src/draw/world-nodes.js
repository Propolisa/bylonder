// A world's node tree as EEVEE draws it (eevee_view.cc CaptureView): its material on a box around the eye and its world
// probe. The editor's worlds (world-babylon.js) and an exported page's (io_scene_babylon/polyfill/node-materials.js)
// share it.
import { BaseTexture, HDRFiltering, MeshBuilder, Texture } from '@babylonjs/core';
import { RAY_TYPE, setRayType } from '../io_scene_babylon/runtime/node-materials.js';
import { setting } from '../io_scene_babylon/runtime/shader-host.js';
import { cubeSun } from '../overrides/babylon/world-sun.js';
import { uprightProbe } from '../overrides/babylon/world-probe.js';
import { cubeHarmonics } from '../overrides/babylon/cube-harmonics.js';

// A world's node tree as EEVEE draws it: its material on a box around the eye, behind all the view draws, shown where a
// view is rendered; and its world probe (eevee_view.cc CaptureView): the box drawn into a cubemap that surfaces reflect,
// with the spherical harmonics of the diffuse rays' drawing lighting them. A tree with a Light Path node draws the
// two kinds of rays apart; others draw both alike, as glossy rays. The probe is drawn while a view draws scene linear
// colors (the material's display encoding left to the view), once the material is ready for it.
const SHOWN = 0x0fffffff;
export function worldNodesView(scene, onTexture, onSun) {
  let box = null, baking = null, bakes = 0;
  // What the scene's materials read: one texture for every bake, so a rebake rebuilds none of them.
  const texture = Object.assign(new BaseTexture(scene), { name: '__worldNodesProbe', isCube: true, gammaSpace: false, coordinatesMode: Texture.CUBIC_MODE });
  // Babylon's GGX filtering of the mips (HDRFiltering, as for .env files), as EEVEE's sphere probe filters its own. It
  // filters into the probe's texture, which it keeps: each bake draws with a probe of its own, whose texture the
  // scene's then takes.
  const bake = async () => {
    baking = null;
    const { material } = box, id = ++bakes;
    if (!scene.imageProcessingConfiguration.applyByPostProcess || !box.subMeshes.every((subMesh) => material.isReadyForSubMesh(box, subMesh))) return;
    const probe = newProbe(scene), drawn = probe.cubeTexture;
    probe.renderList.push(box);
    probe.position.copyFrom(scene.activeCamera?.globalPosition ?? probe.position);
    while (!readyInPasses(drawn, box)) await new Promise((resolve) => setTimeout(resolve, 16));
    if (id !== bakes || !box) { probe.dispose(); return; }
    // The box follows the active camera (infiniteDistance), whose matrix this frame may have been placed for another view.
    box.computeWorldMatrix(true);
    const render = (type) => { setRayType(scene, type); try { drawn.render(); } finally { setRayType(scene, RAY_TYPE.CAMERA); } };
    const lightPath = material.attachedBlocks.some((block) => block.idname === 'ShaderNodeLightPath');
    // The world unclamped first, for the sun EEVEE takes out of it above its Sun Threshold (overrides/babylon/world-sun.js).
    render(RAY_TYPE.CAMERA);
    // Read in this frame, before the probe's own draws: a frame between them changes what it draws.
    const sun = cubeSun(drawn, setting(material, 'sun_threshold'));
    render(lightPath ? RAY_TYPE.DIFFUSE : RAY_TYPE.GLOSSY);
    const sh = cubeHarmonics(drawn);
    if (lightPath) render(RAY_TYPE.GLOSSY);
    box.metadata.baked = true;
    const polynomial = await sh;
    if (id === bakes) onSun(await sun, { angle: setting(material, 'sun_angle') ?? 0, shadow: setting(material, 'use_sun_shadow') ?? true });
    await new HDRFiltering(scene.getEngine()).prefilter(drawn);
    if (id === bakes) {
      const filtered = drawn.getInternalTexture();
      filtered.incrementReferences();
      texture._texture?.dispose();
      Object.assign(texture, { _texture: filtered, lodGenerationScale: drawn.lodGenerationScale, lodGenerationOffset: drawn.lodGenerationOffset, _prefiltered: true });
      texture.sphericalPolynomial = polynomial;
      onTexture(texture);
    }
    probe.dispose();
  };
  return {
    texture,
    get baked() { return !!texture.getInternalTexture(); },
    get box() { return box; },
    set(material) {
      if (box?.material === material) return;
      box?.dispose(false, false);
      box = null;
      onSun(null);
      if (!material) return;
      box = MeshBuilder.CreateBox('__worldNodes', { size: 2 }, scene);
      Object.assign(box, { material, infiniteDistance: true, isPickable: false, applyFog: false, doNotSerialize: true, alwaysSelectAsActiveMesh: true, layerMask: 0,
        metadata: { editable: false, baked: false } });
    },
    // Per view: shown where it is rendered; the probe drawn before the next frame of one in scene linear colors.
    show(rendered, linear) {
      if (!box) return;
      box.layerMask = rendered ? SHOWN : 0;
      if (rendered && linear && !box.metadata.baked && !baking) baking = scene.onBeforeRenderObservable.addOnce(() => { if (box) bake(); else baking = null; });
    },
    dispose() { box?.dispose(false, false); texture.dispose(); if (baking) scene.onBeforeRenderObservable.remove(baking); },
  };
}
// Whether a render target's passes have the shaders to draw `mesh`: a probe draws in render passes of its own, whose
// shaders compile apart from the views'; drawn before they are ready, it holds only its clear color.
export function readyInPasses(target, mesh) {
  const engine = mesh.getEngine(), current = engine.currentRenderPassId;
  try {
    return target.renderPassIds.every((pass) => {
      engine.currentRenderPassId = pass;
      return mesh.subMeshes.every((subMesh) => mesh.material.isReadyForSubMesh(mesh, subMesh));
    });
  } finally { engine.currentRenderPassId = current; }
}
const newProbe = (scene) => uprightProbe('__worldNodesProbe', 256, scene);
