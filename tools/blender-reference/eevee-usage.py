"""The reach of each EEVEE setting and shader node the app does not read yet (docs/eevee-coverage.md's Not read lists):
over the examples' .blend files and Blender's demo files, the scenes where a setting differs from Blender's default
(a scene's EEVEE settings, its world, and the materials, lights and light probes its objects use) and the scenes whose
used materials hold a node type, ranked by that count times how much of the image it changes (WEIGHT). Writes JSON and
prints the ranked table.

usage: blender -b --factory-startup --python tools/blender-reference/eevee-usage.py -- COVERAGE.md OUT.json FILE.blend...
"""
import json
import re
import sys

import bpy

args = sys.argv[sys.argv.index('--') + 1:]
coverage, out, files = args[0], args[1], args[2:]
STRUCTS = {'Scene EEVEE (render settings)': 'SceneEEVEE', 'Material': 'Material', 'World': 'World', 'Light': 'Light',
           'Light Probe': 'LightProbe'}
# How much of the image a setting or node changes: 3 the whole image or every surface of its kind, 2 a material's or
# light's look, 1 quality or cost, 0 nothing drawn (display or bake bookkeeping). Unlisted: 2.
WEIGHT = {
    'use_shadows': 3, 'sun_angle': 3, 'use_sun_shadow': 3, 'light_settings': 3, 'mist_settings': 3, 'blend_method': 3,
    'displacement_method': 3, 'direct_light_intensity': 3, 'indirect_light_intensity': 3, 'thickness_mode': 3,
    'use_fast_gi': 3, 'use_eevee_finite_volume': 2, 'temperature_color': 2,
    'gi_diffuse_bounces': 1, 'gi_cubemap_resolution': 1, 'gi_visibility_resolution': 1, 'gi_glossy_clamp': 1,
    'gi_irradiance_pool_size': 0, 'use_taa_reprojection': 1, 'use_shadow_jitter_viewport': 1, 'clamp_surface_direct': 2,
    'volumetric_ray_depth': 1, 'volumetric_light_clamp': 1, 'fast_gi_thickness_near': 1, 'fast_gi_quality': 1,
    'fast_gi_step_count': 1, 'fast_gi_ray_count': 1, 'fast_gi_bias': 1, 'fast_gi_resolution': 1, 'bokeh_max_size': 1,
    'bokeh_threshold': 1, 'bokeh_neighbor_max': 1, 'use_bokeh_jittered': 1, 'bokeh_overblur': 1,
    'motion_blur_depth_scale': 1, 'motion_blur_max': 1, 'motion_blur_steps': 1, 'shadow_pool_size': 0,
    'shadow_step_count': 1, 'use_overscan': 1, 'overscan_size': 1, 'shadow_resolution_scale': 1,
    'sun_shadow_maximum_resolution': 1, 'sun_shadow_filter_radius': 1, 'use_sun_shadow_jitter': 1,
    'sun_shadow_jitter_overblur': 1, 'probe_resolution': 1, 'lightgroup': 0, 'max_vertex_displacement': 1,
    'show_clip': 0, 'show_influence': 0, 'show_data': 0, 'use_data_display': 0, 'data_display_size': 0,
    'visibility_buffer_bias': 1, 'visibility_bleed_bias': 1, 'visibility_blur': 1, 'visibility_collection': 2,
    'invert_visibility_collection': 2, 'use_transparency_overlap': 2, 'show_transparent_back': 2,
    'use_backface_culling_shadow': 2, 'use_transparent_shadow': 2, 'use_sss_translucency': 2, 'refraction_depth': 2,
    'use_thickness_from_shadow': 2, 'volume_intersection_method': 2,
}
NODE_WEIGHT = 2


def unread():
    text = open(coverage, encoding='utf8').read()
    settings = {}
    for label, struct in STRUCTS.items():
        row = re.search(r'^\| ' + re.escape(label) + r' \| [^|]* \| (.*) \|$', text, re.M)
        settings[struct] = re.findall(r'`([^`]+)`', row.group(1)) if row else []
    nodes = re.findall(r'`(\w+)`', re.search(r'Not handled: (.*)', text).group(1))
    return settings, nodes


def plain(value):
    if hasattr(value, '__len__') and not isinstance(value, str):
        try:
            return [plain(v) for v in value]
        except TypeError:
            pass
    if hasattr(value, 'bl_rna'):
        return {p.identifier: plain(getattr(value, p.identifier)) for p in value.bl_rna.properties
                if p.identifier != 'rna_type' and not getattr(p, 'is_readonly', False)}
    return value if isinstance(value, (int, float, bool, str, type(None))) else str(value)


def same(a, b):
    if isinstance(a, float) or isinstance(b, float):
        return isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) <= 1e-5
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return all(same(a[k], b.get(k)) for k in a)
    return a == b


def defaults(settings):
    """Blender's default of each setting: the factory startup file's scene, world and light, and new material and light
    probe data blocks."""
    bpy.ops.wm.read_factory_settings()
    made = {'SceneEEVEE': bpy.context.scene.eevee, 'Material': bpy.data.materials.new('__defaults'), 'World': bpy.context.scene.world,
            'Light': bpy.data.lights['Light'], 'LightProbe': bpy.data.lightprobes.new('__defaults', 'SPHERE')}
    return {struct: {p: plain(getattr(made[struct], p)) for p in props if hasattr(made[struct], p)} for struct, props in settings.items()}


def used(scene):
    """What the scene draws: its world, and the materials, lights and light probes of its objects."""
    objects = [ob for ob in scene.objects]
    materials = {slot.material for ob in objects for slot in ob.material_slots if slot.material}
    return {'SceneEEVEE': [scene.eevee], 'World': [scene.world] if scene.world else [], 'Material': list(materials),
            'Light': list({ob.data for ob in objects if ob.type == 'LIGHT'}),
            'LightProbe': list({ob.data for ob in objects if ob.type == 'LIGHT_PROBE'})}


def node_types(material):
    found, trees = set(), [material.node_tree] if material.node_tree else []
    while trees:
        tree = trees.pop()
        for node in tree.nodes:
            found.add(node.bl_idname)
            if getattr(node, 'node_tree', None):
                trees.append(node.node_tree)
    return found


settings, nodes = unread()
reach = {f'{struct}.{p}': [] for struct, props in settings.items() for p in props}
reach.update({f'node.{n}': [] for n in nodes})
defaults_by_struct = defaults(settings)
for path in files:
    try:
        bpy.ops.wm.open_mainfile(filepath=path, load_ui=False)
    except RuntimeError as error:
        print('SKIP', path, error)
        continue
    parts = path.replace('\\', '/').split('/')
    name = parts[-2] if 'examples' in parts else parts[-1]
    for scene in bpy.data.scenes:
        drawn = used(scene)
        for struct, props in settings.items():
            for p in props:
                default = defaults_by_struct[struct].get(p)
                if any(hasattr(d, p) and not same(plain(getattr(d, p)), default) for d in drawn[struct]) and name not in reach[f'{struct}.{p}']:
                    reach[f'{struct}.{p}'].append(name)
        types = set().union(*[node_types(m) for m in drawn['Material']]) if drawn['Material'] else set()
        for n in nodes:
            if n in types and name not in reach[f'node.{n}']:
                reach[f'node.{n}'].append(name)
    print('READ', name)

weight = lambda key: NODE_WEIGHT if key.startswith('node.') else WEIGHT.get(key.split('.', 1)[1], 2)
ranked = sorted(reach, key=lambda k: (-len(reach[k]) * weight(k), -len(reach[k]), k))
json.dump({k: {'scenes': reach[k], 'weight': weight(k), 'score': len(reach[k]) * weight(k)} for k in ranked}, open(out, 'w'), indent=1)
print('| # | setting or node | scenes | weight | score | where |')
print('|---|---|---|---|---|---|')
for i, k in enumerate(ranked):
    print(f'| {i + 1} | `{k}` | {len(reach[k])} | {weight(k)} | {len(reach[k]) * weight(k)} | {", ".join(reach[k][:6])} |')
