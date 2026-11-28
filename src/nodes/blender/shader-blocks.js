// Blender's shader nodes as the node material builder's library (io_scene_babylon/runtime/node-materials.js): one
// block class per Blender node type, registered under its idname; a node's code is Blender's GLSL, linked as the node's
// GPU function links it. What Blender's GPU code reads of the point it shades (g_data, attributes, the object's
// texture space) is the builder's geometry, in Blender's axes (point). A closure (a SHADER socket) is what a surface
// reflects, emits and lets through, as EEVEE gathers it (STAND_INS bl_closure); Material Output lights it once with
// Babylon's PBR block (BlenderSurfaceBlock) and writes it through the scene's image processing (BlenderDisplayBlock).
import {
  ClipPlanesBlock, Color4, ColorMergerBlock, ColorSplitterBlock, Constants, FogBlock, FragmentOutputBlock, ImageProcessingBlock, InputBlock,
  NodeMaterialBlock, NodeMaterialBlockConnectionPointTypes as T, NodeMaterialBlockTargets as Targets, ReflectionBlock, RefractionBlock, RegisterClass,
  ShaderStore, SubSurfaceBlock, TransformBlock, VertexOutputBlock,
} from '@babylonjs/core';
import { repeatZoneBlocks } from './repeat-zone.js';
import { functions } from './gpu-library.js';
import { BLENDER_GLSL, engineGLSL, glslFunction } from './glsl.js';
import { LUMINANCE } from '../../io_scene_babylon/runtime/sockets.js';
import { availability, declaration, defaults } from './declarations.js';
import { stack } from '../../io_scene_babylon/runtime/node-code.js';
import { defaultColorRamp } from '../../blenkernel/colorband-data.js';
import { defaultCurveMapping, plainCurveMapping } from '../../blenkernel/curvemapping-data.js';
import { CurvesGeometryBlock, CurvesNormalBlock } from '../../draw/curves.js';
import { VIEW_FORWARD, viewEye, viewForward } from '../../draw/draw-view.js';
import { eeveeLightShapes, eeveeParity, eeveeParityChanged } from '../../draw/eevee-parity.js';
import { nodeFastGI, occludeIrradiance } from '../../draw/fast-gi.js';
import { LIGHT_CONTRIBUTION_UNIFORMS, lightContribution, scaleLightContribution } from '../../draw/light-contribution.js';
import { RECEIVER_FUNCTIONS, RECEIVER_NORMAL, receiverOffsetIncludes, shadowReceiverOffset } from '../../overrides/babylon/shadow-receiver-offset.js';
import { refractionTexture } from '../../draw/screen-refraction.js';
import { subsurfaceProfile } from '../../draw/subsurface.js';
import { TRANSLUCENCY_DEFINE, TRANSLUCENCY_UNIFORMS, translucency, translucencyUniforms } from '../../draw/translucency.js';
import { THICKNESS_INCLUDE, TRANSMIT_INCLUDE, translucencyFunctions } from '../../draw/translucency-shaders.js';
import { DITHER_FUNCTIONS, ditherOffset } from '../../render/dither.js';
import { readsSceneDepth, sceneDepth } from '../../render/scene-depth.js';
import { BlenderFroxelPositionBlock, bindVolumeBounds, FROXEL_CLIP, FROXEL_CORNER, FROXEL_SLICE, VOLUME_BOUNDS, VOLUME_MATERIAL, VOLUME_TARGETS, volumeWrite } from '../../draw/volume-blocks.js';
import { AREA_SPECULAR, CLUSTERED_SPECULAR, LIGHT_SPECULAR } from '../../blenkernel/light/area-specular.js';
import { BSDF_LUT_FUNCTIONS, LIGHT_LTC_FUNCTIONS, LIGHT_LUT, LUT_SAMPLE, lightLut, shapeLights } from '../../blenkernel/light/light-ltc.js';
import { debugTermCode, debugTermDefines, debugViewCode, debugViewDefines } from './debug-view.js';
import { usesAreaLights } from '../../overrides/babylon/area-light-used.js';
import { AREA_PRE_LIGHTING } from '../../overrides/webgpu/samplers.js';
import { AreaLitPBRBlock } from '../../overrides/babylon/pbr-block-area-lights.js';
import { SharedShadowDepthWrapper } from '../../overrides/babylon/shared-shadow-depth.js';
import '../../overrides/babylon/graph-roots.js';
import { setting, shaderHost } from '../../io_scene_babylon/runtime/shader-host.js';
import {
  ATTRIBUTE, askForAttributes, attributeBlock, blenderShader, BlenderShaderBlock, buildMaterial, displacesMesh, geometryBlock, helper, meshValue, OUTPUT_VALUES, POINT,
  RAY_TYPE, setNodeLibrary, setShadingNormal, transformed, wire, worldPosition,
} from '../../io_scene_babylon/runtime/node-materials.js';
import { ATLAS, CAPTURE, DEFINE as VOLUME_PROBES, GRIDS, SAMPLERS as PROBE_SAMPLERS, volumeProbeFunctions, volumeProbeLambert, volumeProbeSample } from '../../draw/volume-probe-shader.js';

export { setShaderHost, setting, shaderHost } from '../../io_scene_babylon/runtime/shader-host.js';

const DIMENSIONS = ['1D', '2D', '3D', '4D'];
const sortedStops = (ramp) => [...ramp.elements].sort((a, b) => a.position - b.position);

// blender-port: node_shader_bsdf_principled.cc, node_shader_subsurface_scattering.cc: EEVEE scales a Random Walk's radius
// by 4 pi, its legacy approximation's 1 / (4 pi) undone.
const randomWalkScale = (method) => (method === 'RANDOM_WALK' ? 4 * Math.PI : 1);
// g_data as EEVEE's surface shaders fill it (eevee_surf_common.bsl.hh init_globals, init_globals_curves), and the
// object's and view's matrices and infos its draw manager binds (draw_resource.hh ObjectInfos, ObjectMatrices).
const G_DATA = ['bl_g_data', ['$P', '$N', '$camera_position', '$is_strand', '$hair_radius', '$hair_curve_N', '$hair_strand_id'], []];
const ENGINE = ['bl_engine', ['$model', '$model_inverse', '$viewmat', '$viewinv', '$winmat', '$object_color', '$object_info'], []];
const ENGINE_STEPS = [G_DATA, ENGINE];
// Each node's steps from its properties (see node-code.js), as its C++ GPU function links them. `connected(id)` tells
// whether an input is linked, `linked(id)` whether an output is (GPUNodeStack's link and hasoutput).
export const SHADER_NODES = {
  // node_shader_math.cc, gpu_shader_math
  ShaderNodeMath: (p, decl) => [
    stack(functions.math[p.operation], decl),
    p.use_clamp && ['clamp_value', ['@Value', 0, 1], ['@Value']],
  ],
  // node_shader_mix.cc, gpu_shader_mix
  ShaderNodeMix: (p) => {
    const type = { FLOAT: 'Float', VECTOR: 'Vector', RGBA: 'Color' }[p.data_type];
    if (!type) return [];
    const nonUniform = p.data_type === 'VECTOR' && p.factor_mode === 'NON_UNIFORM', factor = nonUniform ? 'Factor_Vector' : 'Factor_Float';
    const name = { FLOAT: 'node_mix_float', VECTOR: nonUniform ? 'node_mix_vector_non_uniform' : 'node_mix_vector', RGBA: functions.mix_color[p.blend_type] }[p.data_type];
    return [
      p.clamp_factor && (nonUniform ? ['node_mix_clamp_vector', [factor, [0, 0, 0], [1, 1, 1]], [factor]] : ['node_mix_clamp_value', [factor, 0, 1], [factor]]),
      [name, [factor, 'A_' + type, 'B_' + type], ['@Result_' + type]],
      p.data_type === 'RGBA' && p.clamp_result && ['node_mix_clamp_color', ['@Result_Color', [0, 0, 0, 0], [1, 1, 1, 1]], ['@Result_Color']],
    ];
  },
  // node_shader_tex_noise.cc, node_shader_gpu_tex_noise: an unlinked vector is Generated (node_shader_gpu_default_tex_coord).
  ShaderNodeTexNoise: (p, decl, context) =>
    texture(decl, context, functions.noise[p.noise_type][DIMENSIONS.indexOf(p.noise_dimensions)], [p.normalize ? 1 : 0, context.linked('Color') ? 1 : 0]),
  // node_shader_tex_image.cc, node_shader_gpu_tex_image: an unlinked vector is the default UV map; the Color output's
  // alpha as the Alpha output's use asks, from what the texture holds: a float buffer premultiplied, a byte buffer
  // straight (imbuf/image-textures.js imagePremultiplied), where Blender's holds a straight float image straight.
  ShaderNodeTexImage: (p, decl, { connected, linked, image }) => {
    const ima = image();
    if (!ima) return [['node_tex_image_empty', [], ['@Color', '@Alpha']]];
    const premul = ima.alpha_mode === 'PREMUL', alpha = linked('Alpha');
    const steps = ['CHANNEL_PACKED', 'NONE'].includes(ima.alpha_mode) || ima.colorspace_settings.is_data ? ['color_alpha_clear']
      : !ima.is_float ? [alpha ? 'color_alpha_clear' : 'color_alpha_premultiply']
      : alpha ? ['color_alpha_unpremultiply', !premul && 'color_alpha_clear'] : [premul && 'color_alpha_clear'];
    const vector = connected('Vector') ? 'Vector' : '$uv', cubic = ['Cubic', 'Smart'].includes(p.interpolation);
    // A UDIM image samples its tiles' array through its tile map, as Blender's flat projection of one does.
    const sampled = ima.source === 'TILED' && p.projection === 'FLAT'
      ? [[cubic ? 'node_tex_tile_cubic' : 'node_tex_tile_linear', [vector, { image: ima, tiled: 'array' }, { image: ima, tiled: 'map' }], ['@Color', '@Alpha']]]
      : imageProjection(p, vector, { image: ima }, cubic);
    return [
      ...sampled,
      ...(linked('Color') ? steps.filter(Boolean).map((name) => [name, ['@Color'], ['@Color']]) : []),
    ];
  },
  // node_shader_tex_environment.cc, node_shader_gpu_tex_environment: an unlinked vector is the shaded point's position
  // (node_tex_coord_position), the Color output premultiplied unless the image's alpha says otherwise.
  ShaderNodeTexEnvironment: (p, decl, { connected, linked, image }) => {
    const ima = image(), vector = connected('Vector') ? 'Vector' : '$P';
    if (!ima) return [['node_tex_environment_empty', [vector], ['@Color']]];
    const equirectangular = p.projection === 'EQUIRECTANGULAR', closest = p.interpolation === 'Closest';
    const sample = closest || p.interpolation === 'Linear' ? 'node_tex_image_linear' : 'node_tex_image_cubic';
    const clear = ['CHANNEL_PACKED', 'NONE', 'PREMUL'].includes(ima.alpha_mode) || ima.colorspace_settings.is_data;
    return [
      [equirectangular ? 'node_tex_environment_equirectangular' : 'node_tex_environment_mirror_ball', [vector], [['#uv', 'vec3']]],
      [sample, ['#uv', { image: ima, extension: p.projection, interpolation: equirectangular && !closest ? 'Environment' : p.interpolation }], ['@Color', ['#alpha', 'float']]],
      linked('Color') && [clear ? 'color_alpha_clear' : 'color_alpha_premultiply', ['@Color'], ['@Color']],
    ];
  },
  // node_shader_tex_sky.cc, node_shader_gpu_tex_sky: Single and Multiple Scattering sample the sky Blender precomputes
  // (GPU_image_sky, one layer); an unlinked vector is Generated.
  ShaderNodeTexSky: (p, decl, { connected }) => {
    const sky = NISHITA.includes(p.sky_type) ? shaderHost.skyTexture(p) : null;
    if (!sky) return [];
    const [type, rotation, ...rows] = sky.params;
    return [['node_tex_sky_nishita', [connected('Vector') ? 'Vector' : '$orco', type, rotation, rows.slice(0, 3), rows.slice(3, 6), rows.slice(6, 9), { sky }, 0], ['@Color']]];
  },
  // node_shader_color_ramp.cc, gpu_shader_valtorgb
  ShaderNodeValToRGB: (p, decl) => {
    const ramp = p.color_ramp, stops = sortedStops(ramp), outs = ['@Color', '@Alpha'];
    if (stops.length === 1) return [['set_rgba', [stops[0].color], ['@Color']]];
    if (stops.length === 2 && ramp.color_mode === 'RGB') {
      const [a, b] = stops, mul = 1 / (b.position - a.position), mulBias = [mul, -mul * a.position];
      if (ramp.interpolation === 'LINEAR') return [['valtorgb_opti_linear', ['Fac', mulBias, a.color, b.color], outs]];
      if (ramp.interpolation === 'CONSTANT') return [['valtorgb_opti_constant', ['Fac', Math.max(a.position, b.position), a.color, b.color], outs]];
      if (ramp.interpolation === 'EASE') return [['valtorgb_opti_ease', ['Fac', mulBias, a.color, b.color], outs]];
    }
    const table = { texture: shaderHost.colorRampTable(ramp) };
    return [[ramp.interpolation === 'CONSTANT' ? 'valtorgb_nearest' : 'valtorgb', ['Fac', table, 0.5], outs]];
  },
  // node_shader_tex_coord.cc, node_shader_gpu_tex_coord
  ShaderNodeTexCoord: (p, decl) => [['bl_tex_coord', ['$orco', '$object_normal', '$uv', '$object', '$camera', '$window', '$reflection'], decl.outputs.map((s) => '@' + s.identifier)]],
  // node_shader_bump.cc, gpu_shader_bump: no height is no bump; an unlinked normal is the shaded point's.
  ShaderNodeBump: (p, decl, { connected }) => {
    const normal = connected('Normal') ? 'Normal' : '$N';
    if (!connected('Height')) return [['bl_vector_copy', [normal], ['@Normal']]];
    return [G_DATA, ['node_bump', ['Strength', 'Distance', 'Filter Width', 'Height', normal, '$height_xy', p.invert ? -1 : 1], ['@Normal']]];
  },
  // node_shader_hair_info.cc, node_shader_gpu_hair_info
  ShaderNodeHairInfo: (p, decl) => [G_DATA, ['node_hair_info', ['$hair_intercept', '$hair_length'], decl.outputs.map((s) => '@' + s.identifier)]],
  // node_shader_emission.cc, node_shader_bsdf_*.cc, node_shader_mix_shader.cc, node_shader_add_shader.cc,
  // node_shader_holdout.cc: closures (STAND_INS bl_closure); an unlinked normal is the shaded point's.
  ShaderNodeEmission: () => [['bl_node_emission', ['Color', 'Strength'], ['@Emission']]],
  // node_shader_background.cc: a world's emission.
  ShaderNodeBackground: () => [['bl_node_emission', ['Color', 'Strength'], ['@Background']]],
  ShaderNodeBsdfPrincipled: (p, decl, { connected }) => [G_DATA, ['bl_node_bsdf_principled', ['Base Color', 'Metallic', 'Roughness', 'IOR', 'Alpha',
    normal(connected), 'Transmission Weight', 'Emission Color', 'Emission Strength', 'Specular IOR Level', 'Subsurface Weight', 'Subsurface Radius',
    'Subsurface Scale', randomWalkScale(p.subsurface_method)], ['@BSDF']]],
  ShaderNodeBsdfDiffuse: (p, decl, { connected }) => [G_DATA, ['bl_node_bsdf_diffuse', ['Color', normal(connected)], ['@BSDF']]],
  ShaderNodeBsdfSheen: (p, decl, { connected }) => [G_DATA, ['bl_node_bsdf_diffuse', ['Color', normal(connected)], ['@BSDF']]],
  ShaderNodeBsdfTranslucent: (p, decl, { connected }) => [G_DATA, ['bl_node_bsdf_translucent', ['Color', normal(connected)], ['@BSDF']]],
  ShaderNodeSubsurfaceScattering: (p, decl, { connected }) => [G_DATA, ['bl_node_subsurface_scattering', ['Color', 'Scale', 'Radius', normal(connected),
    randomWalkScale(p.falloff)], ['@BSSRDF']]],
  ShaderNodeBsdfHair: () => [G_DATA, ['bl_node_bsdf_diffuse', ['Color', WORLD_NORMAL], ['@BSDF']]],
  ShaderNodeBsdfHairPrincipled: () => [G_DATA, ['bl_node_bsdf_diffuse', ['Color', WORLD_NORMAL], ['@BSDF']]],
  ShaderNodeBsdfGlossy: (p, decl, { connected, lobe }) => [G_DATA, ['bl_node_bsdf_glossy', ['Color', 'Roughness', normal(connected), lobe()], ['@BSDF']]],
  ShaderNodeBsdfAnisotropic: (p, decl, { connected, lobe }) => [G_DATA, ['bl_node_bsdf_glossy', ['Color', 'Roughness', normal(connected), lobe()], ['@BSDF']]],
  ShaderNodeBsdfMetallic: (p, decl, { connected, lobe }) => [G_DATA, ['bl_node_bsdf_glossy', ['Base Color', 'Roughness', normal(connected), lobe()], ['@BSDF']]],
  ShaderNodeBsdfGlass: (p, decl, { connected }) => [G_DATA, ['bl_node_bsdf_glass', ['Color', 'Roughness', 'IOR', normal(connected)], ['@BSDF']]],
  ShaderNodeBsdfRefraction: (p, decl, { connected }) => [G_DATA, ['bl_node_bsdf_glass', ['Color', 'Roughness', 'IOR', normal(connected)], ['@BSDF']]],
  ShaderNodeBsdfTransparent: () => [['bl_node_bsdf_transparent', ['Color'], ['@BSDF']]],
  ShaderNodeHoldout: () => [['bl_node_holdout', [], ['@Holdout']]],
  // node_shader_volume_principled.cc, node_shader_volume_scatter.cc, node_shader_volume_absorption.cc: a mesh has no
  // grids, so a named density or color attribute is its default (1) and a named temperature none (0); the weight is
  // the mix nodes' (bl_node_mix_shader).
  ShaderNodeVolumePrincipled: (p, decl, { value }) => [['node_volume_principled', ['Color', 'Density', 'Anisotropy', 'Absorption Color', 'Emission Strength',
    'Emission Color', 'Blackbody Intensity', 'Blackbody Tint', 'Temperature', 1, [1, 1, 1, 1], [1, 1, 1, 1], value('Temperature Attribute') ? [0, 0, 0, 0] : [1, 1, 1, 1],
    { texture: shaderHost.blackbodyTable() }, 0.5], ['@Volume']]],
  ShaderNodeVolumeScatter: () => [['node_volume_scatter', ['Color', 'Density', 'Anisotropy', 'IOR', 'Backscatter', 'Alpha', 'Diameter', 1], ['@Volume']]],
  ShaderNodeVolumeAbsorption: () => [['node_volume_absorption', ['Color', 'Density', 1], ['@Volume']]],
  ShaderNodeMixShader: (p, decl) => [stack('bl_node_mix_shader', decl)],
  ShaderNodeAddShader: (p, decl) => [stack('bl_node_add_shader', decl)],
  // node_shader_curves.cc, gpu_shader_curve_rgb, gpu_shader_curve_vec, gpu_shader_curve_float: shader nodes do no
  // white balancing; when R, G and B map identity only the combined curve applies.
  ShaderNodeRGBCurve: (p, decl) => {
    const curves = shaderHost.curveMappingGPU(p.mapping), levels = [[0, 0, 0, 1], [1, 1, 1, 1], { texture: curves.table }, 0.5];
    const only = curves.identity.slice(0, 3).every(Boolean);
    return [stack(only ? 'curves_combined_only' : 'curves_combined_rgb', decl, [...levels, ...curveParameters(curves, only ? (v) => v[3] : (v) => v)])];
  },
  ShaderNodeVectorCurve: (p, decl) => {
    const curves = shaderHost.curveMappingGPU(p.mapping);
    return [stack('curves_vector_mixed', decl, [{ texture: curves.table }, 0.5, ...curveParameters(curves, (v) => v.slice(0, 3))])];
  },
  ShaderNodeFloatCurve: (p, decl) => {
    const curves = shaderHost.curveMappingGPU(p.mapping);
    return [stack('curves_float_mixed', decl, [{ texture: curves.table }, 0.5, ...curveParameters(curves, (v) => v[0])])];
  },
  // node_shader_blackbody.cc, node_shader_wavelength.cc
  ShaderNodeBlackbody: (p, decl) => [stack('node_blackbody', decl, [{ texture: shaderHost.blackbodyTable() }, 0.5])],
  ShaderNodeWavelength: (p, decl) => [stack('node_wavelength', decl, [{ texture: shaderHost.wavelengthTable() }, 0.5])],
  // node_shader_vector_math.cc, gpu_shader_vector_math
  ShaderNodeVectorMath: (p, decl) => [stack(functions.vector_math[p.operation], decl)],
  // node_shader_map_range.cc, gpu_shader_map_range
  ShaderNodeMapRange: (p, decl) => {
    const vector = p.data_type === 'FLOAT_VECTOR', name = functions.map_range[p.interpolation_type];
    return [
      stack(vector ? 'vector_' + name : name, decl, [p.clamp ? 1 : 0]),
      p.clamp && !vector && !['SMOOTHSTEP', 'SMOOTHERSTEP'].includes(p.interpolation_type) && ['clamp_range', ['@Result', 'To Min', 'To Max'], ['@Result']],
    ];
  },
  // node_shader_clamp.cc, gpu_shader_clamp
  ShaderNodeClamp: (p, decl) => [stack(p.clamp_type === 'MINMAX' ? 'clamp_minmax' : 'clamp_range', decl)],
  // node_shader_mapping.cc, gpu_shader_mapping
  ShaderNodeMapping: (p, decl) => [stack(functions.mapping[p.vector_type], decl)],
  // node_shader_mix_rgb.cc, gpu_shader_mix_rgb
  ShaderNodeMixRGB: (p, decl) => [
    ['clamp_value', ['Fac', 0, 1], ['Fac']],
    stack(functions.mix_rgb[p.blend_type], decl),
    // Blender passes its three-float limits as clamp_color's four: the color's alpha clamps to 0.
    p.use_clamp && ['clamp_color', ['@Color', [0, 0, 0, 0], [1, 1, 1, 0]], ['@Color']],
  ],
  // node_shader_hueSatVal.cc, node_shader_brightness.cc, node_shader_invert.cc, node_shader_gamma.cc
  ShaderNodeHueSaturation: (p, decl) => [stack('hue_sat', decl)],
  ShaderNodeBrightContrast: (p, decl) => [stack('brightness_contrast', decl)],
  ShaderNodeInvert: (p, decl) => [stack('invert', decl)],
  ShaderNodeGamma: (p, decl) => [stack('node_gamma', decl)],
  // node_shader_sepcomb_xyz.cc, node_shader_sepcomb_color.cc
  ShaderNodeSeparateXYZ: (p, decl) => [stack('separate_xyz', decl)],
  ShaderNodeCombineXYZ: (p, decl) => [stack('combine_xyz', decl)],
  ShaderNodeSeparateColor: (p, decl) => [stack(functions.separate_color[p.mode], decl)],
  ShaderNodeCombineColor: (p, decl) => [stack(functions.combine_color[p.mode], decl)],
  // node_shader_rgb_to_bw.cc, gpu_shader_rgbtobw: the scene linear luminance of Blender's default color management.
  ShaderNodeRGBToBW: (p, decl) => [stack('rgbtobw', decl, [LUMINANCE])],
  // node_shader_normal.cc, gpu_shader_normal: the direction is the output socket's value.
  ShaderNodeNormal: (p, decl) => [stack('normal_new_shading', decl, ['=Normal'])],
  // node_shader_vector_rotate.cc, gpu_shader_vector_rotate
  ShaderNodeVectorRotate: (p, decl) => [stack(functions.vector_rotate[p.rotation_type], decl, [p.invert ? -1 : 1])],
  // node_shader_value.cc, node_shader_rgb.cc: the output socket's value.
  ShaderNodeValue: () => [['set_value', ['=Value'], ['@Value']]],
  ShaderNodeRGB: () => [['set_rgba', ['=Color'], ['@Color']]],
  // node_shader_tex_*.cc, node_shader_gpu_tex_*: an unlinked vector is Generated (node_shader_gpu_default_tex_coord).
  ShaderNodeTexGradient: (p, decl, context) => texture(decl, context, 'node_tex_gradient', [enumValue(decl, p, 'gradient_type')]),
  ShaderNodeTexWave: (p, decl, context) => texture(decl, context, 'node_tex_wave', ['wave_type', 'bands_direction', 'rings_direction', 'wave_profile'].map((key) => enumValue(decl, p, key))),
  ShaderNodeTexVoronoi: (p, decl, context) => texture(decl, context, functions.voronoi[p.feature][DIMENSIONS.indexOf(p.voronoi_dimensions)], [enumValue(decl, p, 'distance'), p.normalize ? 1 : 0]),
  ShaderNodeTexChecker: (p, decl, context) => texture(decl, context, 'node_tex_checker'),
  ShaderNodeTexBrick: (p, decl, context) => texture(decl, context, 'node_tex_brick', [p.offset, p.offset_frequency, p.squash, p.squash_frequency]),
  ShaderNodeTexMagic: (p, decl, context) => texture(decl, context, 'node_tex_magic', [p.turbulence_depth]),
  // node_shader_tex_white_noise.cc, gpu_shader_tex_white_noise: no default coordinates.
  ShaderNodeTexWhiteNoise: (p, decl) => [stack(`node_white_noise_${p.noise_dimensions.toLowerCase()}`, decl)],
  // node_shader_tex_gabor.cc, node_shader_squeeze.cc, node_shader_radial_tiling.cc
  ShaderNodeTexGabor: (p, decl, context) => texture(decl, context, 'node_tex_gabor', [enumValue(decl, p, 'gabor_type')]),
  ShaderNodeSqueeze: (p, decl) => [stack('squeeze', decl)],
  ShaderNodeRadialTiling: (p, decl, { linked }) => [stack('node_radial_tiling', decl, [p.normalize ? 1 : 0, ...outputs(decl).map((id) => (linked(id.slice(1)) ? 1 : 0))])],
  // node_shader_light_falloff.cc: a material's surface is lit by no light of its own, so its strength passes through.
  ShaderNodeLightFalloff: (p, decl) => [stack('node_light_falloff', decl)],
  // node_shader_bevel.cc, node_shader_ambient_occlusion.cc, node_shader_displacement.cc,
  // node_shader_vector_displacement.cc: an unlinked normal is the shaded point's.
  ShaderNodeBevel: (p, decl, { connected }) => [G_DATA, ['node_bevel', ['Radius', connected('Normal') ? 'Normal' : WORLD_NORMAL], ['@Normal']]],
  // port-override: EEVEE searches its hi-Z buffer (ambient_occlusion_eval); the view's depth (render/scene-depth.js)
  // stands in for it.
  ShaderNodeAmbientOcclusion: (p, decl, { connected }) => [G_DATA,
    ['bl_ambient_occlusion', [{ depth: true }, '$viewmat', '$winmat', '$sample_offset', 'Color', 'Distance', connected('Normal') ? 'Normal' : WORLD_NORMAL, p.inside ? 1 : 0, p.samples], outputs(decl)]],
  ShaderNodeDisplacement: (p, decl, { connected }) => [...ENGINE_STEPS,
    [p.space === 'OBJECT' ? 'node_displacement_object' : 'node_displacement_world', ['Height', 'Midlevel', 'Scale', connected('Normal') ? 'Normal' : WORLD_NORMAL], ['@Displacement']]],
  ShaderNodeVectorDisplacement: (p, decl) => [...ENGINE_STEPS, p.space === 'TANGENT' ? stack('node_vector_displacement_tangent', decl, [tangent('')])
    : stack(p.space === 'OBJECT' ? 'node_vector_displacement_object' : 'node_vector_displacement_world', decl)],
  // node_shader_vector_transform.cc, gpu_shader_vect_transform: get_gpufn_name_from_to names the transform by its
  // type and spaces; camera space looks down -z where the view's looks down z.
  ShaderNodeVectorTransform: (p) => {
    const space = { OBJECT: 'object', WORLD: 'world', CAMERA: 'view' }, type = { POINT: 'point', VECTOR: 'direction', NORMAL: 'normal' }[p.vector_type];
    const same = p.convert_from === p.convert_to;
    return [...ENGINE_STEPS,
      !same && p.convert_from === 'CAMERA' && ['invert_z', ['Vector'], ['Vector']],
      [same ? 'set_rgb' : `${type}_transform_${space[p.convert_from]}_to_${space[p.convert_to]}`, ['Vector'], ['@Vector']],
      !same && p.convert_to === 'CAMERA' && ['invert_z', ['@Vector'], ['@Vector']],
      p.vector_type === 'NORMAL' && ['vector_normalize', ['@Vector'], ['@Vector']]];
  },
  // node_shader_geometry.cc, node_shader_gpu_geometry
  ShaderNodeNewGeometry: (p, decl) => [...ENGINE_STEPS, ['node_geometry', ['$orco'], outputs(decl)]],
  // node_shader_object_info.cc, node_shader_gpu_object_info: the material's pass index is not Bylonder's.
  ShaderNodeObjectInfo: (p, decl) => [...ENGINE_STEPS, ['node_object_info', [0], outputs(decl)]],
  // node_shader_camera.cc, node_shader_light_path.cc: every ray is a camera ray, as in EEVEE's main view.
  ShaderNodeCameraData: (p, decl) => [...ENGINE_STEPS, stack('camera', decl)],
  // A world's rays are the view's, or the world probe's (eevee_view.cc CaptureView: diffuse, then glossy).
  ShaderNodeLightPath: (p, decl, { world }) => [G_DATA, world() && ['bl_set_ray_type', ['$ray_type'], []], stack('node_light_path', decl)],
  // node_shader_fresnel.cc, node_shader_layer_weight.cc: an unlinked normal is the shaded point's (world_normals_get).
  ShaderNodeFresnel: (p, decl, { connected }) => [...ENGINE_STEPS, ['node_fresnel', ['IOR', connected('Normal') ? 'Normal' : WORLD_NORMAL], ['@Fac']]],
  ShaderNodeLayerWeight: (p, decl, { connected }) => [...ENGINE_STEPS, ['node_layer_weight', ['Blend', connected('Normal') ? 'Normal' : WORLD_NORMAL], ['@Fresnel', '@Facing']]],
  // node_shader_attribute.cc, node_shader_gpu_attribute: a geometry attribute by name (color and temperature as Blender
  // reads them), else the object's, its instancer's or the view layer's value of that name.
  ShaderNodeAttribute: (p, decl) => {
    const name = p.attribute_name;
    if (p.attribute_type !== 'GEOMETRY') return [['node_attribute', [`$uniform_attribute:${p.attribute_type}:${name}`], outputs(decl)]];
    const post = { color: 'node_attribute_color', temperature: 'node_attribute_temperature' }[name];
    return [post && [post, [attribute(name)], [['#attribute', 'vec4']]], ['node_attribute', [post ? '#attribute' : attribute(name)], outputs(decl)]];
  },
  // node_shader_vertex_color.cc, node_shader_uvmap.cc: an empty name is the default color attribute, the default UV map.
  ShaderNodeVertexColor: (p, decl) => [['node_vertex_color', [attribute(p.layer_name, 'color')], outputs(decl)]],
  ShaderNodeUVMap: (p, decl) => [['node_uvmap', [p.uv_map ? attribute(p.uv_map) : '$uv'], outputs(decl)]],
  // node_shader_tangent.cc, node_shader_gpu_tangent
  ShaderNodeTangent: (p, decl) => (p.direction_type === 'UV_MAP' ? [...ENGINE_STEPS, ['node_tangentmap', [tangent(p.uv_map)], ['@Tangent']]]
    : [...ENGINE_STEPS, [`tangent_orco_${p.axis.toLowerCase()}`, ['$orco'], [['#orco', 'vec3']]], ['node_tangent', ['#orco'], ['@Tangent']]]),
  // node_shader_normal_map.cc, gpu_shader_normal_map
  ShaderNodeNormalMap: (p, decl) => {
    const steps = [...ENGINE_STEPS,
      [p.space.startsWith('BLENDER_') ? 'color_to_blender_normal_new_shading' : 'color_to_normal_new_shading', ['Color'], [['#normal', 'vec3']]],
      p.convention === 'DIRECTX' && ['color_invert_green_channel', ['#normal'], [['#normal', 'vec3']]],
      [p.base === 'DISPLACED' ? 'input_normal_displaced' : 'input_normal_original', [], [['#input', 'vec3']]]];
    if (p.space === 'TANGENT') return [...steps, ['node_normal_map', [tangent(p.uv_map), 'Strength', '#normal', '#input'], ['@Normal']]];
    return [...steps, p.space.endsWith('OBJECT') && ['normal_transform_object_to_world', ['#normal'], [['#normal', 'vec3']]],
      ['node_normal_map_mix', ['Strength', '#normal'], ['@Normal']]];
  },
};

const outputs = (decl) => decl.outputs.map((s) => '@' + s.identifier);
const NISHITA = ['SINGLE_SCATTERING', 'MULTIPLE_SCATTERING'];
// A BSDF's Normal socket, the shaded point's normal when unlinked.
const normal = (connected) => (connected('Normal') ? 'Normal' : WORLD_NORMAL);
// A curve mapping's range minimums, dividers, start and end slopes, each as `pick` takes its curves' values.
const curveParameters = (curves, pick) => [curves.minimums, curves.dividers, curves.startSlopes, curves.endSlopes].map(pick);
// The curve mappings nodes start with (their init functions' BKE_curvemapping_add): curves and range.
const CURVE_MAPPINGS = { ShaderNodeRGBCurve: [4, [0, 1]], ShaderNodeVectorCurve: [3, [-1, 1]], ShaderNodeFloatCurve: [1, [0, 1]] };
// A geometry attribute's value by name ('$attribute:...'), as GPU_attribute(CD_AUTO_FROM_NAME) reads it; `fallback`
// names the default layer an empty name reads (GPU_attribute_default_color).
const attribute = (name, fallback = '') => `$attribute:${name || (fallback && ':' + fallback)}`;
// A UV map's tangent (GPU_attribute(CD_TANGENT)).
const tangent = (uvMap) => `$tangent:${uvMap}`;

// blender-port: node_shader_tex_image.cc node_shader_gpu_tex_image, its projections: Box blends three planar samples by
// the object space normal (normal_transform_world_to_object of the world normal points as the mesh's own normal does);
// Sphere and Tube map the vector first.
function imageProjection({ projection, projection_blend: blend = 0 }, vector, image, cubic) {
  const sample = cubic ? 'node_tex_image_cubic' : 'node_tex_image_linear';
  if (projection === 'BOX') {
    const samples = [['#color1', 'vec4'], ['#color2', 'vec4'], ['#color3', 'vec4']];
    return [
      [cubic ? 'tex_box_sample_cubic' : 'tex_box_sample_linear', [vector, '$object_normal', image], samples],
      ['tex_box_blend', ['$object_normal', ...samples.map(([id]) => id), blend], ['@Color', '@Alpha']],
    ];
  }
  if (projection === 'SPHERE' || projection === 'TUBE') return [
    ['point_texco_remap_square', [vector], [['#square', 'vec3']]],
    [projection === 'SPHERE' ? 'point_map_to_sphere' : 'point_map_to_tube', ['#square'], [['#mapped', 'vec3']]],
    [sample, ['#mapped', image], ['@Color', '@Alpha']],
  ];
  return [[sample, [vector, image], ['@Color', '@Alpha']]];
}

// A texture node's function linked with its vector, Generated when unlinked (node_shader_gpu_default_tex_coord).
function texture(decl, { connected }, name, extra) {
  const [, args, outs] = stack(name, decl, extra);
  return [[name, args.map((a) => (a === 'Vector' && !connected('Vector') ? '$orco' : a)), outs]];
}
// An enum property as the DNA value Blender's GPU code passes.
const enumValue = (decl, p, key) => decl.properties[key].values?.[p[key]] ?? decl.properties[key].items.findIndex(([id]) => id === p[key]);

// Bylonder's GLSL where Blender's is its render engine's (EEVEE's g_data, draw manager resources and closures,
// gpu_shader_codegen_lib.glsl). port-override: the shaded point comes from Babylon's geometry and a closure is its
// radiance, so these stand in.
export const STAND_INS = {
  // blender-port: eevee_surf_common.bsl.hh init_globals, init_globals_curves: every ray is a camera ray (EEVEE's main
  // view); a strand's normal is its cylinder's, which curves.js gives. The derivatives node_bump reads (the film's scale is 1).
  // A material drawing its back faces in a pass of their own (separateCullingPass) reverses which winding faces front
  // there; bl_reversed_faces (ShaderNodeOutputMaterial.bind) tells, so FrontFacing stays Blender's.
  bl_g_data: `#define FrontFacing (gl_FrontFacing != (bl_reversed_faces > 0.5))
#define RAY_TYPE_CAMERA 0
#define RAY_TYPE_SHADOW 1
#define RAY_TYPE_DIFFUSE 2
#define RAY_TYPE_GLOSSY 3
struct GlobalData { vec3 P; vec3 N; vec3 Ni; vec3 Ng; vec3 curve_T; vec3 curve_B; vec3 curve_N; vec2 barycentric_coords; vec3 barycentric_dists;
  float hair_diameter; int hair_strand_id; float ray_depth; float ray_length; int ray_type; bool is_strand; };
GlobalData g_data;
float derivative_scale_get() { return 1.0; }
void bl_g_data(vec3 P, vec3 N, vec3 camera, float is_strand, float hair_radius, vec3 curve_N, float hair_strand_id) {
  bool flip = !FrontFacing && is_strand < 0.5;
  g_data.P = P;
  g_data.Ni = flip ? -N : N;
  g_data.N = normalize(g_data.Ni);
  g_data.Ng = normalize(cross(dFdx(P), dFdy(P)));
  g_data.curve_T = vec3(0.0);
  g_data.curve_B = vec3(0.0);
  g_data.curve_N = curve_N;
  g_data.barycentric_coords = vec2(0.0);
  g_data.barycentric_dists = vec3(0.0);
  g_data.hair_diameter = hair_radius * 2.0;
  g_data.hair_strand_id = int(hair_strand_id);
  g_data.ray_depth = 0.0;
  g_data.ray_length = distance(P, camera);
  // A shadow map draws the surface for shadow rays (Babylon's shadow generator defines SM_FLOAT in its pass).
#ifdef SM_FLOAT
  g_data.ray_type = RAY_TYPE_SHADOW;
#else
  g_data.ray_type = RAY_TYPE_CAMERA;
#endif
  g_data.is_strand = is_strand > 0.5;
}`,
  // The draw manager's object and view resources (draw_resource.hh ObjectInfos, ObjectMatrices; ViewMatrices).
  bl_engine: `#define OBJECT_NEGATIVE_SCALE 16u
struct ObjectMatrices { mat4 model; mat4 model_inverse; };
struct ViewMatrices { mat4 viewmat; mat4 viewinv; mat4 winmat; };
struct ObjectInfos { vec4 ob_color; float index; float random; uint flag; };
ObjectMatrices bl_object_matrices;
ViewMatrices bl_view_matrices;
ObjectInfos bl_object_infos;
void bl_engine(mat4 model, mat4 model_inverse, mat4 viewmat, mat4 viewinv, mat4 winmat, vec4 color, vec3 info) {
  bl_object_matrices = ObjectMatrices(model, model_inverse);
  bl_view_matrices = ViewMatrices(viewmat, viewinv, winmat);
  bl_object_infos = ObjectInfos(color, info.x, info.y, uint(info.z));
}`,
  object_matrices_get: 'ObjectMatrices object_matrices_get() { return bl_object_matrices; }',
  view_matrices_get: 'ViewMatrices view_matrices_get() { return bl_view_matrices; }',
  object_infos_get: 'ObjectInfos object_infos_get() { return bl_object_infos; }',
  // blender-port: eevee_nodetree_lib.bsl.hh coordinate_incoming, draw_view_lib.glsl drw_world_incident_vector
  coordinate_incoming: `vec3 coordinate_incoming(vec3 P) {
  return bl_view_matrices.winmat[3][3] == 0.0 ? normalize(bl_view_matrices.viewinv[3].xyz - P) : bl_view_matrices.viewinv[2].xyz;
}`,
  // A UV map's tangent: the mesh's (Blender's MikkTSpace tangents, object space) in world space, as EEVEE's
  // attr_load_tangent gives it. port-override: where the mesh gives none (another UV map's, a mesh not Blender's), from
  // the screen derivatives of the point and its UV, its sign (w) orienting the bitangent as Blender's does.
  bl_uv_tangent: `vec4 bl_uv_tangent(vec4 extracted, mat4 model_inverse, vec3 P, vec3 N, vec2 uv) {
  if (dot(extracted.xyz, extracted.xyz) > 0.0) return vec4(normalize(extracted.xyz * mat3(model_inverse)), extracted.w);
  vec3 dp1 = dFdx(P), dp2 = dFdy(P);
  vec2 duv1 = dFdx(uv), duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x, B = dp2perp * duv1.y + dp1perp * duv2.y;
  T -= N * dot(N, T);
  return dot(T, T) > 0.0 ? vec4(normalize(T), dot(cross(N, T), B) < 0.0 ? -1.0 : 1.0) : vec4(0.0, 0.0, 0.0, 1.0);
}`,
  bl_vector_copy: 'void bl_vector_copy(vec3 v, inout vec3 result) { result = v; }',
  bl_set_ray_type: 'void bl_set_ray_type(float ray_type) { g_data.ray_type = int(ray_type); }',
  // EEVEE's texture LOD bias (the film's, 1 at full resolution).
  texture_lod_bias_get: 'float texture_lod_bias_get() { return 1.0; }',
  bl_tex_coord: `void bl_tex_coord(vec3 orco, vec3 normal_in, vec3 uv_in, vec3 object_in, vec3 camera_in, vec3 window_in, vec3 reflection_in,
  inout vec3 generated, inout vec3 normal, inout vec3 uv, inout vec3 object, inout vec3 camera, inout vec3 window, inout vec3 reflection) {
  generated = orco; normal = normal_in; uv = uv_in; object = object_in; camera = camera_in; window = window_in; reflection = reflection_in;
}`,
  // A closure as EEVEE gathers a material's closures into its bins before lighting them (eevee_nodetree_lib.bsl.hh
  // closure_eval): a base lobe, each kind of reflection's color with its weight (dielectric, metal, transmission), its
  // roughness, IOR and normal summed as they weigh, and two lobes of reflection only (BlLobe, EEVEE's reflection bins),
  // with its emission and its transparency, its subsurface scattering (EEVEE's ClosureSubsurface: its color, the weight
  // of the dielectric that scatters and its radius as they weigh) and its Translucent BSDF (its color and weight, lit from
  // behind: draw/translucency.js). Mixing and adding closures weighs and
  // sums them; the material's surface lights each lobe once (BlenderSurfaceBlock), as EEVEE merges the closures of one bin.
  bl_closure: `struct BlLobe { vec3 color; float weight; float roughness; vec3 normal; };
struct BlClosure { vec3 dielectric; float dielectric_weight; vec3 metal; float metal_weight; vec3 transmission; float transmission_weight;
  float roughness; float ior; vec3 normal; vec3 emission; float transparency; BlLobe lobe1; BlLobe lobe2;
  vec3 volume_scattering; vec3 volume_absorption; float volume_anisotropy; vec3 subsurface; float subsurface_weight; vec3 subsurface_radius;
  vec3 translucent; float translucent_weight; };
BlLobe bl_lobe_weigh(BlLobe l, float w) { return BlLobe(l.color * w, l.weight * w, l.roughness * w, l.normal * w); }
BlLobe bl_lobe_add(BlLobe a, BlLobe b) { return BlLobe(a.color + b.color, a.weight + b.weight, a.roughness + b.roughness, a.normal + b.normal); }
const BlLobe bl_lobe_empty = BlLobe(vec3(0.0), 0.0, 0.0, vec3(0.0));
BlClosure bl_closure_empty() { return BlClosure(vec3(0.0), 0.0, vec3(0.0), 0.0, vec3(0.0), 0.0, 0.0, 0.0, vec3(0.0), vec3(0.0), 0.0, bl_lobe_empty, bl_lobe_empty, vec3(0.0), vec3(0.0), 0.0, vec3(0.0), 0.0, vec3(0.0), vec3(0.0), 0.0); }
BlClosure bl_closure_weigh(BlClosure c, float w) {
  return BlClosure(c.dielectric * w, c.dielectric_weight * w, c.metal * w, c.metal_weight * w, c.transmission * w, c.transmission_weight * w,
    c.roughness * w, c.ior * w, c.normal * w, c.emission * w, c.transparency * w, bl_lobe_weigh(c.lobe1, w), bl_lobe_weigh(c.lobe2, w),
    c.volume_scattering * w, c.volume_absorption * w, c.volume_anisotropy * w, c.subsurface * w, c.subsurface_weight * w, c.subsurface_radius * w,
    c.translucent * w, c.translucent_weight * w);
}
BlClosure bl_closure_add(BlClosure a, BlClosure b) {
  return BlClosure(a.dielectric + b.dielectric, a.dielectric_weight + b.dielectric_weight, a.metal + b.metal, a.metal_weight + b.metal_weight,
    a.transmission + b.transmission, a.transmission_weight + b.transmission_weight, a.roughness + b.roughness, a.ior + b.ior, a.normal + b.normal,
    a.emission + b.emission, a.transparency + b.transparency, bl_lobe_add(a.lobe1, b.lobe1), bl_lobe_add(a.lobe2, b.lobe2),
    a.volume_scattering + b.volume_scattering, a.volume_absorption + b.volume_absorption, a.volume_anisotropy + b.volume_anisotropy,
    a.subsurface + b.subsurface, a.subsurface_weight + b.subsurface_weight, a.subsurface_radius + b.subsurface_radius,
    a.translucent + b.translucent, a.translucent_weight + b.translucent_weight);
}
// A reflection of weight 1, its color split among the kinds by their weights.
BlClosure bl_closure_bsdf(vec3 color, float dielectric, float metal, float transmission, float roughness, float ior, vec3 N) {
  color = max(color, vec3(0.0));
  return BlClosure(color * dielectric, dielectric, color * metal, metal, color * transmission, transmission, roughness, ior, normalize(N), vec3(0.0), 0.0,
    bl_lobe_empty, bl_lobe_empty, vec3(0.0), vec3(0.0), 0.0, vec3(0.0), 0.0, vec3(0.0), vec3(0.0), 0.0);
}
// A reflection of weight 1 in a lobe: the base's metal (0), or a lobe of its own (1, 2).
BlClosure bl_closure_reflection(vec3 color, float roughness, vec3 N, float lobe) {
  if (lobe < 0.5) return bl_closure_bsdf(color, 0.0, 1.0, 0.0, roughness, 1.5, N);
  BlClosure c = bl_closure_empty();
  BlLobe l = BlLobe(max(color, vec3(0.0)), 1.0, roughness, normalize(N));
  if (lobe < 1.5) c.lobe1 = l; else c.lobe2 = l;
  return c;
}
// The lobes merged into the base's metal, as one bin lights them (EEVEE Parity off: plain Babylon PBR).
BlClosure bl_closure_merge_lobes(BlClosure c) {
  BlLobe l = bl_lobe_add(c.lobe1, c.lobe2);
  c.metal += l.color; c.metal_weight += l.weight; c.roughness += l.roughness; c.ior += 1.5 * l.weight; c.normal += l.normal;
  c.lobe1 = bl_lobe_empty; c.lobe2 = bl_lobe_empty;
  return c;
}
BlLobe bl_closure_lobe(BlClosure c, int lobe) { if (lobe == 1) return c.lobe1; return c.lobe2; }
vec3 bl_lobe_color(BlLobe l) { return l.weight > 0.0 ? l.color / l.weight : vec3(0.0); }
float bl_lobe_roughness(BlLobe l) { return l.weight > 0.0 ? l.roughness / l.weight : 0.5; }
vec3 bl_lobe_normal(BlLobe l) { return dot(l.normal, l.normal) > 0.0 ? normalize(l.normal) : vec3(0.0, 0.0, 1.0); }
float bl_closure_weight(BlClosure c) { return c.dielectric_weight + c.metal_weight + c.transmission_weight + c.translucent_weight; }
// A parameter summed as the reflections weigh, as one reflection's (its fallback where none reflects).
float bl_closure_parameter(BlClosure c, float sum, float fallback) { float w = bl_closure_weight(c); return w > 0.0 ? sum / w : fallback; }
vec3 bl_closure_base_color(BlClosure c) {
  float w = c.dielectric_weight + c.metal_weight;
  return w > 0.0 ? (c.dielectric + c.metal) / (w + c.translucent_weight) : vec3(0.0);
}
float bl_closure_metallic(BlClosure c) { float w = c.dielectric_weight + c.metal_weight; return w > 0.0 ? c.metal_weight / w : 0.0; }
float bl_closure_transmission(BlClosure c) { return bl_closure_parameter(c, c.transmission_weight, 0.0); }
vec3 bl_closure_transmission_tint(BlClosure c) { return c.transmission_weight > 0.0 ? c.transmission / c.transmission_weight : vec3(1.0); }
vec3 bl_closure_normal(BlClosure c) { return dot(c.normal, c.normal) > 0.0 ? normalize(c.normal) : vec3(0.0, 0.0, 1.0); }
// The share of the dielectric's diffuse light that scatters, and the scattering's largest radius in scene units.
float bl_closure_subsurface_share(BlClosure c) { return c.dielectric_weight > 0.0 ? clamp(c.subsurface_weight / c.dielectric_weight, 0.0, 1.0) : 0.0; }
vec3 bl_closure_subsurface_radii(BlClosure c) { return c.subsurface_weight > 0.0 ? c.subsurface_radius / c.subsurface_weight : vec3(0.0); }
float bl_closure_subsurface_radius(BlClosure c) { vec3 r = bl_closure_subsurface_radii(c); return max(r.x, max(r.y, r.z)); }
// blender-port: eevee_closure_lib.bsl.hh ClosureSubsurface: a diffuse that scatters, its color and its radius.
BlClosure bl_closure_subsurface(BlClosure c, vec3 color, float weight, vec3 radius) {
  c.subsurface = clamp(color, 0.0, 1.0) * weight;
  c.subsurface_weight = weight;
  c.subsurface_radius = max(radius, vec3(0.0)) * weight;
  return c;
}
// The light the surface sends toward the view, premultiplied by its coverage, and that coverage.
vec4 bl_closure_radiance(BlClosure c, vec3 lit) {
  return vec4(lit * bl_closure_weight(c) + c.emission, 1.0 - clamp(c.transparency, 0.0, 1.0));
}`,
  // blender-port: node_shader_tree.cc ntree_shader_weight_tree_invert: the mix's factor clamped, its closures weighted.
  bl_node_mix_shader: `void bl_node_mix_shader(float fac, BlClosure shader1, BlClosure shader2, inout BlClosure shader) {
  fac = clamp(fac, 0.0, 1.0);
  shader = bl_closure_add(bl_closure_weigh(shader1, 1.0 - fac), bl_closure_weigh(shader2, fac));
}`,
  bl_node_add_shader: 'void bl_node_add_shader(BlClosure shader1, BlClosure shader2, inout BlClosure shader) { shader = bl_closure_add(shader1, shader2); }',
  // node_bsdf_diffuse and the BSDFs EEVEE shades as diffuse (Sheen, the hair
  // BSDFs: gpu_shader_material_sheen.glsl, gpu_shader_material_hair.glsl): no specular reflection (IOR 1).
  bl_node_bsdf_diffuse: 'void bl_node_bsdf_diffuse(vec4 color, vec3 N, inout BlClosure result) { result = bl_closure_bsdf(color.rgb, 1.0, 0.0, 0.0, 1.0, 1.0, N); }',
  // node_bsdf_translucent: light from behind, of the color, with no reflection (IOR 1); a diffuse of the color without
  // EEVEE Parity's Translucency.
  bl_node_bsdf_translucent: `void bl_node_bsdf_translucent(vec4 color, vec3 N, inout BlClosure result) {
#ifdef ${TRANSLUCENCY_DEFINE}
  result = bl_closure_bsdf(vec3(0.0), 0.0, 0.0, 0.0, 1.0, 1.0, N);
  result.translucent = max(color.rgb, vec3(0.0));
  result.translucent_weight = 1.0;
#else
  result = bl_closure_bsdf(color.rgb, 1.0, 0.0, 0.0, 1.0, 1.0, N);
#endif
}`,
  // blender-port: gpu_shader_material_subsurface_scattering.glsl node_subsurface_scattering: a diffuse of the color that
  // scatters over the radius times the scale.
  bl_node_subsurface_scattering: `void bl_node_subsurface_scattering(vec4 color, float scale, vec3 radius, vec3 N, float random_walk_scale, inout BlClosure result) {
  result = bl_closure_subsurface(bl_closure_bsdf(color.rgb, 1.0, 0.0, 0.0, 1.0, 1.0, N), color.rgb, 1.0, radius * scale * random_walk_scale);
}`,
  // node_bsdf_glossy, node_bsdf_metallic: a conductor of the color, in its lobe.
  bl_node_bsdf_glossy: 'void bl_node_bsdf_glossy(vec4 color, float roughness, vec3 N, float lobe, inout BlClosure result) { result = bl_closure_reflection(color.rgb, roughness, N, lobe); }',
  // node_bsdf_glass, node_bsdf_refraction: light through the surface, tinted by the color.
  bl_node_bsdf_glass: 'void bl_node_bsdf_glass(vec4 color, float roughness, float ior, vec3 N, inout BlClosure result) { result = bl_closure_bsdf(color.rgb, 0.0, 0.0, 1.0, roughness, ior, N); }',
  // node_bsdf_principled: its base color as metal, transmission and dielectric by their weights, its emission, all
  // weighed by its alpha, the rest transparent. blender-port: gpu_shader_material_principled.glsl node_bsdf_principled:
  // Specular IOR Level scales the specular F0, reflected as the IOR that has it (transmission keeps the IOR).
  bl_node_bsdf_principled: `void bl_node_bsdf_principled(vec4 base_color, float metallic, float roughness, float ior, float alpha, vec3 N, float transmission,
  vec4 emission, float emission_strength, float specular_ior_level, float subsurface_weight, vec3 subsurface_radius, float subsurface_scale,
  float random_walk_scale, inout BlClosure result) {
  metallic = clamp(metallic, 0.0, 1.0);
  transmission = clamp(transmission, 0.0, 1.0);
  alpha = clamp(alpha, 0.0, 1.0);
  specular_ior_level = max(specular_ior_level, 0.0);
  float eta = ior;
  if (specular_ior_level != 0.5) {
    float f0 = (1.0 - ior) / (1.0 + ior), f = sqrt(clamp(f0 * f0 * 2.0 * specular_ior_level, 0.0, 0.99));
    eta = (-f - 1.0) / (f - 1.0);
    if (ior < 1.0) eta = 1.0 / eta;
  }
  result = bl_closure_bsdf(base_color.rgb, (1.0 - metallic) * (1.0 - transmission), metallic, (1.0 - metallic) * transmission, roughness,
    transmission > 0.0 ? ior : eta, N);
  result.emission = max(emission.rgb, vec3(0.0)) * max(emission_strength, 0.0);
  // The Subsurface Weight of the dielectric under it scatters.
  result = bl_closure_subsurface(result, base_color.rgb, clamp(subsurface_weight, 0.0, 1.0) * (1.0 - metallic) * (1.0 - transmission),
    subsurface_radius * subsurface_scale * random_walk_scale);
  result = bl_closure_weigh(result, alpha);
  result.transparency = 1.0 - alpha;
}`,
  // blender-port: eevee_nodetree_lib.bsl.hh closure_eval of the volume closures and emission: what a volume shader of
  // Blender's (gpu_shader_material_volume_*.glsl) gathers, its parts weighted (the weight tree is the mix nodes' here).
  closure_eval: `#define Closure BlClosure
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif
struct ClosureVolumeScatter { float weight; vec3 scattering; float anisotropy; };
struct ClosureVolumeAbsorption { float weight; vec3 absorption; };
struct ClosureEmission { float weight; vec3 emission; };
BlClosure closure_eval(ClosureVolumeScatter s) {
  BlClosure c = bl_closure_empty();
  c.volume_scattering = s.scattering * s.weight;
  c.volume_anisotropy = s.anisotropy * s.weight;
  return c;
}
BlClosure closure_eval(ClosureVolumeAbsorption a) { BlClosure c = bl_closure_empty(); c.volume_absorption = a.absorption * a.weight; return c; }
BlClosure closure_eval(ClosureEmission e) { BlClosure c = bl_closure_empty(); c.emission = e.emission * e.weight; return c; }
BlClosure closure_eval(ClosureVolumeScatter s, ClosureVolumeAbsorption a, ClosureEmission e) {
  return bl_closure_add(bl_closure_add(closure_eval(s), closure_eval(a)), closure_eval(e));
}`,
  // node_emission: max(color, 0) times max(strength, 0).
  bl_node_emission: `void bl_node_emission(vec4 color, float strength, inout BlClosure result) {
  result = bl_closure_empty();
  result.emission = max(color.rgb, vec3(0.0)) * max(strength, 0.0);
}`,
  // node_bsdf_transparent: its transmittance, max(color, 0), as one transparency.
  bl_node_bsdf_transparent: `void bl_node_bsdf_transparent(vec4 color, inout BlClosure result) {
  result = bl_closure_empty();
  result.transparency = dot(max(color.rgb, vec3(0.0)), vec3(1.0 / 3.0));
}`,
  // node_holdout: nothing of the surface or what is behind it.
  bl_node_holdout: 'void bl_node_holdout(inout BlClosure result) { result = bl_closure_empty(); }',
  // blender-port: eevee_nodetree_lib.bsl.hh ambient_occlusion_eval and eevee_fast_gi.bsl.hh fast_gi::eval (AO only),
  // angles_to_bitmask and bitmask_to_occlusion_cosine: two slices around the view vector, each side's samples spread
  // quadratically over the distance, each occluding the sectors between its front and its back (its depth plus the
  // scene's Fast GI near thickness) within the sphere of the distance, the occluded sectors cosine weighted; the noise
  // shifts with the film's sample. port-override: the view's depth (render/scene-depth.js) stands in for the hi-Z buffer.
  bl_ambient_occlusion: `uint bl_angles_to_bitmask(vec2 theta) {
  vec2 ratio = clamp(theta * 0.31830989 + 0.5, 0.0, 1.0);
  uint a = uint(floor(32.0 * ratio.x)), b = uint(ceil(32.0 * (ratio.y - ratio.x)));
  return (((b < 32u) ? 1u << b : 0u) - 1u) << a;
}
// bitCount, which GLSL ES 3.0 lacks.
float bl_bit_count(uint x) {
  x = x - ((x >> 1) & 0x55555555u);
  x = (x & 0x33333333u) + ((x >> 2) & 0x33333333u);
  return float((((x + (x >> 4)) & 0x0F0F0F0Fu) * 0x01010101u) >> 24);
}
float bl_bitmask_to_occlusion_cosine(uint bitmask) {
  const vec4 weights = vec4(0.0095061, 0.0270951, 0.0405571, 0.0478421);
  vec4 counts = vec4(bl_bit_count(bitmask & 0xF000000Fu), bl_bit_count(bitmask & 0x0F0000F0u), bl_bit_count(bitmask & 0x00F00F00u),
    bl_bit_count(bitmask & 0x000FF000u));
  return clamp(1.0 - dot(counts, weights), 0.0, 1.0);
}
void bl_ambient_occlusion(sampler2D depth, mat4 viewmat, mat4 winmat, float offset, vec4 color, float dist, vec3 normal, float inverted,
    float sample_count, out vec4 result_color, out float result_ao) {
  const float PI = 3.14159265, THICKNESS = 0.1, ANGLE_BIAS = 1.0 / 0.95;
  bool reversed = inverted > 0.5, ortho = winmat[3][3] > 0.5;
  vec3 vP = (viewmat * vec4(g_data.P, 1.0)).xyz, vN = normalize(mat3(viewmat) * normal) * (reversed ? -1.0 : 1.0);
  vec3 vV = ortho ? vec3(0.0, 0.0, 1.0) : normalize(-vP);
  vec2 scale = vec2(winmat[0][0], winmat[1][1]), shift = ortho ? -winmat[3].xy : vec2(winmat[2][0], winmat[2][1]);
  vec4 clip = winmat * vec4(vP, 1.0);
  vec2 uv = clip.xy / clip.w * 0.5 + 0.5, radius = 0.5 * dist * scale / (ortho ? 1.0 : -vP.z);
  vec4 ign = vec4(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)), dot(gl_FragCoord.xy + vec2(5.588, 4.312), vec2(0.06711056, 0.00583715)),
    dot(gl_FragCoord.xy + vec2(13.21, 9.17), vec2(0.06711056, 0.00583715)), dot(gl_FragCoord.xy + vec2(21.73, 2.51), vec2(0.06711056, 0.00583715)));
  vec4 noise = fract(fract(52.9829189 * fract(ign)) + offset * vec4(1.0, 1.618034, 2.236068, 3.141593));
  vec2 size = vec2(textureSize(depth, 0));
  // ScreenThicknessParameters: the scene's near thickness and some pixels' footprint at the sample's depth.
  float pixel_thickness = 4.0 * sqrt(64.0 / 8.0) * 0.5 * (1.0 / (scale.x * size.x) + 1.0 / (scale.y * size.y));
  int samples = int(max(sample_count * 0.5, 1.0));
  float angle = 2.0 * PI * noise.x / 4.0, occlusion = 0.0, weight = 0.0;
  vec2 v_dir = vec2(cos(angle), sin(angle));
  for (int slice = 0; slice < 2; slice++) {
    vec3 vB = normalize(cross(vV, vec3(v_dir, 0.0))), vT = cross(vB, vV);
    vec3 n_proj = vN - vB * dot(vN, vB);
    float n_len = length(n_proj);
    n_proj /= max(n_len, 1e-8);
    float n_angle = sign(dot(n_proj, vT)) * acos(clamp(dot(n_proj, vV), -1.0, 1.0)) + (noise.z - 0.5) * (PI / 32.0) * ANGLE_BIAS;
    uint slice_bitmask = 0u;
    for (int side = 0; side < 2; side++) {
      vec2 direction = (side == 0 ? v_dir : -v_dir) * radius * size, step = normalize(direction) / size;
      float max_time = length(direction), prev_z = -vP.z, prev_time = 0.0;
      vec2 prev_slope = vec2(0.0);
      for (int j = 0; j < 32; j++) {
        if (j >= samples) break;
        // Always cross at least one pixel.
        float time = 1.0 + pow((float(j) + noise.y) / float(samples), 2.0) * max_time + (reversed ? 1.0 : 0.0);
        vec2 at = uv + step * time;
        if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, vec2(1.0)))) break;
        // Level 0, as EEVEE reads its depth: a sample in a loop that breaks per pixel has no derivatives (FXC, WGSL).
        float z = textureLod(depth, at, 0.0).r;
        // ScreenThicknessEstimator: a sample is a segment from the one before, unless the slope breaks.
        float slope = (z - prev_z) / (time - prev_time), thickness = abs(z - prev_z);
        if (any(greaterThan(abs(prev_slope - slope), abs(prev_slope)))) thickness = 0.0;
        thickness = max(thickness, THICKNESS + (ortho ? 1.0 : z) * pixel_thickness);
        prev_slope = vec2(slope, prev_slope.x);
        prev_z = z;
        prev_time = time;
        if (z > 1e7 && !reversed) continue;
        vec2 ndc = at * 2.0 - 1.0;
        vec3 front = vec3((ndc + shift) * (ortho ? 1.0 : z) / scale, -z) - vP;
        vec3 back = vec3((ndc + shift) * (ortho ? 1.0 : z + thickness) / scale, -z - thickness) - vP;
        vec3 ls_front = front / dist, ls_back = back / dist;
        float max_dist = sqrt(clamp(1.0 - dot(ls_front.xy, ls_front.xy), 0.0, 1.0));
        if (!reversed) {
          ls_front.z = clamp(ls_front.z, -max_dist, max_dist);
          ls_back.z = clamp(ls_back.z, -max_dist, max_dist);
          if (ls_front.z == ls_back.z) continue;
        }
        float lv_front = dot(normalize(ls_front), vV), lv_back = dot(normalize(ls_back), vV);
        if (reversed) {
          lv_front = 1.0;
          if (z > 1e7) lv_back = -1.0;
        }
        vec2 theta = acos(clamp(vec2(lv_front, lv_back), -1.0, 1.0));
        theta.y = max(theta.x, theta.y);
        if (reversed) theta -= PI;
        theta = side == 0 ? theta.xy : -theta.yx;
        slice_bitmask |= bl_angles_to_bitmask((theta - n_angle) * ANGLE_BIAS);
      }
    }
    occlusion += bl_bitmask_to_occlusion_cosine(slice_bitmask) * n_len;
    weight += n_len;
    v_dir = vec2(-v_dir.y, v_dir.x);
  }
  result_ao = clamp(occlusion / max(weight, 1e-8), 0.0, 1.0);
  result_color = result_ao * color;
}
`,
};
// What a node reads of the world's normal (world_normals_get).
const WORLD_NORMAL = { glsl: 'g_data.N' };
// A value of the shaded point ('$name') in Blender's axes, as the node library gives it (runtime/node-materials.js).
// blender-port: eevee_surf_world.bsl.hh surf_world, eevee_attributes_world_lib.glsl attr_load_orco,
// eevee_nodetree_lib.bsl.hh coordinate_camera, coordinate_reflect (MAT_GEOM_WORLD): a world's point is the direction
// it is seen in, which the world's box gives as its position from its centre, the eye; its normal faces the eye.
const WORLD_POINT = {
  $P: ({ declare, geometry }) => declare('bl_P', 'vec3', `normalize(${geometry('__position')}.xzy)`),
  $N: ({ declare, link }) => declare('bl_N', 'vec3', `-${link('$P')}`),
  $orco: ({ link }) => link('$P'), $object: ({ link }) => link('$P'), $object_normal: ({ link }) => link('$N'), $reflection: ({ link }) => link('$N'), $uv: () => 'vec3(0.0)',
  $camera: ({ declare, geometry, link }) => declare('bl_camera', 'vec3', `normalize((${geometry('__view')} * vec4(${link('$P')}.xzy, 0.0)).xyz)`),
};
function point(id, context) {
  const { world: inWorld, geometry, declare, link, emit, name: block } = context;
  if (inWorld && WORLD_POINT[id]) return WORLD_POINT[id](context);
  const position = () => geometry('__position'), world = () => geometry('__world');
  const worldPosition = () => `(${world()} * vec4(${position()}, 1.0))`;
  switch (id) {
    case '$P': return declare('bl_P', 'vec3', `${worldPosition()}.xzy`);
    case '$N': return declare('bl_N', 'vec3', `normalize((${world()} * vec4(${geometry('__normal')}, 0.0)).xyz).xzy`);
    case '$object': return declare('bl_object', 'vec3', `${position()}.xzy`);
    case '$object_normal': return declare('bl_object_normal', 'vec3', `normalize(${geometry('__normal')}).xzy`);
    case '$uv': return declare('bl_uv', 'vec3', `vec3(${geometry('__uv')}, 0.0)`);
    case '$camera_position': return `${geometry('__cameraPosition')}.xzy`;
    case '$camera': return declare('bl_camera', 'vec3', `(${geometry('__view')} * ${worldPosition()}).xyz`);
    case '$window': {
      const clip = declare('bl_clip', 'vec4', `${geometry('__viewProjection')} * ${worldPosition()}`);
      return declare('bl_window', 'vec3', `vec3(${clip}.xy / ${clip}.w * 0.5 + 0.5, 0.0)`);
    }
    case '$reflection': {
      const P = link('$P'), N = link('$N'), incident = `normalize(${geometry('__cameraPosition')}.xzy - ${P})`;
      return declare('bl_reflection', 'vec3', `-reflect(${incident}, ${N})`);
    }
    // Generated: the position in the mesh's texture space, from [-1, 1] to [0, 1] as the orco attribute is.
    case '$orco': return declare('bl_orco', 'vec3', `(${position()}.xzy - ${link('$texspace_location')}) / ${link('$texspace_size')} * 0.5 + 0.5`);
    // port-override: Blender evaluates the height again at offset positions (GPU_differentiate_float_function);
    // the height's screen derivatives stand for that, as Blender's GPU_FAST_DERIVATIVE path takes them.
    case '$height_xy': {
      const height = link('Height');
      return declare('bl_height_xy', 'vec2', `vec2(${height}) + ${link('Filter Width')} * vec2(dFdx(${height}), dFdy(${height}))`);
    }
    // A curve's values (none for a mesh), as the geometry block gives them.
    case '$is_strand': case '$hair_radius': case '$hair_curve_N': case '$hair_strand_id': case '$hair_intercept': case '$hair_length': return geometry(POINT[id][0]);
    default: {
      const [kind, name] = id.split(':');
      if (kind === '$attribute') return geometry(ATTRIBUTE + id.slice(kind.length + 1));
      if (kind === '$tangent') {
        emit('bl_uv_tangent', STAND_INS.bl_uv_tangent);
        const uv = name ? link(attribute(name)) : link('$uv'), extracted = name ? 'vec4(0.0)' : geometry('__tangent');
        return declare('bl_tangent', 'vec4', `bl_uv_tangent(${extracted}, ${link('$model_inverse')}, ${link('$P')}, ${link('$N')}, ${uv}.xy)`);
      }
      throw Error(`${block}: no ${id}`);
    }
  }
}


// Babylon's reflection block writes its code only when the scene has an environment at build time, while its defines
// follow the scene's: it keeps the environment it was built with, and the material builds again when the scene's
// changes (Material Preview), so code and defines agree. Checked as each render starts, not as the environment changes:
// a probe that is the environment clears it while it draws (overrides/babylon/environment-probe.js). Before the
// scene's animations, not its render: the views take a scene's render observers for a project's, drawing while they exist.
const ENVIRONMENT = Symbol('environment');
function environmentOf(material) {
  const scene = material.getScene();
  if (!material[ENVIRONMENT]) {
    const observer = scene.onBeforeAnimationsObservable.add(() => {
      if (scene.environmentTexture !== material[ENVIRONMENT].texture) buildMaterial(material);
    });
    material[ENVIRONMENT] = {};
    material.onDisposeObservable.addOnce(() => scene.onBeforeAnimationsObservable.remove(observer));
  }
  material[ENVIRONMENT].texture = scene.environmentTexture;
  return () => material[ENVIRONMENT].texture;
}

// Babylon's reflection block lighting diffusely with EEVEE's volume light probes where the scene has them
// (draw/light-probes.js): the irradiance at the shaded point replaces the environment's, as EEVEE's
// LightprobeRenderData::load gives every closure its volume sample. While a probe is captured (BL_PROBE_CAPTURE) it reads
// the capture's own atlas, light and visibility of the bounce before.
const PROBE_OFFSET = 'blProbeOffset', PROBE_CLAMP = 'blProbeClamp', PROBE_AMBIENT = 'blProbeAmbient', PROBE_EYE = 'blProbeEye', PROBE_SINGLE_SIDED = 'BL_PROBE_SINGLE_SIDED';
const SPHERE_PARALLAX = 'BL_SPHERE_PARALLAX', SPHERE_TO_PROBE = 'blSphereToProbe', SPHERE_LOCATION = 'blSphereLocation', SPHERE_SHAPE = 'blSphereParallax';
const CAPTURE_GLOBALS = 'float bl_probe_capture_visibility = 0.0;\nfloat bl_probe_capture_alpha = 0.0;\nbool bl_probe_capture_front = true;\n';
// blender-port: eevee_lightprobe_sphere.bsl.hh parallax_eval: a reflection ray from P turned toward where it meets the
// probe's parallax volume, seen from the probe.
const SPHERE_PARALLAX_GLSL = `vec3 bl_sphere_parallax(vec3 P, vec3 L) {
  vec3 lP = (${SPHERE_TO_PROBE} * vec4(P, 1.0)).xyz;
  vec3 lL = mat3(${SPHERE_TO_PROBE}) * L / ${SPHERE_SHAPE}.x;
  float dist = ${SPHERE_SHAPE}.y > 0.5 ? bl_line_unit_box_intersect_dist(lP, lL) : bl_line_unit_sphere_intersect_dist(lP, lL);
  return P + L * dist - ${SPHERE_LOCATION};
}
`;
export class BlenderReflectionBlock extends ReflectionBlock {
  getClassName() { return 'BlenderReflectionBlock'; }
  // The scene's environment, or the Sphere probe whose influence holds the drawn mesh (draw/light-probes.js).
  _getTexture() { return this._sphere?.texture ?? this._environment?.() ?? super._getTexture(); }
  _sphereFor(mesh) { return mesh?.getBoundingInfo ? shaderHost.sphereProbeAt(this._scene, mesh.getBoundingInfo().boundingSphere.centerWorld) : null; }
  prepareDefines(defines, nodeMaterial, mesh) {
    this._sphere = this._sphereFor(mesh);
    super.prepareDefines(defines, nodeMaterial, mesh);
    defines.setValue(SPHERE_PARALLAX, !!this._sphere, true);
    const capture = shaderHost.probeCapture(this._scene);
    defines.setValue(CAPTURE, !!capture, true);
    defines.setValue(VOLUME_PROBES, !!shaderHost.volumeProbeTextures(this._scene, capture), true);
  }
  bind(effect, nodeMaterial, mesh, subMesh) {
    const sphere = this._sphere = this._sphereFor(mesh);
    super.bind(effect, nodeMaterial, mesh, subMesh);
    if (sphere) {
      effect.setMatrix(SPHERE_TO_PROBE, sphere.toProbe);
      effect.setVector3(SPHERE_LOCATION, sphere.location);
      effect.setFloat2(SPHERE_SHAPE, sphere.parallaxDistance, sphere.parallaxBox ? 1 : 0);
    }
    const capture = shaderHost.probeCapture(this._scene), textures = shaderHost.volumeProbeTextures(this._scene, capture);
    if (!textures) return;
    effect.setTexture(ATLAS, textures.atlas);
    effect.setTexture(GRIDS, textures.grids);
    effect.setFloat(PROBE_OFFSET, ditherOffset(this._scene));
    effect.setFloat(PROBE_AMBIENT, shaderHost.probeAmbient(this._scene, this._getTexture()));
    if (capture) { effect.setFloat2(PROBE_CLAMP, capture.clampDirect, capture.clampIndirect); effect.setVector3(PROBE_EYE, capture.eye); }
  }
  handleFragmentSideCodeReflectionCoords(state, worldNormalVarName, worldPos, onlyReflectionVector, doNotEmitInvertZ) {
    const code = super.handleFragmentSideCodeReflectionCoords(state, worldNormalVarName, worldPos, onlyReflectionVector, doNotEmitInvertZ);
    if (!worldPos) return code;
    for (const [symbol, glsl] of [...glslFunction('line_unit_sphere_intersect_dist'), ...glslFunction('line_unit_box_intersect_dist')]) {
      state._emitFunction(symbol, glsl, '');
    }
    state._emitUniformFromString(SPHERE_TO_PROBE, T.Matrix);
    state._emitUniformFromString(SPHERE_LOCATION, T.Vector3);
    state._emitUniformFromString(SPHERE_SHAPE, T.Vector2);
    state._emitFunction('bl_sphere_parallax', `#ifdef ${SPHERE_PARALLAX}\n${SPHERE_PARALLAX_GLSL}#endif\n`, '');
    return `${code}#ifdef ${SPHERE_PARALLAX}\n${this._reflectionVectorName} = bl_sphere_parallax(${worldPos}.xyz, ${this._reflectionVectorName});\n#endif\n`;
  }
  getCode(state, normalVarName) {
    // Bound for every mesh drawn: each may be in another Sphere probe's influence.
    const { bindableBlocks, forcedBindableBlocks } = state.sharedData;
    if (bindableBlocks.includes(this)) bindableBlocks.splice(bindableBlocks.indexOf(this), 1);
    if (!forcedBindableBlocks.includes(this)) forcedBindableBlocks.push(this);
    let code = super.getCode(state, normalVarName);
    if (!state.samplers.includes(ATLAS)) {
      state._samplerDeclaration += `#ifdef ${VOLUME_PROBES}\n${PROBE_SAMPLERS}#endif\n`;
      state.samplers.push(ATLAS, GRIDS);
    }
    state._emitUniformFromString(PROBE_OFFSET, T.Float);
    state._emitUniformFromString(PROBE_CLAMP, T.Vector2);
    state._emitUniformFromString(PROBE_EYE, T.Vector3);
    state._emitUniformFromString(PROBE_AMBIENT, T.Float);
    for (const [key, glsl] of volumeProbeFunctions()) state._emitFunction(key, glsl, '');
    state._emitFunction('blProbeCapture', CAPTURE_GLOBALS, '');
    const position = `${this.generateOnlyFragmentCode ? this._worldPositionNameInFragmentOnlyMode : 'v_' + this.worldPosition.associatedVariableName}.xyz`;
    const sh = state._getFreeVariableName('volumeProbeSH'), probe = state._getFreeVariableName('volumeProbe');
    code += `#if defined(REFLECTION) && defined(${VOLUME_PROBES})
BlProbeSH ${sh} = ${volumeProbeSample(position, normalVarName, 'viewDirectionW', PROBE_OFFSET)};
vec4 ${probe} = ${volumeProbeLambert(sh, normalVarName)};
reflectionOut.environmentIrradiance = ${probe}.rgb * ${this.reflectionColor};
reflectionOut.environmentRadiance.rgb *= bl_probe_normalization(${sh}, ${PROBE_AMBIENT});
#ifdef ${CAPTURE}
bl_probe_capture_visibility = ${probe}.a;
#endif
#endif
`;
    return code;
  }
}
RegisterClass('BABYLON.BlenderReflectionBlock', BlenderReflectionBlock);

// Babylon's refraction block seeing what the surface's reflection sees where nothing traced lies behind it: the Sphere
// probe whose influence holds the drawn mesh, else the environment, as EEVEE's refraction falls back to its probes.
export class BlenderRefractionBlock extends RefractionBlock {
  getClassName() { return 'BlenderRefractionBlock'; }
  prepareDefines(defines, nodeMaterial, mesh) {
    this._sphere = BlenderReflectionBlock.prototype._sphereFor.call(this, mesh);
    super.prepareDefines(defines, nodeMaterial, mesh);
  }
  bind(effect, nodeMaterial, mesh, subMesh) {
    this._sphere = BlenderReflectionBlock.prototype._sphereFor.call(this, mesh);
    super.bind(effect, nodeMaterial, mesh, subMesh);
  }
}
RegisterClass('BABYLON.BlenderRefractionBlock', BlenderRefractionBlock);

// A material's surface closure lit once by Babylon's PBR block, as EEVEE lights the closures a material gathers: the
// block's inputs are the closure's colors and parameters in proportion to their weights, its reflection Babylon's
// environment, and a transmission Babylon's refraction of that environment. Its radiance is what the lit part reflects
// as it weighs, plus the emission, over the coverage the transparency leaves.
const LOBE = {
  baseColor: (c, k) => `bl_lobe_color(bl_closure_lobe(${c}, ${k}))`, metallic: () => '1.0', roughness: (c, k) => `bl_lobe_roughness(bl_closure_lobe(${c}, ${k}))`,
  indexOfRefraction: () => '1.5',
};
const SURFACE = {
  baseColor: (c) => `bl_closure_base_color(${c})`, metallic: (c) => `bl_closure_metallic(${c})`, roughness: (c) => `bl_closure_parameter(${c}, ${c}.roughness, 0.5)`,
  indexOfRefraction: (c) => `bl_closure_parameter(${c}, ${c}.ior, 1.5)`,
};
const REFRACTION = {
  'subsurface.tintColor': (c) => `bl_closure_transmission_tint(${c})`,
  'refraction.intensity': (c) => `bl_closure_transmission(${c})`, 'refraction.volumeIndexOfRefraction': (c) => `bl_closure_parameter(${c}, ${c}.ior, 1.5)`,
};
// A surface that does not refract, in a material where another does: Babylon's block refracts nothing through it.
const NO_REFRACTION = { 'subsurface.tintColor': () => 'vec3(1.0)', 'refraction.intensity': () => '0.0', 'refraction.volumeIndexOfRefraction': () => '1.0' };
// A surface whose closure transmits light; the one that refracts is the material's base surface.
const transmitting = (block) => closureHas(block.closure.connectedPoint?.ownerBlock, transmits);
const refracts = (block) => block instanceof BlenderSurfaceBlock && !block.lobe && !block.scoped && transmitting(block);
export class BlenderSurfaceBlock extends AreaLitPBRBlock {
  // lobe: 0 for the base, else the reflection lobe it lights over the radiance of the surface before it (`under`).
  constructor(name, lobe = 0) {
    super(name);
    this.lobe = lobe;
    this.registerInput('closure', T.Color4, false, Targets.Fragment);
    this.registerInput('under', T.Color4, true, Targets.Fragment);
    this.registerOutput('radiance', T.Color4, Targets.Fragment);
    this.metallic.isOptional = this.roughness.isOptional = true;
    // Blender's coverage scales the whole closure; Babylon's would keep reflections opaque.
    this.useRadianceOverAlpha = this.useSpecularOverAlpha = false;
    // EEVEE's diffuse is Lambert's, where Babylon's block defaults to Oren-Nayar.
    this.baseDiffuseModel = Constants.MATERIAL_DIFFUSE_MODEL_LAMBERT;
    this._helpers = {};
  }

  getClassName() { return 'BlenderSurfaceBlock'; }
  // A reset of the material's defines clears the area light support NodeMaterialDefines starts with, while the lights'
  // own defines come back: their code then calls area light functions its includes left out. So does a light turned into
  // an area light without AREALIGHTUSED (overrides/babylon/area-light-used.js).
  prepareDefines(defines, nodeMaterial, mesh) {
    debugTermDefines(this, defines, nodeMaterial);
    super.prepareDefines(defines, nodeMaterial, mesh);
    defines.setValue('AREALIGHTSUPPORTED', true, true);
    defines.setValue('AREALIGHTNOROUGHTNESS', true, true);
    defines.setValue('AREALIGHTUSED', usesAreaLights(mesh, nodeMaterial), true);
    defines.setValue(nodeFastGI.define, nodeFastGI.on(nodeMaterial.getScene()), true);
    defines.setValue(TRANSLUCENCY_DEFINE, eeveeParity(nodeMaterial.getScene()) && translucency(nodeMaterial.getScene()), true);
  }
  serialize() { return { ...super.serialize(), lobe: this.lobe }; }
  _deserialize(serializationObject, scene, rootUrl) { super._deserialize(serializationObject, scene, rootUrl); this.lobe = serializationObject.lobe ?? 0; }
  get closure() { return this.getInputByName('closure'); }
  get under() { return this.getInputByName('under'); }
  get radiance() { return this.getOutputByName('radiance'); }

  // A PBR input (or a helper block's, 'subsurface.tintColor') given from the closure: connected while it holds a value.
  _point(path) {
    const [owner, name] = path.includes('.') ? [this._helpers[path.split('.')[0]], path.split('.')[1]] : [this, path];
    const point = owner[name];
    if (!Object.hasOwn(point, 'isConnected')) Object.defineProperty(point, 'isConnected', { get: () => !!point._blenderValue || !!point.connectedPoint });
    return point;
  }
  get _values() {
    const refraction = this._helpers.refraction ? (refracts(this) ? REFRACTION : NO_REFRACTION) : {};
    if (this.lobe) return { ...Object.fromEntries(Object.entries(LOBE).map(([path, value]) => [path, (c) => value(c, this.lobe)])), ...refraction };
    return { ...SURFACE, ...refraction };
  }

  initialize(state) {
    super.initialize(state);
    const material = state.sharedData.nodeMaterial;
    // Babylon's defines are the material's: once one surface refracts, every surface's block passes refraction arguments.
    // A lobe shares its surface's closure; another surface is found among the material's blocks.
    if (transmitting(this) || material.attachedBlocks.some(refracts)) this._refraction(material);
    for (const path of Object.keys(this._values)) this._point(path)._blenderValue = null;
    const position = geometryBlock(material, '__position'), world = geometryBlock(material, '__world');
    wire(worldPosition(material).output, this.worldPosition);
    // In the fragment stage, where the normal is shaded (a strand's: curves.js CurvesNormalBlock).
    const normal = Object.assign(transformed(material, '__worldNormal', 0), { target: Targets.Fragment });
    wire(geometryBlock(material, '__normal').output, normal.vector);
    wire(world.output, normal.transform);
    wire(normal.output, this.worldNormal);
    wire(geometryBlock(material, '__view').output, this.view);
    // The lobes are lit on their own with EEVEE Parity (eevee-parity.js), else merged into the base, as Babylon's PBR.
    this._merged = !this.lobe && (this.scoped || !eeveeParity(material.getScene()));
    if (this._merged) wire(geometryBlock(material, '__cameraPosition').output, this.cameraPosition);
    else {
      const eye = helper(material, '__viewEye', (name) => new BlenderViewEyeBlock(name));
      wire(worldPosition(material).output, eye.position);
      wire(geometryBlock(material, '__cameraPosition').output, eye.eye);
      wire(eye.output, this.cameraPosition);
    }
    // A reflection block of its own: Babylon's names the uniforms it binds anew for each PBR block that reads it.
    const reflection = helper(material, this.lobe ? `__reflection lobe ${this.lobe}` : this.scoped ? `__reflection ${this.uniqueId}` : '__reflection', (name) => new BlenderReflectionBlock(name));
    reflection._environment = environmentOf(material);
    wire(position.output, reflection.position);
    wire(world.output, reflection.world);
    wire(reflection.reflection, this.reflection);
    const shading = Object.assign(helper(material, `__shadingNormal ${this.uniqueId}`, (name) => new BlenderClosureNormalBlock(name)), { lobe: this.lobe, merged: this._merged });
    wire(this.closure.connectedPoint, shading.closure);
    wire(shading.output, this.perturbedNormal);
  }

  // Babylon's sub-surface block refracting the environment, as the reflection reflects it: one of its own for each
  // surface, as Babylon's refraction block names its sampler and defines anew for each PBR block that reads it.
  _refraction(material) {
    const own = refracts(this) ? '' : ` ${this.uniqueId}`;
    const subsurface = this._helpers.subsurface = helper(material, `__subsurface${own}`, (name) => new SubSurfaceBlock(name));
    const refraction = this._helpers.refraction = helper(material, `__refraction${own}`, (name) => new BlenderRefractionBlock(name));
    const environment = environmentOf(material);
    refraction._getTexture = refractionTexture(material, () => refraction._sphere?.texture ?? environment());
    // Given at this block's build, after theirs.
    refraction.intensity.isOptional = true;
    // blender-port: eevee_deferred_eval.bsl.hh: light through a surface of some thickness is tinted by the color squared,
    // in and out. Babylon tints by the tint to the power of thickness over its distance (1), so a thickness of 2.
    const thickness = helper(material, '__thickness', (name) => Object.assign(new InputBlock(name, Targets.Fragment, T.Float), { value: 2, isConstant: true }));
    wire(thickness.output, subsurface.thickness);
    wire(refraction.refraction, subsurface.refraction);
    wire(subsurface.subsurface, this.subsurface);
  }

  _buildBlock(state) {
    if (state.target !== Targets.Fragment) {
      const start = state.compilationString.length;
      const built = this.lobe || this.scoped ? this._scoped(state, () => super._buildBlock(state)) : super._buildBlock(state);
      this._shadowReceiver(state, start, 'vertex', `${this.worldNormal.associatedVariableName}.xyz`);
      return built;
    }
    state._emitFunction('bl_closure', STAND_INS.bl_closure, '');
    let closure = this.closure.associatedVariableName;
    if (this._merged) {
      closure = state._getFreeVariableName('merged');
      state.compilationString += `BlClosure ${closure} = bl_closure_merge_lobes(${this.closure.associatedVariableName});\n`;
    }
    for (const [path, value] of Object.entries(this._values)) Object.assign(this._point(path), { _blenderValue: value(closure), associatedVariableName: value(closure) });
    if (!this.lobe) {
      const build = () => {
        const start = state.compilationString.length;
        super._buildBlock(state);
        this._dielectricReflectance(state, start, closure);
        this._fastGI(state, start);
        this._shadowReceiver(state, start, 'fragment');
        this._translucency(state, start, closure);
        this._lightContribution(state, start);
      };
      let lit = 'finalColor.rgb';
      if (this.scoped) {
        lit = state._getFreeVariableName('closureLit');
        state.compilationString += `vec3 ${lit};\n`;
        this._scoped(state, build, `${lit} = finalColor.rgb;\n`);
      } else {
        build();
        lit = this._probeCaptureLit(state);
        this._viewTargets(state, closure, lit);
      }
      state.compilationString += `${state._declareOutput(this.radiance)} = bl_closure_radiance(${closure}, ${lit});\n`;
      this._thicknessRefraction(state, closure);
      return this._areaSpecular(state);
    }
    const lit = state._getFreeVariableName('lobeLit');
    state.compilationString += `vec3 ${lit};\n`;
    this._scoped(state, () => {
      const start = state.compilationString.length;
      super._buildBlock(state);
      this._lightContribution(state, start);
    }, `${lit} = finalColor.rgb;\n`);
    // A probe's capture sees the diffuse light alone, not the reflections the lobes add.
    state.compilationString += `#ifdef ${CAPTURE}\n${lit} = vec3(0.0);\n#endif\n`;
    state.compilationString += `${state._declareOutput(this.radiance)} = ${this.under.associatedVariableName} + vec4(${lit} * bl_closure_lobe(${closure}, ${this.lobe}).weight, 0.0);\n`;
    return this._areaSpecular(state);
  }

  // What the view's targets take of the surface (draw/view-targets.js), in a view whose pass writes them: its scattering
  // color and radius, and the diffuse light that scatters, without the color (draw/subsurface.js), which its own color
  // then leaves out, as EEVEE's deferred lighting leaves it to the subsurface pass.
  _viewTargets(state, closure, lit) {
    state._emitFunction('blViewTargets', VIEW_TARGET_GLOBALS, '');
    state.compilationString += `#ifdef PREPASS
bl_target_albedo = bl_closure_base_color(${closure});
#ifdef PREPASS_IRRADIANCE
bl_sss_radius = bl_closure_subsurface_radius(${closure});
if (bl_sss_radius > 0.0) {
  vec3 diffuseLit = finalDiffuse;
#ifdef REFLECTION
  diffuseLit += finalIrradiance;
#endif
  vec3 scattered = diffuseLit * bl_closure_subsurface_share(${closure});
  ${lit} -= scattered;
  bl_target_albedo = ${closure}.subsurface;
  bl_sss_light = step(1e-4, bl_target_albedo) * scattered * bl_closure_weight(${closure}) / max(bl_target_albedo, vec3(1e-4));
}
#endif
#endif
`;
  }

  // blender-port: eevee_surfel_light.bsl.hh, eevee_surfel_ray.bsl.hh radiance_transfer, eevee_lightprobe_volume_bake.bsl.hh
  // irradiance_capture_surfel: what a volume probe's capture sees of the surface (draw/light-probes.js), as a surfel
  // holds it: diffuse alone, the lights' (clamped by Clamp Direct) and the bounce before's (by Clamp Indirect), and in
  // alpha the visibility of distant light the bounce carries, over the albedo.
  _probeCaptureLit(state) {
    const lit = state._getFreeVariableName('surfaceLit');
    // An input's value in the fragment stage, as Babylon's PBR block reads its world position and normal.
    const fragment = (point) => (this.generateOnlyFragmentCode ? '' : 'v_') + point.associatedVariableName;
    state._emitFunction('blProbeCapture', CAPTURE_GLOBALS, '');
    state._emitFunction('bl_probe_clamp', `vec3 bl_probe_clamp(vec3 radiance, float limit) {
  float luma = max(1e-8, max(radiance.r, max(radiance.g, radiance.b)));
  return radiance * (1.0 - max(0.0, luma - limit) / luma);
}
`, '');
    state.compilationString += `vec3 ${lit} = finalColor.rgb;
#ifdef ${CAPTURE}
${lit} = bl_probe_clamp(finalDiffuse, ${PROBE_CLAMP}.x);
#ifdef REFLECTION
${lit} += bl_probe_clamp(finalIrradiance, ${PROBE_CLAMP}.y);
#endif
bl_probe_capture_alpha = dot(surfaceAlbedo.rgb, vec3(1.0 / 3.0)) * bl_probe_capture_visibility;
bl_probe_capture_front = dot(${fragment(this.worldNormal)}.xyz, ${PROBE_EYE} - ${fragment(this.worldPosition)}.xyz) >= 0.0;
#endif
`;
    return lit;
  }

  // With EEVEE Parity, the refracted light leaves the object again through the shape its Thickness Mode models
  // (THICKNESS_REFRACTION), where Babylon's refraction bends it once.
  _thicknessRefraction(state, closure) {
    const key = 'pbrBlockSubSurface', search = 'vec3 refractionVector=refract(-viewDirectionW,normalW,ior);';
    this._thickness = !!this._helpers.refraction && eeveeParity(state.sharedData.scene) && !!state.functions[key]?.includes(search);
    if (!this._thickness) return;
    state._emitUniformFromString(THICKNESS_SLAB, T.Float);
    // A Sphere probe's lookup turned toward its parallax volume, as the reflection's (BlenderReflectionBlock).
    const parallax = `\n#ifdef ${SPHERE_PARALLAX}\nrefractionVector=bl_sphere_parallax(vPositionW,refractionVector);\n#endif\n`;
    // Declared before Babylon's code that calls it, which is emitted before this block's.
    state.functions[key] = THICKNESS_REFRACTION + state.functions[key].replace(search, `vec3 refractionVector=bl_thickness_refract(-viewDirectionW,normalW,ior);${parallax}`)
      .replace(THICKNESS_EXIT.search, THICKNESS_EXIT.replace);
    // Its reflection weighed by EEVEE's reflectance for what it transmits, mixed with Babylon's for the rest.
    const ior = `bl_closure_parameter(${closure}, ${closure}.ior, 1.5)`;
    state.compilationString = state.compilationString.replace(BSDF_REFLECTANCE, (line) => line.replace(/=(.*);$/,
      `=mix($1, vec3(bl_eevee_bsdf(NdotV, roughness, ${ior}, 1.0).x), bl_closure_transmission(${closure}));`));
    state._emit2DSampler(LIGHT_LUT);
    state._emitFunction('bl_ltc_lut', LUT_SAMPLE, '');
    state._emitFunction('bl_eevee_bsdf', BSDF_LUT_FUNCTIONS, '');
  }
  // EEVEE's tables are made before the first draw: a texture made mid-draw takes one of that draw's units.
  isReady(mesh, nodeMaterial, defines) {
    if (this._lightShapes || this._thickness) lightLut(nodeMaterial.getScene());
    return super.isReady(mesh, nodeMaterial, defines);
  }

  bind(effect, nodeMaterial, mesh, subMesh) {
    super.bind(effect, nodeMaterial, mesh, subMesh);
    if (this._thickness) effect.setFloat(THICKNESS_SLAB, setting(nodeMaterial, 'thickness_mode') === 'SLAB' ? 1 : 0);
    if (this._lightShapes || this._thickness) effect.setTexture(LIGHT_LUT, lightLut(nodeMaterial.getScene()));
    if (nodeFastGI.on(nodeMaterial.getScene())) nodeFastGI.bind(effect, nodeMaterial.getScene());
    if (this._translucent && mesh) for (const [name, value] of Object.entries(translucencyUniforms(nodeMaterial, mesh))) effect.setFloat(name, value);
    for (const [name, value] of Object.entries(lightContribution(nodeMaterial.getScene()))) effect.setFloat(name, value);
    const camera = nodeMaterial.getScene().activeCamera;
    if (camera) effect.setVector3(SHADOW_EYE, camera.globalPosition);
  }

  // The light specular of the lighting Babylon's block emitted, as EEVEE's
  // (blenkernel/light/area-specular.js): the include's text with the formula put right, in its place.
  _areaSpecular(state) {
    const key = 'pbrDirectLightingFunctions', store = ShaderStore.GetIncludesShadersStore(state.shaderLanguage);
    if (state.functions[key]?.includes(`#include<${key}>`)) state.functions[key] = store[key].replace(AREA_SPECULAR.search, AREA_SPECULAR.replace);
    // Its area light function marked for inlining on WebGPU (AREA_PRE_LIGHTING).
    const setup = 'pbrDirectLightingSetupFunctions';
    if (state.sharedData.scene.getEngine().isWebGPU && state.functions[setup]?.includes(`#include<${setup}>`)) state.functions[setup] = store[setup].replace(AREA_PRE_LIGHTING.search, AREA_PRE_LIGHTING.replace);
    // The clustered lights' specular color (CLUSTERED_SPECULAR), in the clustered lighting function the block emits.
    const clustered = 'pbrClusteredLightingFunctions';
    if (state.functions[clustered]?.includes(`#include<${clustered}>`)) state.functions[clustered] = store[clustered].replace(CLUSTERED_SPECULAR.search, CLUSTERED_SPECULAR.replace);
    // The lights' specular color (LIGHT_SPECULAR), in code emitted inline and in an include of the lights of its own name;
    // with Light Shapes, integrated over each light's shape (light-ltc.js).
    store[LIGHT_FRAGMENT] ??= store.lightFragment.replace(LIGHT_SPECULAR.search, LIGHT_SPECULAR.replace);
    store[LIGHT_FRAGMENT_LTC] ??= shapeLights(store[LIGHT_FRAGMENT]);
    this._lightShapes = eeveeLightShapes(state.sharedData.scene);
    const fragment = this._lightShapes ? LIGHT_FRAGMENT_LTC : LIGHT_FRAGMENT;
    state.compilationString = state.compilationString.replace(/#include<(?:bl)?lightFragment>/g, `#include<${fragment}>`).replace(LIGHT_SPECULAR.search, LIGHT_SPECULAR.replace);
    // The lights' shadows looked up from the offset point, in this copy of them (_shadowReceiver).
    if (shadowReceiverOffset(state.sharedData.scene)) state.compilationString = receiverOffsetIncludes(state.compilationString, 'fragment', '', SHADOW_EYE, fragment);
    if (this._lightShapes) {
      state._emit2DSampler(LIGHT_LUT);
      state._emitFunction('bl_ltc_lut', LUT_SAMPLE, '');
      state._emitFunction('bl_light_ltc_specular', LIGHT_LTC_FUNCTIONS, '');
      state.compilationString = shapeLights(state.compilationString);
    }
    state.compilationString += debugTermCode(state);
    return this;
  }

  // blender-port: eevee_nodetree_lib.bsl.hh bsdf_lut: a dielectric reflects F0 from its IOR at normal incidence and F90
  // rising with it (full from IOR 1.33). Babylon's block takes F0 from a constant IOR and F90 from a material-wide
  // factor, so the closure's IOR sets both per pixel: F0 over F90 as the reflectivity, F90 as the specular weight.
  _dielectricReflectance(state, start, closure) {
    const f = state._getFreeVariableName('bl_f'), f90 = state._getFreeVariableName('bl_f90'), factors = this._vMetallicReflectanceFactorsName;
    const code = state.compilationString.slice(start)
      .replace(/(vReflectivityColor\s*=\s*vec4\([^;]*,)\s*[-0-9.e]+\);/, `$1 ${f} * ${f} / max(${f90}, 1e-6));`)
      .replaceAll(factors, `vec4(${factors}.rgb, ${f90})`);
    const ior = `bl_closure_parameter(${closure}, ${closure}.ior, 1.5)`;
    state.compilationString = `${state.compilationString.slice(0, start)}float ${f} = (${ior} - 1.0) / (${ior} + 1.0);\n`
      + `float ${f90} = clamp(2.33 / 0.33 * ${f}, 0.0, 1.0);\n${code}`;
  }

  // EEVEE's Fast GI occludes the environment's diffuse light (draw/fast-gi.js), as on a Principled material.
  _fastGI(state, start) {
    state._emit2DSampler(nodeFastGI.sampler, nodeFastGI.define);
    state._emitUniformFromString(nodeFastGI.viewport, T.Vector4, nodeFastGI.define);
    state.compilationString = state.compilationString.slice(0, start) + occludeIrradiance(state.compilationString.slice(start));
  }

  // With EEVEE Parity's Translucency, the light through the surface from behind (draw/translucency.js): each light's
  // after Babylon's lights, its Translucent BSDF's (tinted twice through a thickness, in and out, as EEVEE's
  // deferred_combine does) and its subsurface scattering's (through its transmittance profile).
  _translucency(state, start, closure) {
    this._translucent = eeveeParity(state.sharedData.scene) && translucency(state.sharedData.scene);
    if (!this._translucent) return;
    state._emitFunction('blShadowReceiver', RECEIVER_FUNCTIONS, '');
    for (const [key, code] of translucencyFunctions()) state._emitFunction(key, code, '');
    for (const name of TRANSLUCENCY_UNIFORMS) state._emitUniformFromString(name, T.Float);
    const code = state.compilationString.slice(start).replace(LIGHTS_INCLUDE, (line, vars = '') => `${line}
vec2 blThicknessAccum = vec2(0.0);
#include<${THICKNESS_INCLUDE}>${vars}[0..maxSimultaneousLights]
Thickness blThicknessShape = Thickness_from(blThicknessFromShadow > 0.5 && blThicknessAccum.y > 0.0 ? blThicknessAccum.x / blThicknessAccum.y : blThickness,
  blThicknessSphere > 0.5);
vec3 blTranslucentLight = vec3(0.0), blSubsurfaceLight = vec3(0.0);
#include<${TRANSMIT_INCLUDE}>${vars}[0..maxSimultaneousLights]
`).replace('vec4 finalColor=vec4(', `#ifndef UNLIT
finalDiffuse += (blTranslucentLight * ${closure}.translucent * (_value(blThicknessShape) != 0.0 ? ${closure}.translucent : vec3(1.0)) + blSubsurfaceLight * ${closure}.subsurface
  * subsurface_transmission(UtilityTexture(0), bl_closure_subsurface_radii(${closure}), _value(blThicknessShape))) / max(bl_closure_weight(${closure}), 1e-6);
#endif
vec4 finalColor=vec4(`);
    state.compilationString = state.compilationString.slice(0, start) + code;
  }

  // EEVEE's direct light clamp and its direct and indirect light strengths (draw/light-contribution.js), as on a PBR material.
  _lightContribution(state, start) {
    for (const name of LIGHT_CONTRIBUTION_UNIFORMS) state._emitUniformFromString(name, T.Float);
    state.compilationString = state.compilationString.slice(0, start) + scaleLightContribution(state.compilationString.slice(start));
  }

  // Each light's shadow looked up from the point offset off the surface (overrides/babylon/shadow-receiver-offset.js), as
  // a PBR material's.
  _shadowReceiver(state, start, stage, normal = '') {
    const scene = state.sharedData.scene;
    if (!shadowReceiverOffset(scene)) return;
    state._emitFunction('blShadowReceiver', RECEIVER_FUNCTIONS + (stage === 'vertex' ? RECEIVER_NORMAL : ''), '');
    state._emitUniformFromString(SHADOW_EYE, T.Vector3);
    state.compilationString = state.compilationString.slice(0, start) + receiverOffsetIncludes(state.compilationString.slice(start), stage, normal, SHADOW_EYE);
  }

  // Babylon's PBR code declares fixed names: a second one runs in a scope of its own.
  _scoped(state, build, end = '') {
    const start = state.compilationString.length, temps = state.sharedData.temps.length;
    build();
    // What the scope declared is not declared after it.
    state.sharedData.temps.length = temps;
    state.compilationString = `${state.compilationString.slice(0, start)}{\n${state.compilationString.slice(start)}${end}}\n`;
    return this;
  }
}
RegisterClass('BABYLON.BlenderSurfaceBlock', BlenderSurfaceBlock);

// The eye Babylon's lighting reads at the shaded point (draw-view.js viewEye), global as Babylon's camera position is:
// its reflection reads it in a function of its own.
export class BlenderViewEyeBlock extends NodeMaterialBlock {
  constructor(name) {
    super(name, Targets.Fragment);
    this.registerInput('position', T.Vector4);
    this.registerInput('eye', T.Vector3);
    this.registerOutput('output', T.Vector3);
  }
  getClassName() { return 'BlenderViewEyeBlock'; }
  get position() { return this._inputs[0]; }
  get eye() { return this._inputs[1]; }
  get output() { return this._outputs[0]; }
  bind(effect, nodeMaterial) { effect.setVector4(this._forward, viewForward(nodeMaterial.getScene().activeCamera)); }
  _buildBlock(state) {
    super._buildBlock(state);
    this._forward = state._getFreeVariableName(VIEW_FORWARD);
    state._emitUniformFromString(this._forward, T.Vector4);
    state._emitFunction('blViewEye', 'vec3 blViewEye;\n', '');
    state.sharedData.bindableBlocks.push(this);
    state.compilationString += `blViewEye = ${viewEye(`${this.position.associatedVariableName}.xyz`, this.eye.associatedVariableName, this._forward)};\n`;
    this.output.associatedVariableName = 'blViewEye';
    return this;
  }
}
RegisterClass('BABYLON.BlenderViewEyeBlock', BlenderViewEyeBlock);

// A closure's normal, its base's or a lobe's reflections' as they weigh, as Babylon's shading normal (in its axes, w 0).
export class BlenderClosureNormalBlock extends NodeMaterialBlock {
  constructor(name) {
    super(name, Targets.Fragment);
    this.lobe = 0;
    this.merged = false;
    this.registerInput('closure', T.Color4);
    this.registerOutput('output', T.Vector4);
  }
  getClassName() { return 'BlenderClosureNormalBlock'; }
  get closure() { return this._inputs[0]; }
  get output() { return this._outputs[0]; }
  _buildBlock(state) {
    super._buildBlock(state);
    state._emitFunction('bl_closure', STAND_INS.bl_closure, '');
    const closure = this.merged ? `bl_closure_merge_lobes(${this.closure.associatedVariableName})` : this.closure.associatedVariableName;
    const normal = this.lobe ? `bl_lobe_normal(bl_closure_lobe(${closure}, ${this.lobe}))` : `bl_closure_normal(${closure})`;
    state.compilationString += `${state._declareOutput(this.output)} = vec4(${normal}.xzy, 0.0);\n`;
    return this;
  }
}
RegisterClass('BABYLON.BlenderClosureNormalBlock', BlenderClosureNormalBlock);
// Whether a closure's nodes are one that `is` tells: one that reflects light (a BSDF), one that transmits it (a Glass or
// Refraction BSDF, a Principled BSDF's transmission).
// Shader to RGB's closure is lit where it is: its output is a color, not the closure's.
const closureEnds = (block) => block.idname === 'ShaderNodeShaderToRGB';
function closureHas(block, is, seen = new Set()) {
  if (!block || seen.has(block) || closureEnds(block)) return false;
  seen.add(block);
  return is(block) || block.inputs.some((input) => closureHas(input.connectedPoint?.ownerBlock, is, seen));
}
const transparent = (block) => block.idname === 'ShaderNodeBsdfTransparent'
  || (block.idname === 'ShaderNodeBsdfPrincipled' && (block.getInputByName('Alpha').isConnected || block.values.Alpha < 1));
const reflects = (block) => /^ShaderNodeBsdf(?!Transparent)|^ShaderNodeSubsurfaceScattering$/.test(block.idname);
const REFLECTION_ONLY = ['ShaderNodeBsdfGlossy', 'ShaderNodeBsdfAnisotropic', 'ShaderNodeBsdfMetallic'];
// The blocks of a closure's nodes, each once, from the output up.
function closureBlocks(block, seen = new Set()) {
  if (!block || seen.has(block) || closureEnds(block)) return [];
  seen.add(block);
  return [block, ...block.inputs.flatMap((input) => closureBlocks(input.connectedPoint?.ownerBlock, seen))];
}
// blender-port: eevee_nodetree_lib.bsl.hh closure_eval, gpu_material.cc GPU_material_flag_set: EEVEE's bins, a base one
// and two of reflection; the reflection BSDFs take the reflection bins in turn, the base's when nothing else is there,
// and the last bin's beyond. Returns the lobes in use past the base.
function assignLobes(closure) {
  const blocks = closureBlocks(closure), reflections = blocks.filter((b) => REFLECTION_ONLY.includes(b.idname));
  const base = blocks.some((b) => reflects(b) && !REFLECTION_ONLY.includes(b.idname));
  reflections.forEach((block, i) => { block.lobe = Math.min(base ? i + 1 : i, 2); });
  return [...new Set(reflections.map((b) => b.lobe))].filter(Boolean);
}
// A closure node that scatters under its surface (EEVEE's ClosureSubsurface), and the Radius of its profile.
const scatters = (block) => block.idname === 'ShaderNodeSubsurfaceScattering' || (block.idname === 'ShaderNodeBsdfPrincipled'
  && (block.getInputByName('Subsurface Weight').isConnected || block.values['Subsurface Weight'] > 0));
const subsurfaceRadius = (block) => (block ? Array.from(block.values[block.idname === 'ShaderNodeSubsurfaceScattering' ? 'Radius' : 'Subsurface Radius']).slice(0, 3).map(Number) : null);
const transmits = (block) => ['ShaderNodeBsdfGlass', 'ShaderNodeBsdfRefraction'].includes(block.idname) || (block.idname === 'ShaderNodeBsdfPrincipled'
  && (block.getInputByName('Transmission Weight').isConnected || block.values['Transmission Weight'] > 0));

// Shader to RGB (node_shader_shader_to_rgb.cc, EEVEE's closure_to_rgba): the closure lit where the node is, by a
// surface block of its own (Babylon's PBR lighting, in a scope of its own), its radiance the Color and its coverage the
// Alpha.
export class ShaderNodeShaderToRGB extends blenderShader(NodeMaterialBlock) {
  constructor(name) {
    super(name || 'Shader to RGB', 'ShaderNodeShaderToRGB', Targets.Neutral);
    this.registerInput('__lit', T.Color4, true, Targets.Fragment);
  }

  initialize(state) {
    super.initialize(state);
    const closure = this.getInputByName('Shader').connectedPoint, lit = this.getInputByName('__lit');
    if (!closure) return lit.connectedPoint?.disconnectFrom(lit);
    const material = state.sharedData.nodeMaterial;
    const surface = helper(material, `__shaderToRGB ${this.uniqueId}`, (name) => Object.assign(new BlenderSurfaceBlock(name), { scoped: true }));
    wire(closure, surface.closure);
    wire(surface.radiance, lit);
  }

  _compile(state) {
    const links = this._links(state), lit = this.getInputByName('__lit');
    const radiance = lit.isConnected ? lit.associatedVariableName : 'vec4(0.0)';
    links.set('@Color', radiance);
    links.set('@Alpha', `${radiance}.a`);
    return links;
  }
}

// A closure that reflects nothing (emission, transparency) as its radiance, without lighting.
export class BlenderUnlitSurfaceBlock extends NodeMaterialBlock {
  constructor(name) {
    super(name, Targets.Fragment);
    this.registerInput('closure', T.Color4);
    this.registerOutput('radiance', T.Color4);
  }
  getClassName() { return 'BlenderUnlitSurfaceBlock'; }
  get closure() { return this._inputs[0]; }
  get radiance() { return this._outputs[0]; }
  _buildBlock(state) {
    super._buildBlock(state);
    state._emitFunction('bl_closure', STAND_INS.bl_closure, '');
    state.compilationString += `${state._declareOutput(this.radiance)} = bl_closure_radiance(${this.closure.associatedVariableName}, vec3(0.0));\n`;
    return this;
  }
}
RegisterClass('BABYLON.BlenderUnlitSurfaceBlock', BlenderUnlitSurfaceBlock);

// Babylon's image processing of a material's scene linear color, as its display shows it: every block before it (the
// surface's PBR block among them) keeps colors linear, as with image processing by post-process, and this block
// applies the scene's (its exposure and tone mapping, then the encoding to the display's sRGB), unless a post-process
// does. Babylon's own block encodes only when one of its effects is on, and its PBR block encodes within.
export class BlenderDisplayBlock extends ImageProcessingBlock {
  constructor(name) {
    super(name);
    this.convertInputToLinearSpace = false;
    this.registerOutput('displayRgba', T.Color4);
    this.registerOutput('displayRgb', T.Color3);
  }
  getClassName() { return 'BlenderDisplayBlock'; }

  bind(effect, nodeMaterial, mesh) {
    super.bind(effect, nodeMaterial, mesh);
    if (mesh) askForAttributes(nodeMaterial, mesh);
  }

  prepareDefines(defines, nodeMaterial) {
    super.prepareDefines(defines, nodeMaterial);
    const ip = nodeMaterial.imageProcessingConfiguration;
    defines.setValue(this._displayDefine, !!ip?.isEnabled && !ip.applyByPostProcess, true);
    defines.setValue('IMAGEPROCESSINGPOSTPROCESS', true, true);
    debugViewDefines(defines, nodeMaterial);
  }

  _buildBlock(state) {
    super._buildBlock(state);
    this._displayDefine = state._getFreeDefineName('BL_DISPLAY');
    const [rgba, rgb] = [this.getOutputByName('displayRgba'), this.getOutputByName('displayRgb')];
    state.compilationString += `${state._declareOutput(rgba)} = ${this.output.associatedVariableName};\n${debugViewCode(state, rgba.associatedVariableName)}#ifdef ${this._displayDefine}\n`
      + `${rgba.associatedVariableName} = applyImageProcessing(${rgba.associatedVariableName});\n#endif\n`
      + `${state._declareOutput(rgb)} = ${rgba.associatedVariableName}.rgb;\n`;
    return this;
  }
}
RegisterClass('BABYLON.BlenderDisplayBlock', BlenderDisplayBlock);

const LIGHT_FRAGMENT = 'blenderLightFragment', LIGHT_FRAGMENT_LTC = 'blenderLightFragmentLtc';
const THICKNESS_SLAB = 'blThicknessSlab';
// Babylon's lights in a node material, with what they substitute (Bylonder's copy where shadow lookups are offset).
const LIGHTS_INCLUDE = /#include<(?:bl)?lightFragment>(\([^)]*\))?\[0\.\.maxSimultaneousLights\]/;
// The light that refracts through the object passes its surface twice, as EEVEE's thickness models it: what leaves it
// is also what the dielectric's Fresnel lets out at the exit, at the entry's angle for a sphere or a slab (measured
// against EEVEE: its refraction is Babylon's times 1 - F, 4% at the center to 20% near the silhouette).
// blender-port: bsdf_common_lib F_eta (fresnel_dielectric_cos); ior here is Babylon's, 1 / IOR.
const THICKNESS_EXIT = {
  search: 'outParams.finalRefraction*=vec3(1.0)-vSpecularEnvironmentReflectance;',
  replace: `{float c=abs(dot(normalW,viewDirectionW)),eta=1.0/ior,g=eta*eta-1.0+c*c,f=1.0;
if (g>0.0) {g=sqrt(g);float A=(g-c)/(g+c),B=(c*(g+c)-1.0)/(c*(g-c)+1.0);f=0.5*A*A*(1.0+B*B);}
outParams.finalRefraction*=(vec3(1.0)-vSpecularEnvironmentReflectance)*(1.0-f);}`,
};
// blender-port: eevee_nodetree_lib.bsl.hh bsdf_lut: a refracting surface's reflectance from EEVEE's GGX tables at the
// view's angle, its roughness and IOR (light-ltc.js BSDF_LUT_FUNCTIONS), where Babylon's environment BRDF reflects more
// near the silhouette.
const BSDF_REFLECTANCE = /vec3 colorSpecularEnvironmentReflectance=getReflectanceFromBRDFLookup\([^;]*\);/;
// blender-port: eevee_thickness_lib.bsl.hh Thickness::sphere_intersect and plane_intersect, eevee_bxdf_microfacet.bsl.hh
// bxdf_ggx_context_amend_transmission and bxdf_ggx_lightprobe_transmission: the ray refracted into the object leaves it
// through a sphere tangent to the point (Thickness Mode Sphere) or a slab parallel to it (Slab), refracted again there,
// along the exit's normal where it reflects inside.
const THICKNESS_REFRACTION = `#ifdef ${SPHERE_PARALLAX}
vec3 bl_sphere_parallax(vec3 P, vec3 L);
#endif
vec2 bl_eevee_bsdf(float cos_theta, float roughness, float ior, float multiscatter);
vec3 bl_thickness_refract(vec3 I, vec3 N, float eta) {
  vec3 L = refract(I, N, eta);
  vec3 exitN = ${THICKNESS_SLAB} > 0.5 ? -N : normalize(N + L * (dot(L, -N) * 2.0));
  vec3 R = refract(L, -exitN, 1.0 / eta);
  return dot(R, R) > 0.0 ? R : exitN;
}
`;
// What a surface gives the view's targets (BlenderSurfaceBlock._viewTargets), which the material output writes.
const VIEW_TARGET_GLOBALS = 'vec3 bl_target_albedo = vec3(0.0);\nvec3 bl_sss_light = vec3(0.0);\nfloat bl_sss_radius = 0.0;\n';
const SSS_PROFILE = 'bl_sss_profile';
const SHADOW_EYE = 'blShadowEye';
const REVERSED_FACES = 'bl_reversed_faces', DITHERED = 'BL_DITHERED', DITHER_OFFSET = 'bl_dither_offset', frontPass = new WeakSet();
// blender-port: eevee_nodetree_lib.bsl.hh displacement_bump (MAT_DISPLACEMENT_BUMP): the Material Output's
// Displacement as a bump of the shading normal, the filter width fixed as the Bump node's default. In Blender's axes,
// the normal facing the eye as g_data.N; port-override: the height's screen derivatives stand for evaluating it again
// at offset points, as for the Bump node ($height_xy). Out as the object normal the material's nodes read.
const DISPLACEMENT_BUMP = `vec3 bl_displacement_bump(vec3 displacement, vec3 normal, mat4 world, vec3 position) {
  const float bump_filter_width = 0.1;
  float facing = FrontFacing ? 1.0 : -1.0;
  vec3 N = facing * normalize((world * vec4(normal, 0.0)).xyz).xzy;
  vec3 P = position.xzy;
  float height = dot(displacement, N);
  vec2 dHd = bump_filter_width * vec2(dFdx(height), dFdy(height));
  vec3 dPdx = dFdx(P), dPdy = dFdy(P);
  vec3 Rx = cross(dPdy, N), Ry = cross(N, dPdx);
  float det = dot(dPdx, Rx);
  vec3 surfgrad = dHd.x * Rx + dHd.y * Ry;
  vec3 bumped = facing * normalize(bump_filter_width * abs(det) * N - facing * sign(det) * surfgrad);
  // The world matrix's inverse times it, by its rows (cross products of its columns over its determinant): WGSL has no inverse().
  vec3 x = world[0].xyz, y = world[1].xyz, z = world[2].xyz, n = bumped.xzy;
  return normalize(vec3(dot(cross(y, z), n), dot(cross(z, x), n), dot(cross(x, y), n)) / dot(x, cross(y, z)));
}
`;
export class BlenderDisplacementBumpBlock extends NodeMaterialBlock {
  constructor(name) {
    super(name, Targets.Fragment);
    this.registerInput('displacement', T.Vector3);
    this.registerInput('normal', T.Vector3);
    this.registerInput('world', T.Matrix);
    this.registerInput('position', T.Vector4);
    this.registerOutput('output', T.Vector3);
  }
  getClassName() { return 'BlenderDisplacementBumpBlock'; }
  get output() { return this._outputs[0]; }
  _buildBlock(state) {
    super._buildBlock(state);
    state._emitUniformFromString(REVERSED_FACES, T.Float);
    state._emitFunction('bl_g_data', STAND_INS.bl_g_data, '');
    state._emitFunction('bl_displacement_bump', DISPLACEMENT_BUMP, '');
    const [displacement, normal, world, position] = this._inputs.map((input) => input.associatedVariableName);
    state.compilationString += `${state._declareOutput(this.output)} = bl_displacement_bump(${displacement}, ${normal}, ${world}, ${position}.xyz);\n`;
    return this;
  }
}
RegisterClass('BABYLON.BlenderDisplacementBumpBlock', BlenderDisplacementBumpBlock);

// The Material Output's Displacement as EEVEE's Bump method (Material > Settings > Displacement: Bump Only, or Both):
// what reads the shading normal reads the bumped one, but for the nodes that make the displacement, which read the
// mesh's as EEVEE evaluates the displacement before it bumps.
function displacementBump(material, displacement) {
  const method = setting(material, 'displacement_method') ?? 'BUMP';
  if (!displacement?.isConnected || !['BUMP', 'BOTH'].includes(method)) return setShadingNormal(material, null);
  const upstream = new Set(), visit = (block) => {
    if (!block || upstream.has(block)) return;
    upstream.add(block);
    for (const input of block.inputs) visit(input.connectedPoint?.ownerBlock);
  };
  visit(displacement.connectedPoint.ownerBlock);
  const block = helper(material, '__displacementBump', (name) => new BlenderDisplacementBumpBlock(name));
  wire(displacement.connectedPoint, block.getInputByName('displacement'));
  wire(geometryBlock(material, '__normal').output, block.getInputByName('normal'));
  wire(geometryBlock(material, '__world').output, block.getInputByName('world'));
  wire(worldPosition(material).output, block.getInputByName('position'));
  setShadingNormal(material, (reader) => (upstream.has(reader) ? null : block));
}

// blender-port: eevee_geom_mesh.bsl.hh, eevee_surf_lib.bsl.hh init_globals (vertex stage): the displacement's nodes
// evaluated per vertex see the mesh's normal as both normals, and every face as a front one.
const vertexGlobals = (code) => code.replace('#define FrontFacing (gl_FrontFacing != (bl_reversed_faces > 0.5))', '#define FrontFacing true')
  .replace('normalize(cross(dFdx(P), dFdy(P)))', 'g_data.N');

// Material Output (node_shader_output_material.cc) as Babylon's fragment output: the Surface closure's radiance through
// Babylon's image processing, as the material's color. A material it is added to gets the vertex output Babylon needs.
export class ShaderNodeOutputMaterial extends blenderShader(FragmentOutputBlock) {
  constructor(name, idname = 'ShaderNodeOutputMaterial') {
    super(name || 'Material Output', idname);
    // The surface's world position, which a Dithered surface's hash reads.
    this.registerInput('blPosition', T.Vector4, true, Targets.Fragment);
    // The world position and the view, for the view depth a view's targets take.
    this.registerInput('blTargetPosition', T.Vector4, true, Targets.Fragment);
    this.registerInput('blView', T.Matrix, true, Targets.Fragment);
  }

  // Babylon draws a separate culling pass's back faces first, their winding reversed, then its front faces; a mirrored
  // pass (a mirror, a probe's flipped faces) reverses every winding.
  bind(effect, nodeMaterial, mesh) {
    super.bind(effect, nodeMaterial, mesh);
    const separate = nodeMaterial.separateCullingPass && !nodeMaterial.backFaceCulling;
    const mirrored = !!nodeMaterial.getScene()._mirroredCameraPosition;
    effect.setFloat(REVERSED_FACES, separate !== mirrored ? 1 : 0);
    effect.setFloat(DITHER_OFFSET, ditherOffset(nodeMaterial.getScene()));
    const radius = nodeMaterial.blenderSubsurfaceRadius;
    effect.setFloat(SSS_PROFILE, radius ? subsurfaceProfile(nodeMaterial.getScene(), radius) / 255 : 1);
    if (!separate || !mesh || frontPass.has(mesh)) return;
    frontPass.add(mesh);
    mesh.onBetweenPassObservable.add((subMesh) => subMesh.effect?.setFloat(REVERSED_FACES, mesh.getScene()._mirroredCameraPosition ? 1 : 0));
  }

  attach(material) {
    material.addOutputNode(this);
    const clipPlanes = helper(material, '__clipPlanes', (name) => new ClipPlanesBlock(name));
    wire(worldPosition(material).output, clipPlanes.worldPosition);
    if (!material._vertexOutputNodes.includes(clipPlanes)) material.addOutputNode(clipPlanes);
    if (material._vertexOutputNodes.some((block) => block instanceof VertexOutputBlock)) return;
    const projection = helper(material, '__projection', (name) => new TransformBlock(name));
    wire(worldPosition(material).output, projection.vector);
    wire(geometryBlock(material, '__viewProjection').output, projection.transform);
    const output = helper(material, '__vertexOutput', (name) => new VertexOutputBlock(name));
    wire(projection.output, output.vector);
    material.addOutputNode(output);
  }

  initialize(state) {
    super.initialize(state);
    const material = state.sharedData.nodeMaterial;
    material.alphaMode = Constants.ALPHA_PREMULTIPLIED_PORTERDUFF;
    const closure = this.getInputByName('Surface').connectedPoint;
    // A blended surface's back faces drawn before its front ones, as EEVEE draws its transparency overlap.
    material.separateCullingPass = true;
    displacementBump(material, this.getInputByName('Displacement'));
    const processing = helper(material, `__display ${this.uniqueId}`, (name) => new BlenderDisplayBlock(name));
    if (closure) {
      const lit = closureHas(closure.ownerBlock, reflects), Surface = lit ? BlenderSurfaceBlock : BlenderUnlitSurfaceBlock;
      let surface = helper(material, `__${lit ? 'surface' : 'unlit'} ${this.uniqueId}`, (name) => new Surface(name));
      wire(closure, surface.closure);
      const lobes = lit ? assignLobes(closure.ownerBlock) : [];
      for (const lobe of eeveeParity(material.getScene()) ? lobes : []) {
        const under = surface;
        surface = helper(material, `__surface ${this.uniqueId} lobe ${lobe}`, (name) => new BlenderSurfaceBlock(name, lobe));
        wire(closure, surface.closure);
        wire(under.radiance, surface.under);
      }
      wire(fogged(material, surface.radiance), processing.color);
    } else wire(helper(material, '__black', (name) => Object.assign(new InputBlock(name, undefined, T.Color4), { value: new Color4(0, 0, 0, 1) })).output, processing.color);
    // Its coverage where the closure lets light through (blended), else its color alone (opaque, unless its Blend Mode
    // blends it).
    material.blenderDithered = closureHas(closure?.ownerBlock, transparent);
    // It writes what a view's targets ask (draw/view-targets.js), and its scattering's Radius is a profile of the scene's.
    material.blenderViewTargets = true;
    material.blenderSubsurfaceRadius = subsurfaceRadius(closureBlocks(closure?.ownerBlock).find(scatters));
    wire(worldPosition(material).output, this.getInputByName('blTargetPosition'));
    wire(geometryBlock(material, '__view').output, this.getInputByName('blView'));
    const position = this.getInputByName('blPosition');
    if (material.blenderDithered) wire(worldPosition(material).output, position);
    else position.connectedPoint?.disconnectFrom(position);
    // EEVEE draws no surface for a Volume without a Surface (draw/volumes.js draws its volume).
    material.blenderNoSurface = this._noSurface = !closure && !!this.blenderVolume;
    // EEVEE's transparent shadows: a Dithered surface's shadow is hashed per sample as the surface is, so its samples
    // average a shadow as dense as its coverage. Babylon's shadow maps draw it with the material's own shader.
    // Babylon's shadow includes name the world position worldPos; the material's own shader names it as its block did in
    // the last build, whose shader a depth program is made from while the next build runs.
    // A displaced surface casts from its displaced position the same way. A Blended surface, or one with Transparent
    // Shadows off, casts with Babylon's own depth program: a blended material's own shader breaks the map its
    // transparent casters draw into.
    const displaced = this.getInputByName('Displacement').isConnected && displacesMesh(material);
    const ownShadow = material.transparencyMode == null && (material.blenderDithered ? setting(material, 'use_transparent_shadow') !== false : displaced);
    if (!ownShadow) material.shadowDepthWrapper = null;
    else if (!material.shadowDepthWrapper) {
      let worldPos;
      material.onBuildObservable.add(() => { worldPos = worldPosition(material).output.associatedVariableName; });
      material.shadowDepthWrapper = new SharedShadowDepthWrapper(material, material.getScene(), { get remappedVariables() { return ['worldPos', worldPos]; } });
    }
    const [from, to, other] = material.blenderDithered ? [processing.getOutputByName('displayRgba'), this.rgba, this.rgb]
      : [processing.getOutputByName('displayRgb'), this.rgb, this.rgba];
    other.connectedPoint?.disconnectFrom(other);
    wire(from, to);
  }

  // A Dithered surface (EEVEE's default render method) keeps no depth where it is fully transparent: EEVEE's hashed
  // transparency discards it there. A Blended one writes no depth at all (its material's disableDepthWrite).
  prepareDefines(defines, nodeMaterial, ...rest) {
    super.prepareDefines(defines, nodeMaterial, ...rest);
    defines.setValue(DITHERED, nodeMaterial.transparencyMode == null, true);
    defines.setValue(CAPTURE, !!shaderHost.probeCapture(nodeMaterial.getScene()), true);
    defines.setValue(PROBE_SINGLE_SIDED, setting(nodeMaterial, 'use_backface_culling_lightprobe_volume') ?? true, true);
  }

  // A volume probe's capture (draw/light-probes.js) reads the surface's scene linear radiance and, in alpha, the
  // visibility it carries. With the Material's Light Probe Volume backface culling (eevee_surf_capture.bsl.hh
  // is_double_sided), a back face is a surfel's back side: dark, carrying nothing, and -1, which a probe sample counts
  // as invalid (eevee_lightprobe_volume_bake.bsl.hh validity_capture_surfel).
  _probeCaptureOutput(state) {
    const display = (this.rgb.connectedPoint ?? this.rgba.connectedPoint)?.ownerBlock, color = display?.getInputByName?.('color');
    if (!color?.isConnected) return;
    state._emitFunction('blProbeCapture', CAPTURE_GLOBALS, '');
    state.compilationString += `#ifdef ${CAPTURE}
gl_FragColor = vec4(${color.associatedVariableName}.rgb, bl_probe_capture_alpha);
#ifdef ${PROBE_SINGLE_SIDED}
if (!bl_probe_capture_front) gl_FragColor = vec4(0.0, 0.0, 0.0, -1.0);
#endif
#endif
`;
  }

  // The view's targets (draw/view-targets.js) in Babylon's pre-pass layout, where the view's pass writes them: the color
  // as it ends, what the surface gave them and the view depth.
  _viewTargetsOutput(state) {
    state._emitFunction('blViewTargets', VIEW_TARGET_GLOBALS, '');
    state._emitUniformFromString(SSS_PROFILE, T.Float);
    const position = this.getInputByName('blTargetPosition').associatedVariableName, view = this.getInputByName('blView').associatedVariableName;
    state.compilationString += `#ifdef PREPASS
gl_FragData[0] = gl_FragColor;
#ifdef PREPASS_IRRADIANCE
gl_FragData[PREPASS_IRRADIANCE_INDEX] = vec4(bl_sss_light, bl_sss_radius > 0.0 ? ${SSS_PROFILE} : 1.0);
#endif
#ifdef PREPASS_ALBEDO
gl_FragData[PREPASS_ALBEDO_INDEX] = vec4(bl_target_albedo, bl_sss_radius);
#endif
#ifdef PREPASS_DEPTH
gl_FragData[PREPASS_DEPTH_INDEX] = vec4((${view} * ${position}).z, 0.0, 0.0, 1.0);
#endif
#endif
`;
  }

  _buildBlock(state) {
    if (!state.sharedData.bindableBlocks.includes(this) && !state.sharedData.forcedBindableBlocks.includes(this)) state.sharedData.forcedBindableBlocks.push(this);
    FragmentOutputBlock.prototype._buildBlock.call(this, state);
    if (this.rgba.isConnected) {
      // Hashed: kept where its coverage passes the sample's noise, its color then the surface's alone.
      state._emitUniformFromString(DITHER_OFFSET, T.Float);
      for (const [name, glsl] of DITHER_FUNCTIONS) state._emitFunction(name, glsl, '');
      const rgba = this.rgba.associatedVariableName;
      state.compilationString += `#ifdef ${DITHERED}
if (${rgba}.a <= bl_dither(${this.getInputByName('blPosition').associatedVariableName}.xyz, ${DITHER_OFFSET})) discard;
gl_FragColor = vec4(gl_FragColor.rgb / ${rgba}.a, 1.0);
#endif
`;
    }
    if (this._noSurface) state.compilationString += 'discard;\n';
    this._probeCaptureOutput(state);
    this._viewTargetsOutput(state);
    return this;
  }
}

// blender-port: eevee_lightprobe_sphere_bake.bsl.hh, eevee_colorspace_lib.bsl.hh brightness_clamp_max: the world probe
// keeps the world's light up to its Sun Threshold (EEVEE lights the rest as a sun) and the scene's indirect light clamp;
// the view sees the world unclamped. The limits are the world's Sun Threshold and the scene's indirect clamp; 0 is none.
// A world's limits as its probe takes it: its Sun Threshold and the scene's Clamp Surface Indirect.
export const probeClamp = (material) => [setting(material, 'sun_threshold'), setting(material.getScene(), 'eevee.clamp_surface_indirect')];
export class BlenderWorldProbeClampBlock extends NodeMaterialBlock {
  constructor(name) {
    super(name, Targets.Fragment);
    this.registerInput('radiance', T.Color4);
    this.registerOutput('output', T.Color4);
  }
  getClassName() { return 'BlenderWorldProbeClampBlock'; }
  get radiance() { return this._inputs[0]; }
  get output() { return this._outputs[0]; }
  bind(effect, nodeMaterial, mesh) {
    const limit = (value) => (value > 0 ? value : 1e20), [sun = 0, indirect = 0] = probeClamp(nodeMaterial);
    effect.setFloat3(this._limits, mesh ? meshValue('$ray_type')[1](mesh) : RAY_TYPE.CAMERA, limit(sun), limit(indirect));
  }
  _buildBlock(state) {
    super._buildBlock(state);
    this._limits = state._getFreeVariableName('bl_probe_limits');
    state._emitUniformFromString(this._limits, T.Vector3);
    state._emitFunction('bl_brightness_clamp_max', 'vec3 bl_brightness_clamp_max(vec3 color, float limit) { return color * clamp(limit / max(1e-8, max(max(abs(color.r), abs(color.g)), abs(color.b))), 0.0, 1.0); }\n', '');
    const radiance = this.radiance.associatedVariableName, limits = this._limits;
    state.compilationString += `${state._declareOutput(this.output)} = ${limits}.x == ${RAY_TYPE.CAMERA}.0 ? ${radiance} : vec4(bl_brightness_clamp_max(bl_brightness_clamp_max(${radiance}.rgb, ${limits}.y), ${limits}.z), ${radiance}.a);\n`;
    state.sharedData.bindableBlocks.push(this);
    return this;
  }
}
RegisterClass('BABYLON.BlenderWorldProbeClampBlock', BlenderWorldProbeClampBlock);

// A world's box at the far plane: behind all the view draws, whatever its clip end.
export class BlenderFarPlaneBlock extends NodeMaterialBlock {
  constructor(name) {
    super(name, Targets.Vertex);
    this.registerInput('vector', T.Vector4);
    this.registerOutput('output', T.Vector4);
  }
  getClassName() { return 'BlenderFarPlaneBlock'; }
  get vector() { return this._inputs[0]; }
  get output() { return this._outputs[0]; }
  _buildBlock(state) {
    super._buildBlock(state);
    const v = this.vector.associatedVariableName;
    state.compilationString += `${state._declareOutput(this.output)} = vec4(${v}.xy, ${v}.w * 0.99999, ${v}.w);
`;
    return this;
  }
}
RegisterClass('BABYLON.BlenderFarPlaneBlock', BlenderFarPlaneBlock);

// World Output (node_shader_output_world.cc) as Babylon's fragment output: the Surface closure's emission, opaque, as
// EEVEE draws a world (eevee_surf_world.bsl.hh), through Babylon's image processing. Its material draws the world's box
// (world-babylon.js), behind everything.
export class ShaderNodeOutputWorld extends ShaderNodeOutputMaterial {
  constructor(name) {
    super(name || 'World Output', 'ShaderNodeOutputWorld');
  }

  attach(material) {
    material.addOutputNode(this);
    if (material._vertexOutputNodes.some((block) => block instanceof VertexOutputBlock)) return;
    const projection = helper(material, '__projection', (name) => new TransformBlock(name)), far = helper(material, '__farPlane', (name) => new BlenderFarPlaneBlock(name));
    wire(worldPosition(material).output, projection.vector);
    wire(geometryBlock(material, '__viewProjection').output, projection.transform);
    wire(projection.output, far.vector);
    const output = helper(material, '__vertexOutput', (name) => new VertexOutputBlock(name));
    wire(far.output, output.vector);
    material.addOutputNode(output);
  }

  initialize(state) {
    FragmentOutputBlock.prototype.initialize.call(this, state);
    const material = state.sharedData.nodeMaterial, closure = this.getInputByName('Surface').connectedPoint;
    Object.assign(material, { alphaMode: Constants.ALPHA_DISABLE, backFaceCulling: false, disableDepthWrite: true });
    const processing = helper(material, `__display ${this.uniqueId}`, (name) => new BlenderDisplayBlock(name));
    const radiance = closure ? helper(material, `__unlit ${this.uniqueId}`, (name) => new BlenderUnlitSurfaceBlock(name)) : null;
    if (radiance) wire(closure, radiance.closure);
    const probe = helper(material, `__probeClamp ${this.uniqueId}`, (name) => new BlenderWorldProbeClampBlock(name));
    wire(radiance?.radiance ?? helper(material, '__black', (name) => Object.assign(new InputBlock(name, undefined, T.Color4), { value: new Color4(0, 0, 0, 1) })).output, probe.radiance);
    wire(probe.output, processing.color);
    this.rgba.connectedPoint?.disconnectFrom(this.rgba);
    wire(processing.getOutputByName('displayRgb'), this.rgb);
  }
}

// A material's Volume as EEVEE stores it in its froxels, drawn by draw/volumes.js (draw/volume-blocks.js).
export class ShaderNodeOutputVolume extends ShaderNodeOutputMaterial {
  constructor(name) {
    super(name);
    this.registerInput('blLocal', T.Vector3, true, Targets.Fragment);
  }

  attach(material) {
    material.addOutputNode(this);
    // The nodes read each froxel's jittered point where they read a mesh's position.
    material.blenderGeometry = (value) => {
      if (value !== 'position') return null;
      const froxel = helper(material, '__froxelPosition', (name) => new BlenderFroxelPositionBlock(name));
      wire(attributeBlock(material, FROXEL_CORNER, T.Vector2).output, froxel.getInputByName('corner'));
      wire(attributeBlock(material, FROXEL_SLICE, T.Float).output, froxel.getInputByName('slice'));
      return froxel.getOutputByName('output');
    };
    const output = helper(material, '__vertexOutput', (name) => new VertexOutputBlock(name));
    wire(attributeBlock(material, FROXEL_CLIP, T.Vector4).output, output.vector);
    material.addOutputNode(output);
  }

  initialize(state) {
    FragmentOutputBlock.prototype.initialize.call(this, state);
    Object.assign(state.sharedData.nodeMaterial, VOLUME_MATERIAL);
    wire(geometryBlock(state.sharedData.nodeMaterial, '__position').output, this.getInputByName('blLocal'));
  }

  prepareDefines() {}

  bind(effect, nodeMaterial, mesh) {
    super.bind(effect, nodeMaterial, mesh);
    bindVolumeBounds(effect, mesh);
  }

  _buildBlock(state) {
    NodeMaterialBlock.prototype._buildBlock.call(this, state);
    if (!state.sharedData.bindableBlocks.includes(this) && !state.sharedData.forcedBindableBlocks.includes(this)) state.sharedData.forcedBindableBlocks.push(this);
    if (state.target !== Targets.Fragment) return this;
    state._emitExtension('bl_volume_targets', VOLUME_TARGETS);
    state._emitFunction('bl_closure', STAND_INS.bl_closure, '');
    for (const name of VOLUME_BOUNDS) state._emitUniformFromString(name, T.Vector3);
    const volume = this.getInputByName('Volume'), local = this.getInputByName('blLocal').associatedVariableName;
    state.compilationString += `BlClosure bl_volume = ${volume.isConnected ? volume.associatedVariableName : 'bl_closure_empty()'};
${volumeWrite(local, 'bl_volume.volume_scattering', 'bl_volume.volume_absorption', 'bl_volume.emission', 'bl_volume.volume_anisotropy')}`;
    return this;
  }
}

// A scene's node materials build again when its EEVEE Parity changes.
eeveeParityChanged.add((scene) => {
  for (const material of scene.materials) if (material.attachedBlocks?.some((block) => block instanceof ShaderNodeOutputMaterial)) buildMaterial(material);
});

// A radiance through the scene's fog, its coverage kept, as Babylon's PBR material fogs its color.
function fogged(material, radiance) {
  const fog = helper(material, '__fog', (name) => new FogBlock(name)), split = helper(material, '__coverage', (name) => new ColorSplitterBlock(name));
  const merge = helper(material, '__fogged', (name) => new ColorMergerBlock(name));
  wire(worldPosition(material).output, fog.worldPosition);
  wire(radiance, fog.input);
  fog.autoConfigure(material);
  wire(radiance, split.rgba);
  wire(fog.output, merge.getInputByName('rgb '));
  wire(split.a, merge.a);
  return merge.rgba;
}


// The block classes, one per Blender node Bylonder links, registered for Babylon's serialization.
const OWN_CLASSES = { ShaderNodeOutputMaterial, ShaderNodeOutputWorld, ShaderNodeShaderToRGB };
export const shaderNodeClasses = Object.fromEntries([...Object.keys(SHADER_NODES), ...Object.keys(OWN_CLASSES)].map((idname) => {
  // A package's page declares only the nodes its materials use (io_scene_babylon/node-material-export.js materialLibrary).
  const label = declaration('shader', idname)?.name;
  const Block = OWN_CLASSES[idname] ?? { [idname]: class extends BlenderShaderBlock {
    constructor(name) {
      super(name || label, idname);
      if (idname === 'ShaderNodeValToRGB') this.properties.color_ramp ??= defaultColorRamp();
      if (CURVE_MAPPINGS[idname]) this.properties.mapping ??= defaultCurveMapping(...CURVE_MAPPINGS[idname]);
    }
  } }[idname];
  RegisterClass('BABYLON.' + idname, Block);
  return [idname, Block];
}));
export const { ShaderNodeBsdfPrincipled } = shaderNodeClasses;

// Blender's new material (material.new): a Principled BSDF into a Material Output, where Blender places them.
export function blenderDefaultTree(material) {
  material.clear();
  const principled = new ShaderNodeBsdfPrincipled(), output = new ShaderNodeOutputMaterial();
  principled.getOutputByName('BSDF').connectTo(output.getInputByName('Surface'));
  material.attachedBlocks.push(principled);
  output.attach(material);
  material.editorData = { locations: [{ blockId: principled.uniqueId, x: 10, y: -300 }, { blockId: output.uniqueId, x: 300, y: -300 }], frames: [] };
}

// An RNA value as plain data: an array property (a Sky Texture's sun direction) as an array.
const plainValue = (value) => (value && typeof value === 'object' && Symbol.iterator in value ? [...value] : value);
// A node's properties as its block keeps them, from Blender's node (RNA): those its declaration has, its color ramp and its
// curve mapping.
export function nodeProperties(node, tree = 'shader') {
  const decl = declaration(tree, node.bl_idname), ramp = node.color_ramp, mapping = (CURVE_MAPPINGS[node.bl_idname] || tree === 'compositor') && node.mapping?.curves && node.mapping;
  return {
    // An ID pointer (an Image Texture's image) by its name.
    ...Object.fromEntries(Object.entries(decl?.properties ?? {}).map(([key, { type }]) => [key, type === 'POINTER' ? node[key]?.name ?? null : plainValue(node[key])])),
    ...(ramp && { color_ramp: { color_mode: ramp.color_mode, interpolation: ramp.interpolation, hue_interpolation: ramp.hue_interpolation,
      elements: [...ramp.elements].map((e) => ({ position: e.position, color: [...e.color] })) } }),
    ...(mapping && { mapping: plainCurveMapping(mapping) }),
    // A repeat zone's pairing and items.
    ...(node.bl_idname === 'GeometryNodeRepeatInput' && { paired_output: node.paired_output?.name ?? null }),
    ...(node.bl_idname === 'GeometryNodeRepeatOutput' && { repeat_items: [...node.repeat_items].map((item) => ({ name: item.name, socket_type: item.socket_type })) }),
  };
}

// A node's output socket values (a Value node's), as its block keeps them ('=identifier').
export const outputValues = (node) => Object.fromEntries((OUTPUT_VALUES[node.bl_idname] ?? []).map((id) => {
  const value = [...node.outputs].find((s) => s.identifier === id).default_value;
  return ['=' + id, typeof value === 'number' ? value : [...value]];
}));

// Blender's nodes as the node material builder's library (runtime/node-materials.js).
setNodeLibrary({
  declaration: (idname) => declaration('shader', idname),
  defaults,
  availability,
  steps: (idname, properties, decl, context) => SHADER_NODES[idname]?.(properties, decl, context),
  functions: STAND_INS,
  glsl: BLENDER_GLSL,
  engineGLSL,
  emitted: (state, key) => { if (key === 'bl_g_data') state._emitUniformFromString(REVERSED_FACES, T.Float); },
  vertexCode: vertexGlobals,
  point,
  // The film's sample: its noise offset (render/dither.js), as EEVEE's sampling shifts its noise per sample.
  meshValues: { $sample_offset: [T.Float, (mesh) => ditherOffset(mesh.getScene())] },
  readsSceneDepth,
  sceneDepth,
  classes: shaderNodeClasses,
  zone: repeatZoneBlocks,
  curves: { Geometry: CurvesGeometryBlock, Normal: CurvesNormalBlock },
  volumeOutput: ShaderNodeOutputVolume,
});
