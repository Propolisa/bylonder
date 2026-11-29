"""Writes the scene's evaluated triangles, materials, lights, world and camera as JSON to OUT, for the GPU ray tracer."""
import json
import bpy
from mathutils import Vector

OUT = '/scene-triangles.json'


def base_color(ma):
    if ma and ma.node_tree:
        for node in ma.node_tree.nodes:
            if node.type in {'BSDF_PRINCIPLED', 'BSDF_DIFFUSE'}:
                return list(node.inputs['Base Color' if node.type == 'BSDF_PRINCIPLED' else 'Color'].default_value[:3])
    return list(ma.diffuse_color[:3]) if ma else [0.8, 0.8, 0.8]


depsgraph = bpy.context.evaluated_depsgraph_get()
scene = bpy.context.scene
positions, normals, materials, colors = [], [], [], []
slots = {}
override = bpy.context.view_layer.material_override
for original in scene.objects:
    if original.type != 'MESH' or original.hide_render:
        continue
    ob = original.evaluated_get(depsgraph)
    mesh = ob.to_mesh()
    mesh.calc_loop_triangles()
    matrix = ob.matrix_world
    world = [matrix @ v.co for v in mesh.vertices]
    turn = matrix.to_3x3().inverted_safe().transposed()
    for tri in mesh.loop_triangles:
        ma = override or (ob.material_slots[tri.material_index].material if ob.material_slots else None)
        key = ma.name if ma else ''
        if key not in slots:
            slots[key] = len(colors)
            colors.append(base_color(ma))
        for v, normal in zip(tri.vertices, tri.split_normals):
            positions.extend(world[v][:])
            normals.extend((turn @ Vector(normal)).normalized()[:])
        materials.append(slots[key])
    ob.to_mesh_clear()

lights = []
for ob in scene.objects:
    if ob.type == 'LIGHT' and not ob.hide_render:
        light = ob.data
        direction = (ob.matrix_world.to_3x3() @ Vector((0, 0, -1))).normalized()
        lights.append({'type': light.type, 'position': list(ob.matrix_world.translation), 'direction': list(direction),
                       'color': list(light.color), 'energy': light.energy,
                       'radius': getattr(light, 'shadow_soft_size', 0.0), 'angle': getattr(light, 'angle', 0.0)})

camera = scene.camera
render = scene.render
background = scene.world.node_tree.nodes['Background'] if scene.world and scene.world.node_tree else None
world = list(background.inputs['Color'].default_value[:3]) if background else list(scene.world.color)
strength = background.inputs['Strength'].default_value if background else 1.0
json.dump({
    'positions': positions, 'normals': normals, 'materials': materials, 'colors': colors, 'lights': lights,
    'world': [c * strength for c in world],
    'camera': {'matrix': [list(row) for row in camera.matrix_world], 'angle': camera.data.angle,
               'sensor_fit': camera.data.sensor_fit},
    'resolution': [render.resolution_x, render.resolution_y],
}, open(OUT, 'w'))
