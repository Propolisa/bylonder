// Shares a process
// EEVEE's Transparent Shadows on Babylon's shadow maps: transparent casters are drawn, dithered by their alpha unless their
// material's setting is off, which draws them opaque (a material drawing its own shadow keeps every texel).
import assert from 'node:assert/strict';
import { OPAQUE_SHADOW, transparentShadows } from '../src/overrides/babylon/transparent-shadow.js';
import '../src/nodes/blender/shader-blocks.js';
import { BlenderNodeMaterial } from '../src/io_scene_babylon/runtime/node-materials.js';
import { castsTransparentShadow } from '../src/io_scene_babylon/runtime/shadow-maps.js';
import { setShaderHost, shaderHost } from '../src/io_scene_babylon/runtime/shader-host.js';

const generator = transparentShadows({ _isReadyCustomDefines(defines) { defines.push('#define CASCADED'); } }, (material) => material?.casts !== false);
assert.ok(generator.transparencyShadow && generator.enableSoftTransparentShadow, 'transparent casters drawn, dithered by their alpha');
const definesFor = (material) => {
  const defines = ['#define SM_SOFTTRANSPARENTSHADOW 1'];
  generator._isReadyCustomDefines(defines, { getMaterial: () => material }, false);
  return defines;
};
assert.deepEqual(definesFor({}), ['#define SM_SOFTTRANSPARENTSHADOW 1', '#define CASCADED'], "Blender's default: its shadow lets light through");
assert.deepEqual(definesFor({ casts: false }), ['#define SM_SOFTTRANSPARENTSHADOW 0', '#define CASCADED', `#define ${OPAQUE_SHADOW}`],
  'Transparent Shadows off: opaque, the generator\'s own defines kept');
assert.equal(castsTransparentShadow(null), true, 'a caster without a material lets light through as Blender\'s default');
// A material's setting comes through the shader host: Blender's data in the app, the IR on a page.
const settings = new Map(), node = Object.create(BlenderNodeMaterial.prototype), { setting } = shaderHost;
setShaderHost({ setting: (owner, path) => (owner === node && path === 'use_transparent_shadow' ? settings.get(owner) : setting(owner, path)) });
assert.equal(castsTransparentShadow(node), true, 'a node material lets light through by default');
settings.set(node, false);
assert.equal(castsTransparentShadow(node), false, "and casts opaque by its material's setting");
console.log('Transparent shadows: a caster\'s shadow is dithered by its alpha, or opaque with its material\'s Transparent Shadows off');
