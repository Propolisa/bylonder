# EEVEE Parity

EEVEE Parity (Properties > Render, a Bylonder setting saved as `scene.bylonder_render.use_eevee_parity`, on by default)
draws Blender's materials and effects as EEVEE does, through extensions of Babylon (`src/draw/eevee-parity.js`). Off,
a view gets only what Babylon does out of the box: the look and cost of an exported page loaded without Bylonder's
extensions.

## How parity works

Materials shade forward, as Babylon's do: lights and shadows stay in the materials. With parity on they also write
EEVEE's surface data (view depth, normal, albedo, subsurface light and profile, later closure data) to targets of each
view, in Babylon's pre-pass layout, during the view's own pass. Screen passes read those targets, as EEVEE's passes read
its G-buffer. Babylon's scene-wide pre-pass renderer is not used, since views of different shading share one scene.

Where EEVEE falls short of what a setting means in physically based terms, because of a limit of its own engine, parity
may do better, toward what Cycles shows; each such row of the table says so.

Objects that project code makes take part only as far as their material can:

- Babylon's StandardMaterial and PBRMaterial write the targets themselves, through their own pre-pass support.
- Other materials (ShaderMaterial, other node materials, plugins) draw their color only. Each screen pass compares a
  pixel's target depth with the view's depth buffer and leaves a pixel it does not match untouched, so an object in
  front of a scattering surface is never scattered over.

Parity needs WebGL 2 only. A step that needs WebGPU (compute shaders, storage buffers, atomics) has a fragment version
on WebGL 2, or is left out of that view with its off behaviour, and the Info editor says so once.

## Features

Every EEVEE setting and shader node the code does not read (`eevee-coverage.md`, generated) needs a row here: how it is
handled, or that it is planned. On WebGPU every feature runs its WebGL 2 version today; compute versions come where Blender computes
(`docs/webgpu.md`, Compute shaders). Planned rows say so.

| Feature | Parity on | Parity off | WebGL 2 | WebGPU |
|---|---|---|---|---|
| Reflection lobes (Glossy, Metallic, Anisotropic over the base) | Each lit on its own, as EEVEE's closure bins | Merged into the base, as Babylon's PBR | Same | Same |
| View direction | EEVEE's (an orthographic view's direction) | Babylon's eye position | Same | Same |
| Light Shapes (Render > EEVEE Parity > Light Shapes; sun Angle, point and spot Radius, area Shape and Size) | Each light's specular integrated over its disk, sphere, rectangle or ellipse with EEVEE's LTC tables and GGX split sum (`src/blenkernel/light/light-ltc.js`), so a rough surface at a grazing view darkens as EEVEE's; Shader Gallery Two Lobes from dE 3.4/13.9 to 1.0/1.9, Glossy from 1.7/2.8 to 0.4/1.0, at the same GPU time | Babylon's GGX toward the light's center; a Disk or Ellipse area light drawn as a rectangle | Same | Same |
| Light Temperature (Light > Temperature) | A light's color times its temperature's, from Blender's own blackbody table as its Light's temperature_color (three lights at 2000, 6500 and 12000 K: dE 0.3/1.0) | Same | Same | Same |
| Light strength and clamp (Render > Clamping: Surface Direct Light, Direct and Indirect Light Strength) | A surface's light from lights is clamped by its brightest component and scaled, its light from the world, probes and traces scaled, Fast GI's and screen-traced reflections included, as EEVEE's deferred combine does, by uniforms that follow an edit at once (`src/draw/light-contribution.js`); corner scene: direct 0.5 and indirect 2 dE 11.8/17.3 to 2.2/8.7, direct 2 and indirect 0.5 13.8/22.3 to 0.8/6.4, a clamp of 0.3 6.5/23.0 to 1.6/8.1 | Same | Same | Same |
| Per-view surface targets (`src/draw/view-targets.js`: color, view depth, subsurface light and profile, albedo and radius) | Written in each view's pass where a screen pass reads them (a scene with a scattering material) | None, no extra shader outputs | Up to the device's draw buffers (at least 4); fewer drop the least needed targets first | Same as WebGL 2 |
| Subsurface Scattering (Principled Subsurface Weight, Radius, Scale and method; Subsurface Scattering node) | Babylon's SSS pass over the targets, EEVEE's Burley profile per pixel from the radius and the color (`src/draw/subsurface.js`); up to five Radius shapes a scene | Diffuse of its color | Fragment pass | Same as WebGL 2 |
| Principled Subsurface IOR and Anisotropy, the Subsurface Scattering node's IOR, Roughness and Anisotropy | Not read: EEVEE reads only a thin-walled Principled's Anisotropy | Not read | Same | Same |
| Subsurface translucency (light through thin parts: the Material's `use_thickness_from_shadow`; `use_sss_translucency` is legacy, EEVEE ignores it) | In progress, under EEVEE Parity > Translucency (off by default, `src/draw/translucency.js`): the sun's light through the object, scaled by EEVEE's transmittance profile (`eevee_subsurface_lib`) at the thickness; its shadow at the far side still self-shadows in Babylon's map, whose caster bias (0.002 of the cascade's depth range, about 0.1 m here) decides lit or shadowed there, so most of it is lost (back-lit scene: EEVEE sphere center R 0.22, app 0.05); offsetting that lookup by EEVEE's normal offset and the receiver's slope with the bias taken off still leaves it at 0.08, mottled, so a one-tap compare is not enough there | Not drawn | Same | Same |
| Refraction through thickness (Material Thickness Mode: Sphere, Slab) | Light refracted into the object leaves it again through EEVEE's sphere or slab (`eevee_thickness_lib`), so a glass ball shows what lies below it, with the Sphere probe's parallax as reflections take it, what leaves it weighed by the Fresnel of both its surfaces, so its rim darkens as EEVEE's, and what it reflects weighed by EEVEE's GGX tables at its roughness and IOR; inside a probe, the reflection near its rim is brighter than EEVEE's | Refracted once, as Babylon's PBR | Same | Same |
| Thickness value (Material Output Thickness, `use_thickness_from_shadow`) | With Translucency on: the object's smallest scaled extent, as EEVEE's default; Thickness From Shadow measures it from the sun's cascade by EEVEE's rule (`eevee_deferred_thickness_amend`), within 0.011 m of the exact thickness on a 0.6 m sphere; a plane reads stripes of its own map; the Thickness socket is not read; refraction does not use it | Not read | Same | Same |
| Translucent BSDF | In progress, under EEVEE Parity > Translucency (off by default): the sun's light from behind, spread evenly for a sphere's thickness or as a diffuse facing away, tinted twice through a thickness (EEVEE's deferred combine); a sun's only; back-lit leaf G 0.32 vs EEVEE 0.36, with stripes where its own shadow map reads a thickness. Off: a diffuse of its color | Same as on (plain Babylon) | Same | Same |
| Raytraced Transmission (refraction of what lies behind) | Opaque scene drawn per view and sampled on screen, straight through, Blended surfaces too (better than EEVEE, which shows the world there; as Cycles); planned: traced along the ray over the targets | Same as on today (Babylon's glTF transmission technique); the traced version is parity only | Same | Same |
| Screen-Trace reflections (Raytracing) | Babylon's SSR pipeline, for reflections only: a rough surface mirrors what is beside it as a sharp streak, and with Fast GI off no diffuse light is traced (a red cube beside a lit floor: right face 67,44,42 against EEVEE's 96,43,34; Babylon's blur by roughness smears it grey instead). Planned: EEVEE's own trace of every closure, its rays drawn by each lobe and denoised | Babylon's SSR pipeline | Same | Same |
| Fast GI (Raytracing > Fast GI Approximation, both methods) | EEVEE's horizon scan (`src/draw/fast-gi.js`, Blender's shader as its shader tool lowers it) over the view's HiZ (`src/draw/hiz.js`), occluding a material's environment light (Principled-only and node materials); Global Illumination also gathers the film's last light (`src/draw/fast-gi-setup.js`) and resolves it bilaterally, as EEVEE; planned: EEVEE's denoise, the setup by compute on WebGPU | Babylon's SSAO2 | HiZ by fragment passes | HiZ by Blender's compute shader |
| The Ambient Occlusion node | Bylonder's AO node | Same | Same | Same |
| Transparent Shadows (Material > Settings; Blend Mode is the Render Method's older name, BLEND for Blended, HASHED for Dithered) | A Dithered caster's shadow hashed with its own shader; a Blended one's dithered by Babylon's soft transparent shadow (`src/overrides/babylon/transparent-shadow.js`); opaque with it off. Planned: a Blended node material's, which casts opaque | Same | Same | Same |
| Soft shadows (a sun's Angle, a light's Radius) | Babylon's contact hardening filter and the film's samples | Same | Same | Same |
| Render > Shadows (use_shadows) | Off, no light casts: Babylon's scene-wide switch, followed each frame, each light's own Shadow kept (corner scene with Shadows off: dE 16.0/58.4 to 1.1/3.5) | Same | Same | Same |
| Shadow filter radius and jitter (Light > Shadow > Filter, Jitter, Overblur; World > Sun's) | Not read, deferred by measurement: EEVEE's own render moves by dE 0.1/3.5 between a sun's filter radius 0 and 4 on the Shader Gallery (a bar's shadow 0.0811 to 0.0787 m wide); a light's soft shadow is drawn from its Angle or Radius instead | Same | Same | Same |
| Shadows > Resolution (shadow_resolution_scale) | Each shadow map's size times the scale, the maps made again with their casters when it changes (corner scene at 0.25: dE 9.4 to 7.5 at p99); a coarse map's edges show stair steps where EEVEE's are grainy | Same | Same | Same |
| Displacement (Material Output Displacement; Material > Settings > Displacement) | Bump Only and Both bump the shading normal as EEVEE's displacement_bump, the nodes that make the displacement reading the mesh's normal (a bumped plane dE 0.8/4.9, flat 2.3/12.1); Displacement Only and Both move each vertex by the displacement, its nodes copied into the vertex stage as EEVEE evaluates them there (a displaced sphere dE 1.0/8.6 to 0.9/5.1; its exported page 0.9/5.2). Babylon's own node material, without the Bylonder runtime, draws the mesh undisplaced; Max Displacement grows a displaced mesh's bounds by its distance on every side, as EEVEE's culling does | Same | Same | Same |
| Shadow Offset (Render > EEVEE Parity > Shadow Offset) | Each surface looks its shadow up from a point off itself along its normal by EEVEE's share of the map's texel (`src/overrides/babylon/shadow-receiver-offset.js`, PBR and node materials); casters stay in place, so a thin bar's shadow keeps its width (Shader Gallery band 0.0808 m, EEVEE 0.0806, was 0.0843) and a sphere shows no acne rings; Shader Gallery dE 0.8/6.4 | Babylon's lookup at the surface itself | Same | Same |
| Shadowed creases (where two surfaces meet inside a sun's shadow) | A one-pixel bright line along the crease where EEVEE draws none (a corner scene with Fast GI off: 113 such pixels, EEVEE 1), light leaking past the sun's depth bias. Without the bias Babylon's contact hardening filter finds a sloped receiver as its own blocker; comparing its taps along the receiver's plane removes the line but blotches curved surfaces and stripes a grazing wall, so the bias stays | Same | Same | Same |
| Volumes | Bylonder's froxel volumes | Same | Fragment passes | Same as WebGL 2 |
| Light probes (sphere, volume) | Bylonder's probe bake and sampling | Same | Fragment passes | Same as WebGL 2 |
