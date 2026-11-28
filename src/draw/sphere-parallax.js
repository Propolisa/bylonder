// A Sphere probe's parallax for the surfaces that reflect it (draw/light-probes.js sphereProbeAt), shared by node
// materials (nodes/blender/shader-blocks.js BlenderReflectionBlock) and Principled PBR materials (light-probe-pbr.js).
import { glslFunction } from '../nodes/blender/glsl.js';

export const SPHERE_PARALLAX = 'BL_SPHERE_PARALLAX';
const TO_PROBE = 'blSphereToProbe', LOCATION = 'blSphereLocation', SHAPE = 'blSphereParallax';
export const SPHERE_PARALLAX_UNIFORMS = [[TO_PROBE, 'mat4', 16], [LOCATION, 'vec3', 3], [SHAPE, 'vec2', 2]];

// blender-port: eevee_lightprobe_sphere.bsl.hh parallax_eval: a reflection ray from P turned toward where it meets the
// probe's parallax volume, seen from the probe.
const PARALLAX_GLSL = `vec3 bl_sphere_parallax(vec3 P, vec3 L) {
  vec3 lP = (${TO_PROBE} * vec4(P, 1.0)).xyz;
  vec3 lL = mat3(${TO_PROBE}) * L / ${SHAPE}.x;
  float dist = ${SHAPE}.y > 0.5 ? bl_line_unit_box_intersect_dist(lP, lL) : bl_line_unit_sphere_intersect_dist(lP, lL);
  return P + L * dist - ${LOCATION};
}
`;

// The GLSL definitions, as [symbol, code], bl_sphere_parallax's only where SPHERE_PARALLAX is defined.
export const sphereParallaxDefinitions = () => [...glslFunction('line_unit_sphere_intersect_dist'), ...glslFunction('line_unit_box_intersect_dist'),
  ['bl_sphere_parallax', `#ifdef ${SPHERE_PARALLAX}\n${PARALLAX_GLSL}#endif\n`]];

// The line turning the reflection vector `L` at `P` toward the probe's parallax volume.
export const sphereParallaxCode = (P, L) => `#ifdef ${SPHERE_PARALLAX}\n${L} = bl_sphere_parallax(${P}, ${L});\n#endif\n`;

// Binds `sphere`'s parallax to an effect.
export function bindSphereParallax(effect, sphere) {
  effect.setMatrix(TO_PROBE, sphere.toProbe);
  effect.setVector3(LOCATION, sphere.location);
  effect.setFloat2(SHAPE, sphere.parallaxDistance, sphere.parallaxBox ? 1 : 0);
}
// Binds `sphere`'s parallax to a material's uniform buffer.
export function updateSphereParallax(uniformBuffer, sphere) {
  uniformBuffer.updateMatrix(TO_PROBE, sphere.toProbe);
  uniformBuffer.updateVector3(LOCATION, sphere.location);
  uniformBuffer.updateFloat2(SHAPE, sphere.parallaxDistance, sphere.parallaxBox ? 1 : 0);
}
