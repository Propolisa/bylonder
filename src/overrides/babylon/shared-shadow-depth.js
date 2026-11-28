// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's ShadowDepthWrapper (its _makeEffect): submeshes that draw with one shader and one set of depth defines share one depth program, as Babylon compiles one per submesh (gaku: hundreds, half a minute after a sun appears); goes when Babylon shares them.
import { DrawWrapper, ShadowDepthWrapper } from '@babylonjs/core';
// The GLSL includes the wrapper puts in a material's shader, which a page importing Babylon module by module on WebGPU
// (whose shadow generator loads the WGSL ones) has not loaded.
import '@babylonjs/core/Shaders/ShadersInclude/shadowMapFragment.js';
import '@babylonjs/core/Shaders/ShadersInclude/shadowMapFragmentExtraDeclaration.js';
import '@babylonjs/core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow.js';
import '@babylonjs/core/Shaders/ShadersInclude/shadowMapVertexExtraDeclaration.js';
import '@babylonjs/core/Shaders/ShadersInclude/shadowMapVertexMetric.js';
import '@babylonjs/core/Shaders/ShadersInclude/shadowMapVertexNormalBias.js';

export class SharedShadowDepthWrapper extends ShadowDepthWrapper {
  _makeEffect(subMesh, defines, shadowGenerator, passIdForDrawWrapper) {
    const drawn = this._subMeshToEffect.get(subMesh);
    if (drawn && !this._subMeshToDepthWrapper.get(subMesh, shadowGenerator)) {
      const [effect, renderPassId] = drawn, mainDrawWrapper = new DrawWrapper(this._scene.getEngine());
      mainDrawWrapper.defines = subMesh._getDrawWrapper(renderPassId)?.defines ?? null;
      const params = { drawWrapper: [], mainDrawWrapper, depthDefines: '', token: `blenderDepth${effect.uniqueId}` };
      params.drawWrapper[passIdForDrawWrapper] = mainDrawWrapper;
      this._subMeshToDepthWrapper.set(subMesh, shadowGenerator, params);
    }
    const effect = super._makeEffect(subMesh, defines, shadowGenerator, passIdForDrawWrapper);
    // Its material's defines, which binding it reads, as soon as the material has them: a depth program made while the
    // material compiled in a pass without them (a sun added at the switch) would bind with none and throw.
    const params = this._subMeshToDepthWrapper.get(subMesh, shadowGenerator);
    if (params && !params.mainDrawWrapper.defines) {
      const materialDefines = subMesh._getDrawWrapper(drawn?.[1])?.defines ?? subMesh.materialDefines;
      if (materialDefines) for (const wrapper of [params.mainDrawWrapper, ...params.drawWrapper]) if (wrapper) wrapper.defines = materialDefines;
    }
    return effect;
  }

  // A node material binds nothing while it builds (its blocks are the next build's): its casters wait, as its surface
  // does (NodeMaterial.isReadyForSubMesh).
  isReadyForSubMesh(...args) {
    return this.baseMaterial._buildWasSuccessful !== false && super.isReadyForSubMesh(...args);
  }
}
