"""The scene as the WebGPU ray tracer (src/render/gpu-rays) shades it: its render-visible triangles in world space with
their corner normals and base colours, sun and point lights, a uniform world and the camera; and what in it the tracer
cannot shade, where Cycles has to.
"""
import json
import zlib

import bpy
import numpy as np
from mathutils import Vector

GEOMETRY = {'MESH', 'CURVE', 'SURFACE', 'FONT', 'META'}
UNSHADED = {'CURVES', 'POINTCLOUD', 'VOLUME', 'GREASEPENCIL'}
SHADER_INPUTS = {
    'BSDF_PRINCIPLED': ('Base Color', {'Metallic': 0, 'Transmission Weight': 0, 'Emission Strength': 0, 'Alpha': 1, 'Coat Weight': 0, 'Subsurface Weight': 0, 'Sheen Weight': 0}),
    'BSDF_DIFFUSE': ('Color', {}),
}


SURFACE_INPUTS = {'BSDF_PRINCIPLED': ('Roughness', 'IOR', 'Specular IOR Level', 'Specular Tint')}


def surface_shader(ma):
    """The shader node giving the material's surface, or None."""
    output = ma.node_tree.get_output_node('CYCLES') if ma and ma.node_tree else None
    links = output.inputs['Surface'].links if output else ()
    return links[0].from_node if links else None


def material_issue(ma):
    """Why the tracer cannot shade the material as Cycles does, or None: it shades a constant diffuse colour."""
    if ma is None:
        return None
    node = surface_shader(ma)
    if node is None or node.type not in SHADER_INPUTS:
        return f'{ma.name}: its surface is not a Principled or Diffuse BSDF'
    color, neutral = SHADER_INPUTS[node.type]
    for name in (color, 'Normal', *SURFACE_INPUTS.get(node.type, ()), *neutral):
        if node.inputs[name].is_linked:
            return f'{ma.name}: {name} is linked'
    for name, value in neutral.items():
        if abs(node.inputs[name].default_value - value) > 1e-6:
            return f'{ma.name}: {name} is {node.inputs[name].default_value:g}'
    return None


def surface(ma):
    """The material as the tracer shades it: base colour, roughness, and the IOR of its specular layer (0 for none),
    Principled BSDF's Specular IOR Level folded into the IOR as Cycles does."""
    node = surface_shader(ma)
    if node is None or node.type not in SHADER_INPUTS:
        return list(ma.diffuse_color[:3]) if ma else [0.8, 0.8, 0.8], 1.0, 0.0
    color = list(node.inputs[SHADER_INPUTS[node.type][0]].default_value[:3])
    if node.type != 'BSDF_PRINCIPLED':
        return color, 1.0, 0.0
    ior, level = node.inputs['IOR'].default_value, node.inputs['Specular IOR Level'].default_value
    f0 = min(((ior - 1) / (ior + 1)) ** 2 * 2 * level, 0.99)
    eta = (1 + f0 ** 0.5) / (1 - f0 ** 0.5) if f0 > 0 else 0.0
    return color, node.inputs['Roughness'].default_value, eta


def world_color(world):
    """The world's uniform colour, or None where it is not uniform."""
    if world is None:
        return [0.0, 0.0, 0.0]
    output = world.node_tree.get_output_node('CYCLES') if world.node_tree else None
    links = output.inputs['Surface'].links if output else ()
    node = links[0].from_node if links else None
    if node is None:
        return [0.0, 0.0, 0.0]
    if node.type != 'BACKGROUND' or node.inputs['Color'].is_linked or node.inputs['Strength'].is_linked:
        return None
    return [c * node.inputs['Strength'].default_value for c in node.inputs['Color'].default_value[:3]]


def light_issue(ob):
    """Why the tracer cannot light as the lamp does, or None: sun and point lights, their nodes if any a plain white
    Emission of Strength 1."""
    light = ob.data
    if light.type not in {'SUN', 'POINT'}:
        return f'{ob.name}: a {light.type.lower()} light'
    if not light.use_nodes or not light.node_tree:
        return None
    output = light.node_tree.get_output_node('CYCLES')
    links = output.inputs['Surface'].links if output else ()
    node = links[0].from_node if links else None
    plain = (node is not None and node.type == 'EMISSION' and not any(i.is_linked for i in node.inputs)
             and tuple(node.inputs['Color'].default_value[:3]) == (1, 1, 1) and node.inputs['Strength'].default_value == 1)
    return None if plain else f'{ob.name}: its light nodes'


def issues(scene=None):
    """What in the scene the tracer cannot shade as Cycles does: a list of reasons, empty when it can."""
    scene = scene or bpy.context.scene
    found = []
    if world_color(scene.world) is None:
        found.append(f'World {scene.world.name}: not a uniform Background')
    if bpy.context.view_layer.material_override:
        found.extend(filter(None, [material_issue(bpy.context.view_layer.material_override)]))
    for ob in scene.objects:
        if ob.hide_render:
            continue
        if ob.type in UNSHADED:
            found.append(f'{ob.name}: a {ob.type.lower()} object')
        elif ob.type == 'LIGHT':
            found.extend(filter(None, [light_issue(ob)]))
        elif ob.type in GEOMETRY and not bpy.context.view_layer.material_override:
            found.extend(filter(None, (material_issue(slot.material) for slot in ob.material_slots)))
    return sorted(set(found))


# Ray kinds, as the tracer's kernels name them: the bits of a triangle's visibility.
RAY_KINDS = {'visible_camera': 1, 'visible_diffuse': 2, 'visible_glossy': 4, 'visible_shadow': 8}


def instance_key(instance):
    """Which object's geometry an instance draws: the object, and the data an instancer gives it."""
    ob = instance.object
    return f'{ob.original.name}|{ob.data.name if instance.is_instance and ob.data else ""}'


def rows(matrix):
    return [list(row) for row in matrix]


def instances(depsgraph):
    """Each render-visible instance of geometry: its key (instance_key), matrix_world and its inverse, as rows."""
    found = []
    for instance in depsgraph.object_instances:
        if instance.object.type in GEOMETRY and not instance.object.original.hide_render:
            matrix = instance.matrix_world
            found.append({'key': instance_key(instance), 'matrix': rows(matrix), 'inverse': rows(matrix.inverted_safe())})
    return found


def objects(depsgraph):
    """Each instanced geometry once, in its own space: key, positions and corner normals (float32, 9 per triangle), its
    triangles' material indices with the bits of the ray kinds that see them (Cycles' ray visibility) from bit 24, a hash
    of all of it; and the materials' surfaces (surface)."""
    override = bpy.context.view_layer.material_override
    found, seen, surfaces, slots = [], set(), [], {}
    for instance in depsgraph.object_instances:
        ob, key = instance.object, instance_key(instance)
        if ob.type not in GEOMETRY or ob.original.hide_render or key in seen:
            continue
        seen.add(key)
        mesh = ob.to_mesh()
        mesh.calc_loop_triangles()
        count = len(mesh.loop_triangles)
        co = np.empty(len(mesh.vertices) * 3, np.float32)
        mesh.vertices.foreach_get('co', co)
        corners = np.empty(count * 3, np.int32)
        mesh.loop_triangles.foreach_get('vertices', corners)
        split = np.empty(count * 9, np.float32)
        mesh.loop_triangles.foreach_get('split_normals', split)
        index = np.empty(count, np.int32)
        mesh.loop_triangles.foreach_get('material_index', index)
        own = []
        for slot in range(max(1, len(ob.material_slots))):
            ma = override or (ob.material_slots[slot].material if slot < len(ob.material_slots) else None)
            name = ma.name if ma else ''
            if name not in slots:
                slots[name] = len(surfaces)
                surfaces.append(surface(ma))
            own.append(slots[name])
        visible = sum(bit for kind, bit in RAY_KINDS.items() if getattr(ob.original, kind))
        materials = (np.array(own, np.int64)[np.clip(index, 0, len(own) - 1)] | visible << 24).astype(np.uint32)
        positions = co.reshape(-1, 3)[corners].ravel()
        found.append({'key': key, 'positions': positions, 'normals': split, 'materials': materials,
                      'hash': zlib.crc32(materials.tobytes(), zlib.crc32(split.tobytes(), zlib.crc32(positions.tobytes())))})
        ob.to_mesh_clear()
    return found, surfaces


def lights(scene):
    found = []
    for ob in scene.objects:
        if ob.type == 'LIGHT' and not ob.hide_render and ob.data.type in {'SUN', 'POINT'}:
            light = ob.data
            direction = (ob.matrix_world.to_3x3() @ Vector((0, 0, -1))).normalized()
            found.append({'type': light.type, 'position': list(ob.matrix_world.translation), 'direction': list(direction),
                          'color': list(light.color), 'energy': light.energy,
                          'radius': getattr(light, 'shadow_soft_size', 0.0), 'angle': getattr(light, 'angle', 0.0)})
    return found


def write(path):
    """The scene in two files: path + '.json' (all but the arrays) and path + '.f32' (each object's positions, then its
    normals). Returns its triangles."""
    scene, depsgraph = bpy.context.scene, bpy.context.evaluated_depsgraph_get()
    found, surfaces = objects(depsgraph)
    index = {ob['key']: i for i, ob in enumerate(found)}
    camera = scene.camera
    with open(path + '.f32', 'wb') as file:
        for ob in found:
            file.write(ob['positions'].tobytes() + ob['normals'].tobytes())
    with open(path + '.json', 'w') as file:
        json.dump({
            'objects': [{'key': ob['key'], 'hash': ob['hash'], 'triangles': len(ob['materials']), 'materials': ob['materials'].tolist()} for ob in found],
            'instances': [{'object': index[i['key']], 'matrix': i['matrix'], 'inverse': i['inverse']} for i in instances(depsgraph)],
            'surfaces': surfaces, 'lights': lights(scene), 'world': world_color(scene.world) or [0.0, 0.0, 0.0],
            'issues': issues(scene),
            'camera': camera and {'matrix': rows(camera.matrix_world), 'angle': camera.data.angle},
            'resolution': [scene.render.resolution_x, scene.render.resolution_y],
            'bounces': min(scene.cycles.max_bounces, scene.cycles.diffuse_bounces) if hasattr(scene, 'cycles') else 4,
            'clamp': [scene.cycles.sample_clamp_direct, scene.cycles.sample_clamp_indirect] if hasattr(scene, 'cycles') else [0, 10],
            'blur_glossy': scene.cycles.blur_glossy if hasattr(scene, 'cycles') else 1.0,
        }, file)
    return sum(len(ob['materials']) for ob in found)


def instance_list():
    """The instances (instances) with their keys, as a moved scene gives them without its geometry read again."""
    return instances(bpy.context.evaluated_depsgraph_get())
