// Previews of materials, lights, worlds, textures and images as Blender renders them (render_preview.cc ED_preview_shader_job for a
// panel's preview, ED_preview_icon_job for an ID's icon): Blender's preview scene (preview-scene.js) with the ID's
// material, light or world, drawn by Babylon on the app's engine into a small target after the views' frame, cached
// and scheduled by preview-cache.js. A material is built in the preview scene as the views' was, so a preview matches
// Material Preview. An ID's key is its material's serialized form and its Main data with its preview settings; the
// scene's view transform and EEVEE Parity are every preview's.
//
// API: createPreviewRenderer({ engine, world }) gives preview-cache.js's request and subscribe, and stats: { renders,
// lastMs, totalMs } (a preview's draw time, its samples' together), dispose().
import { Constants, Material, NodeMaterial, RenderTargetTexture } from '@babylonjs/core';
import { buildMaterial, nodeMaterialFromTree } from '../../nodes/blender/shader-nodes.js';
import { eeveeParity, eeveeParityChanged, setEeveeParity } from '../../draw/eevee-parity.js';
import { idStruct, pointerStruct } from '../../python/bpy_rna.js';
import { loadPreviewScene, SIMPLE_WORLD } from './preview-scene.js';
import { lightFields } from '../../blenkernel/light/light-fields.js';
import { setDitherOffset } from '../../render/dither.js';
import { createPreviewCache } from './preview-cache.js';
import { studioLights } from '../../bmesh/bmesh-wasm.js';
import { textureValue } from '../../blenkernel/texture/texture.js';
import { imageBuffer } from '../../imbuf/image-textures.js';

// A panel's preview at most this size (an icon is drawn at the size it shows).
const MAX_SIZE = 512;
// Material copies kept in the preview scene.
const COPIES = 8;
// Samples of a preview showing hashed transparency.
const DITHERED_SAMPLES = 8;
// Samples a pixel along each axis.
const SUPERSAMPLE = 2;
// A preview whose shaders are not ready by then draws as it is.
const COMPILE_MS = 10000;
// What studio light icons may take of a frame.
const ICON_BUDGET_MS = 8;

// cyrb53: a fast 53-bit hash of a string.
export function hash(text, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
// A serialized material without what differs between equal copies: its blocks' and its own ids, renumbered in order.
export function contentOf(serialized) {
  const ids = new Map(), id = (value) => { if (!ids.has(value)) ids.set(value, ids.size); return ids.get(value); };
  return JSON.stringify(serialized, (name, value) => (/^(id|uniqueId|targetBlockId|outputNodeId)$/.test(name) && value != null ? id(value) : value));
}

const ID_KINDS = { Material: 'MATERIAL', Light: 'LIGHT', World: 'WORLD', Image: 'IMAGE' };
// A texture's type (Blender's Texture subtypes: CloudsTexture, ...) is a texture.
const kindOfStruct = (identifier) => ID_KINDS[identifier] ?? (identifier.endsWith('Texture') ? 'TEXTURE' : null);
// blender-port: render_preview.cc shader_preview_texture: the texture evaluated at each pixel, x and y from -1 by the
// preview's height (rows from the bottom), as RGB and alpha.
function textureImage(tex, width, height) {
  const rgb = new Float32Array(width * height * 3), alpha = new Float32Array(width * height).fill(1);
  for (let row = 0; row < height; row++) {
    const y = ((height - 1 - row) / height) * 2 - 1;
    for (let x = 0; x < width; x++) rgb.set(textureValue(tex, [(x / height) * 2 - 1, y, 0]).slice(1, 4), (row * width + x) * 3);
  }
  return { rgb, alpha };
}
// What a texture shows, for its preview's key: its values on a coarse grid (any setting that changes it shows there).
const textureKey = (tex) => hash(JSON.stringify(textureImage(tex, 8, 8).rgb.map((v) => Math.round(v * 1e4))));
const toSRGB = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
// blender-port: render_preview.cc icon_copy_rect: the image (by address) scaled to fit a size and centered in it, as
// display RGB and alpha (0 to 1), top row first; null while it has no pixels.
function imageFitted(address, width, height) {
  const buffer = imageBuffer(address);
  if (!buffer) return null;
  const { width: w, height: h, float, data, pixels } = buffer, scale = Math.min(width / w, height / h);
  const ex = Math.max(1, Math.floor(w * scale)), ey = Math.max(1, Math.floor(h * scale)), dx = (width - ex) >> 1, dy = (height - ey) >> 1;
  const rgb = new Float32Array(width * height * 3), alpha = new Float32Array(width * height);
  for (let y = 0; y < ey; y++) {
    for (let x = 0; x < ex; x++) {
      const from = (Math.floor(((ey - 1 - y + 0.5) * h) / ey) * w + Math.floor(((x + 0.5) * w) / ex)) * 4, to = (dy + y) * width + dx + x;
      const a = float ? pixels[from + 3] : pixels[from + 3] / 255;
      for (let c = 0; c < 3; c++) {
        const value = pixels[from + c];
        rgb[to * 3 + c] = !float ? value / 255 : data ? value : toSRGB(a ? value / a : value);
      }
      alpha[to] = a;
    }
  }
  return { rgb, alpha };
}
const plain = (value) => (value && typeof value === 'object' && Symbol.iterator in value ? Array.from(value) : value);
const lightOf = (rna) => ({ type: rna.type, settings: Object.fromEntries(lightFields(rna.type).map((name) => [name, plain(rna[name])])) });

export function createPreviewRenderer({ engine, world }) {
  const sync = () => world.mainSync;
  const stats = { renders: 0, lastMs: 0, totalMs: 0 };
  let preview = null, loading = null;

  // What an ID shows, as a key; null while it cannot be drawn (a material no view has yet, an image without pixels).
  function contentKey(record) {
    const [, address] = record.pointer, rna = pointerStruct(...record.pointer);
    const main = JSON.stringify(sync()?.shadingTree(address) ?? null);
    if (record.kind === 'MATERIAL') {
      const material = sync()?.materialFor(address);
      return material ? hash(contentOf(material.serialize()) + main + rna.preview_render_type + rna.use_preview_world) : null;
    }
    if (record.kind === 'LIGHT') return hash(JSON.stringify(lightOf(rna).settings));
    if (record.kind === 'TEXTURE') return textureKey(address);
    if (record.kind === 'IMAGE') {
      const image = imageFitted(address, 16, 16);
      return image && hash(JSON.stringify(image));
    }
    return hash(main + JSON.stringify(plain(rna.color)));
  }
  const settingsKey = () => {
    const sce = sync()?.blender.scene, view = sce && idStruct(sce).view_settings;
    return [view?.view_transform, view?.look, view?.exposure, view?.gamma, eeveeParity(world.scene)].join('|');
  };
  const kindOf = (pointer) => kindOfStruct(pointerStruct(...pointer).bl_rna.identifier);
  const cache = createPreviewCache({ engine, kindOf, contentKey, settingsKey, startJob });

  // Main updated IDs (an edit, an undo); the depsgraph updates a material whose node group changed too.
  const watching = [];
  const watch = () => {
    if (watching.length || !sync()) return;
    watching.push(sync().onEvaluated((updates) => cache.changed([...updates.keys()])));
    const parity = eeveeParityChanged.add((scene) => { if (scene === world.scene) cache.changed(null); });
    watching.push(() => eeveeParityChanged.remove(parity));
  };
  const size = (value) => Math.max(8, Math.min(MAX_SIZE, Math.round(value)));
  const request = ({ width, height, ...slot }) => {
    watch();
    return cache.request({ ...slot, width: size(width), height: size(height) });
  };

  // A preview's job: the preview scene set up, its shaders compiled over frames (never blocking one), then drawn into
  // the target, a sample a frame, and its samples' mean read back as an image.
  function startJob(slot, done) {
    // A texture's is evaluated (shader_preview_texture) and an image's its own pixels: neither is rendered.
    if (slot.record.kind === 'TEXTURE' || slot.record.kind === 'IMAGE') {
      return { step() {
        const shown = (slot.record.kind === 'IMAGE' ? imageFitted : textureImage)(slot.record.pointer[1], slot.width, slot.height);
        if (!shown) return void done(null);
        const rgb = slot.record.kind === 'IMAGE' ? shown.rgb : sync().blender.displayTransform(shown.rgb);
        imageURL(rgb, shown.alpha, slot).then(done, (error) => { console.error(error); done(null); });
        this.step = () => {};
      } };
    }
    if (!preview) {
      loading ??= loadPreviewScene(engine, { shadingTree: (id) => sync()?.shadingTree(id) })
        .then((made) => { preview = made; }, (error) => { console.error(error); loading = null; });
      return { step: () => { if (preview || !loading) done(null); } };
    }
    setUp(slot);
    const since = performance.now(), waiting = () => !ready() && performance.now() - since < COMPILE_MS;
    // Hashed transparency (EEVEE's Dithered surfaces) averages over samples, as the views' film accumulates them.
    const samples = preview.scene.meshes.some((mesh) => mesh.isEnabled() && mesh.material?.blenderDithered) ? DITHERED_SAMPLES : 1;
    let sum = null, taken = 0, drawing = 0, reading = false;
    const finish = () => {
      setDitherOffset(preview.scene, 0);
      Object.assign(stats, { renders: stats.renders + 1, lastMs: drawing, totalMs: stats.totalMs + drawing });
      const { rgb, alpha } = resolve(sum.map((v) => v / samples), target.getSize(), slot, !engine.isWebGPU);
      return imageURL(sync().blender.displayTransform(rgb), alpha, slot);
    };
    return {
      // A sample is kept once the shaders are still ready after its draw (which a draw's first use of what it shows,
      // such as its world's probe, can make stale).
      step() {
        if (reading || waiting()) return;
        const started = performance.now();
        setDitherOffset(preview.scene, taken / samples);
        preview.scene.render(false);
        if (waiting()) return;
        reading = true;
        target.readPixels().then((pixels) => {
          const values = new Float32Array(pixels.buffer);
          if (sum) for (let i = 0; i < values.length; i++) sum[i] += values[i];
          else sum = Float32Array.from(values);
          drawing += performance.now() - started;
          reading = false;
          if (++taken === samples) return finish().then(done);
        }).catch((error) => { console.error(error); done(null); });
      },
    };
  }

  // The previewed materials' copies in the preview scene, by their key, the most recent kept: an icon and a panel of
  // one material share theirs.
  const copies = new Map();
  function copyFor(record) {
    if (!copies.has(record.key)) {
      const address = record.pointer[1];
      copies.set(record.key, copyOf(sync(), address, preview.scene));
      while (copies.size > COPIES) { const [key, oldest] = copies.entries().next().value; copies.delete(key); oldest?.dispose(false, false); }
    }
    return copies.get(record.key);
  }

  // Whether what the preview shows is ready for the target's render pass, which draws with shaders of its own (each
  // check compiling what is missing, without waiting for it): its probe, its lights and its meshes' shaders.
  function ready() {
    const pass = target.renderPassId, current = engine.currentRenderPassId;
    engine.currentRenderPassId = pass;
    try {
      const drawable = (mesh, material = mesh.material) => !material._buildIsInProgress
        && mesh.subMeshes.every((subMesh) => material.isReadyForSubMesh(mesh, subMesh) && subMesh._getDrawWrapper(pass)?.effect?.isReady());
      // An area light draws nothing until its LTC tables load.
      return preview.ready() && preview.scene.lights.every((light) => !light.isEnabled() || light._isReady())
        && preview.scene.meshes.every((mesh) => !mesh.isEnabled() || !mesh.material || drawable(mesh));
    } finally { engine.currentRenderPassId = current; }
  }

  // preview_prepare_scene: the ID's copy in the preview scene, with its collection, world and image processing.
  function setUp(slot) {
    const { scene } = preview, rna = pointerStruct(...slot.record.pointer), kind = slot.record.kind;
    setEeveeParity(scene, eeveeParity(world.scene));
    const material = kind === 'MATERIAL' ? copyFor(slot.record) : null;
    const sceneWorld = kind === 'MATERIAL' && rna.use_preview_world && !slot.icon;
    const simpleWorld = kind === 'LIGHT' ? SIMPLE_WORLD.LIGHT : SIMPLE_WORLD.MATERIAL;
    preview.show({
      type: kind === 'MATERIAL' ? rna.preview_render_type : kind === 'LIGHT' ? 'LAMP' : 'SKY', material, icon: slot.icon, world: simpleWorld,
      environment: sceneWorld ? world.scene.environmentTexture : null, light: kind === 'LIGHT' ? { ...lightOf(rna), key: slot.record.key } : null,
    });
    // Drawn in scene linear, as a rendered view draws, the scene's display transform applied to the result.
    scene.imageProcessingConfiguration.applyByPostProcess = true;
    // R_ADDSKY: a panel's preview over its world, an icon's on nothing (R_ALPHAPREMUL).
    scene.clearColor.set(...simpleWorld, slot.icon ? 0 : 1);
    setTarget(slot);
  }

  // The preview camera's target, of the slot's size times SUPERSAMPLE: its pixels averaged down, as Blender's preview
  // render takes several samples a pixel.
  let target = null;
  function setTarget({ width, height }) {
    const wanted = { width: width * SUPERSAMPLE, height: height * SUPERSAMPLE };
    if (target?.getSize().width === wanted.width && target.getSize().height === wanted.height) return;
    target?.dispose();
    target = new RenderTargetTexture('__preview', wanted, preview.scene, { generateMipMaps: false, doNotChangeAspectRatio: true, type: Constants.TEXTURETYPE_FLOAT });
    preview.camera.outputRenderTarget = target;
  }

  // A studio light's icon (a world's sphere, a studio light's lit sphere, a MatCap) as Blender draws it on the CPU
  // (studiolight.cc), as an image URL, drawn once (null until drawn): as many a frame as fit in its budget.
  const studioIcons = new Map(), studioQueue = [];
  const studioLightIcon = (icon) => {
    if (studioIcons.has(icon)) return studioIcons.get(icon);
    studioIcons.set(icon, null);
    if (studioQueue.push(icon) === 1) requestAnimationFrame(drawStudioIcons);
    return null;
  };
  const studioIconURL = async ({ size, data }) => {
    const image = new ImageData(size, size), row = size * 4;
    for (let y = 0; y < size; y++) image.data.set(data.subarray((size - 1 - y) * row, (size - y) * row), y * row);
    const canvas = new OffscreenCanvas(size, size);
    canvas.getContext('2d').putImageData(image, 0, 0);
    return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }));
  };
  function drawStudioIcons() {
    const start = performance.now();
    while (studioQueue.length && performance.now() - start < ICON_BUDGET_MS) {
      const icon = studioQueue.shift(), drawn = studioLights.icon(icon);
      if (drawn) studioIconURL(drawn).then((url) => { studioIcons.set(icon, url); cache.notify(); });
    }
    if (studioQueue.length) requestAnimationFrame(drawStudioIcons);
  }

  return {
    request,
    studioLightIcon,
    subscribe: cache.subscribe,
    stats,
    // The preview scene, once loaded (checks).
    get scene() { return preview?.scene ?? null; },
    dispose() {
      watching.forEach((fn) => fn());
      cache.dispose();
      target?.dispose();
      preview?.dispose();
    },
  };
}

// The views' material of a Main Material (`ma`) copied into the preview scene: one of Blender's nodes built as the
// views' was, from its tree in Main as it is now, another node material through its serialized blocks, others through
// Babylon's parser, shaded from Main as the views' own.
function copyOf(sync, ma, scene) {
  const material = sync.materialFor(ma);
  if (!material) return null;
  const name = `__preview ${material.name}`;
  if (material.blenderTree && !material.metadata?.wbGraphEdited) return nodeMaterialFromTree(name, scene, sync.shadingTree(ma) ?? material.blenderTree).material;
  const serialized = material.serialize();
  if (!(material instanceof NodeMaterial)) {
    const copy = Material.Parse(serialized, scene, '');
    sync.shadeCopy(copy, ma);
    return copy;
  }
  const copy = new NodeMaterial(name, scene);
  copy.parseSerializedObject(serialized);
  buildMaterial(copy);
  return copy;
}

// Scene linear RGBA read from a target of `from` size at `to` size: each pixel the mean of its samples (its color
// weighted by their coverage, in scene linear, as a render's samples add up), its rows flipped where they were read
// bottom first (WebGL). Gives { rgb, alpha }, a pixel's color apart from its coverage.
export function resolve(pixels, from, to, bottomFirst) {
  const k = from.width / to.width, rgb = new Float32Array(to.width * to.height * 3), alpha = new Float32Array(to.width * to.height);
  for (let y = 0; y < to.height; y++) for (let x = 0; x < to.width; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
      const sy = y * k + j, p = ((bottomFirst ? from.height - 1 - sy : sy) * from.width + x * k + i) * 4, w = Math.min(1, Math.max(0, pixels[p + 3]));
      r += pixels[p] * w; g += pixels[p + 1] * w; b += pixels[p + 2] * w; a += w;
    }
    const o = y * to.width + x;
    if (a) rgb.set([r / a, g / a, b / a], o * 3);
    alpha[o] = a / (k * k);
  }
  return { rgb, alpha };
}

// Display RGB (0 to 1) and coverage as a PNG's URL.
async function imageURL(rgb, alpha, { width, height }) {
  const image = new ImageData(width, height);
  for (let i = 0; i < alpha.length; i++) image.data.set([rgb[i * 3] * 255, rgb[i * 3 + 1] * 255, rgb[i * 3 + 2] * 255, alpha[i] * 255], i * 4);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').putImageData(image, 0, 0);
  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }));
}
