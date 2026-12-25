"""Common Blender session work as bpy does it in Blender 5.2.3, from the default file: each workflow's steps, then the
scene's state (state(), which tests/e2e/workflows.mjs reads the same way from Bylonder's RNA after doing the same
steps as a user does in Bylonder). Writes tests/fixtures/workflows.json.
usage: blender -b --factory-startup --python tools/blender-reference/workflows.py
summary() and settings() are what parity.mjs --workspaces compares: this file runs in both Blender's Python and Bylonder's."""
import json
import math
import os

import bmesh
import bpy
from bpy_extras import anim_utils

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
DIGITS = 4


def rounded(values):
    return [round(v, DIGITS) + 0.0 for v in values]


def state():
    """The scene as the workflows compare it: objects by name, with their transforms, parents, modifiers, materials,
    mesh sizes and animation; collections with their objects. The same paths tests/e2e/workflows.mjs reads."""
    objects = {}
    for ob in sorted(bpy.context.scene.objects, key=lambda o: o.name):
        entry = {
            'type': ob.type,
            'location': rounded(ob.location),
            'rotation_euler': rounded(ob.rotation_euler),
            'scale': rounded(ob.scale),
            'parent': ob.parent.name if ob.parent else None,
            'hide_viewport': ob.hide_get(),
            'modifiers': [[m.name, m.type] for m in ob.modifiers],
            'materials': [slot.material.name if slot.material else None for slot in ob.material_slots],
        }
        if ob.type == 'MESH':
            mesh = ob.data
            coords = [v.co for v in mesh.vertices]
            entry['mesh'] = {'vertices': len(mesh.vertices), 'edges': len(mesh.edges), 'faces': len(mesh.polygons),
                             'bounds': [rounded(min(c[i] for c in coords) for i in range(3)), rounded(max(c[i] for c in coords) for i in range(3))]}
        action = ob.animation_data.action if ob.animation_data else None
        if action:
            # A layered action's F-Curves, in the object's slot (Blender 5).
            bag = anim_utils.action_get_channelbag_for_slot(action, ob.animation_data.action_slot)
            entry['keys'] = {curve.data_path + f'[{curve.array_index}]': [rounded(k.co) for k in curve.keyframe_points] for curve in bag.fcurves}
        objects[ob.name] = entry
    materials = {}
    for ma in sorted(bpy.data.materials, key=lambda m: m.name):
        if not ma.users:
            continue
        bsdf = ma.node_tree.nodes.get('Principled BSDF') if ma.node_tree else None
        materials[ma.name] = {'base_color': rounded(bsdf.inputs['Base Color'].default_value) if bsdf else None}
    collections = {c.name: sorted(o.name for o in c.objects) for c in bpy.context.scene.collection.children_recursive}
    return {'objects': objects, 'materials': materials, 'collections': collections, 'frame': bpy.context.scene.frame_current}


def coordinates(items, attribute, size):
    values = [0.0] * (len(items) * size)
    items.foreach_get(attribute, values)
    return [values[i:i + size] for i in range(0, len(values), size)]


def pixels(image):
    values = [0.0] * len(image.pixels)
    image.pixels.foreach_get(values)
    return [values[i:i + image.channels] for i in range(0, len(values), image.channels)]


def spread(points):
    """What a set of points is like in a few numbers: how many, their bounds and their mean."""
    if not points:
        return {'count': 0}
    axes = list(zip(*points))
    return {'count': len(points), 'min': rounded(map(min, axes)), 'max': rounded(map(max, axes)), 'mean': rounded(sum(a) / len(a) for a in axes)}


def node_tree(tree):
    return {'nodes': {n.name: {'type': n.bl_idname, 'location': rounded(n.location), 'mute': n.mute, 'hide': n.hide, 'select': n.select} for n in tree.nodes},
            'links': sorted(f'{l.from_node.name}.{l.from_socket.identifier} > {l.to_node.name}.{l.to_socket.identifier}' for l in tree.links)}


def grease_pencil(data):
    return {layer.name: {str(frame.frame_number): spread([point.position for stroke in frame.drawing.strokes for point in stroke.points]) for frame in layer.frames}
            for layer in data.layers}


def uv_points(ob):
    """The points of an object's active UV map, which RNA does not have in Edit Mode."""
    if ob.mode != 'EDIT':
        return coordinates(ob.data.uv_layers.active.uv, 'vector', 2)
    mesh = bmesh.from_edit_mesh(ob.data)
    layer = mesh.loops.layers.uv.active
    return [tuple(loop[layer].uv) for face in mesh.faces for loop in face.loops]


def mesh_details(ob):
    """An object's mesh as its mode leaves it: the elements selected, the active UV map and the sculpt mask."""
    mesh, details = ob.data, {}
    for name in ('vertices', 'edges', 'polygons'):
        items = getattr(mesh, name)
        chosen = [False] * len(items)
        items.foreach_get('select', chosen)
        details[f'selected {name}'] = sum(chosen)
    if mesh.uv_layers.active:
        details['uv'] = spread(uv_points(ob))
    if mask := mesh.attributes.get('.sculpt_mask'):
        details['mask'] = spread(coordinates(mask.data, 'value', 1))
    return details


def summary():
    """The scene in numbers after a step in a workspace: state(), and what the workspaces' editors change besides."""
    context, scene, data = bpy.context, bpy.context.scene, bpy.data
    layer = context.view_layer
    for ob in layer.objects:
        if ob.mode == 'EDIT' and ob.type == 'MESH':
            ob.update_from_editmode()
    result = {**state(), 'mode': context.mode, 'active': layer.objects.active and layer.objects.active.name,
              'selected': sorted(ob.name for ob in layer.objects if ob.select_get()), 'range': [scene.frame_start, scene.frame_end],
              'select mode': list(scene.tool_settings.mesh_select_mode), 'markers': {marker.name: marker.frame for marker in scene.timeline_markers}}
    tool = context.workspace.tools.from_space_view3d_mode(context.mode, create=False)
    result['tool'] = tool.idname if tool else None
    for ob in scene.objects:
        entry = result['objects'][ob.name]
        if ob.type == 'MESH':
            entry['mesh'].update(mesh_details(ob))
        elif ob.type == 'GREASEPENCIL':
            entry['layers'] = grease_pencil(ob.data)
        if 'keys' in entry:
            bag = anim_utils.action_get_channelbag_for_slot(ob.animation_data.action, ob.animation_data.action_slot)
            entry['interpolation'] = {curve.data_path + f'[{curve.array_index}]': [k.interpolation for k in curve.keyframe_points] for curve in bag.fcurves}
    trees = {f'material {ma.name}': ma.node_tree for ma in data.materials if ma.users and ma.node_tree}
    trees.update({f'group {group.name}': group for group in data.node_groups})
    result['trees'] = {name: node_tree(tree) for name, tree in trees.items()}
    result['images'] = {image.name: [*image.size, spread(pixels(image)).get('mean') if image.is_dirty else None]
                        for image in data.images if image.type != 'RENDER_RESULT'}
    result['texts'] = {text.name: text.as_string() for text in data.texts if not text.name.startswith('.')}
    sequencer = context.workspace.sequencer_scene or scene
    if sequencer.sequence_editor:
        result['strips'] = {strip.name: [strip.type, strip.channel, strip.left_handle, strip.right_handle, strip.select] for strip in sequencer.sequence_editor.strips_all}
    result['tracks'] = {clip.name: {track.name: [track.select, spread([marker.co for marker in track.markers])] for track in clip.tracking.tracks} for clip in data.movieclips}
    result['masks'] = {mask.name: {mask_layer.name: [spread([point.co for point in spline.points]) for spline in mask_layer.splines] for mask_layer in mask.layers} for mask in data.masks}
    return result


# The settings of a struct that read as their values, and the structs of a space that hold more of them.
VALUES = {'BOOLEAN', 'INT', 'FLOAT', 'STRING', 'ENUM'}
HELD = {'overlay', 'shading', 'region_3d', 'uv_editor', 'dopesheet', 'params', 'preview_overlay', 'cache_overlay', 'timeline_overlay', 'image_user', 'display_filter'}


def settings(struct, path=''):
    """A space's settings that differ from their defaults, by path."""
    values = {}
    for prop in struct.bl_rna.properties:
        name = path + prop.identifier
        try:
            value = getattr(struct, prop.identifier)
        except (AttributeError, TypeError, ValueError):
            continue
        if prop.type == 'POINTER':
            if isinstance(value, bpy.types.ID):
                values[name] = f'{value.bl_rna.identifier} {value.name}'
            elif value and prop.identifier in HELD:
                values.update(settings(value, name + '.'))
        elif prop.type in VALUES and not prop.is_readonly:
            many = getattr(prop, 'is_array', False)
            default = list(prop.default_array) if many else sorted(prop.default_flag) if getattr(prop, 'is_enum_flag', False) else prop.default
            value = [x for row in value for x in (row if hasattr(row, '__len__') else [row])] if many else sorted(value) if isinstance(value, set) else value
            if prop.type == 'FLOAT':
                value, default = (rounded(value), rounded(default)) if many else (rounded([value])[0], rounded([default])[0])
            if value != default:
                values[name] = value
    return values


def select(*names):
    bpy.ops.object.select_all(action='DESELECT')
    for name in names:
        bpy.data.objects[name].select_set(True)
    bpy.context.view_layer.objects.active = bpy.data.objects[names[-1]]


# Each workflow from the default file (Cube selected and active), as the operators a user's keys and menus run.
def block_out():
    """Shift A > Mesh > UV Sphere, G X 3, S 0.5; Shift A > Mesh > Cylinder, G Y -3, R Z 45; X deletes the Light."""
    bpy.ops.mesh.primitive_uv_sphere_add()
    bpy.ops.transform.translate(value=(3, 0, 0), constraint_axis=(True, False, False))
    bpy.ops.transform.resize(value=(0.5, 0.5, 0.5))
    bpy.ops.mesh.primitive_cylinder_add()
    bpy.ops.transform.translate(value=(0, -3, 0), constraint_axis=(False, True, False))
    bpy.ops.transform.rotate(value=math.radians(45), orient_axis='Z')
    select('Light')
    bpy.ops.object.delete()


def edit_model():
    """Tab, 3 (face select), click the top face, I 0.2, E 1, G Z 0.5; Tab; Ctrl 2 (Subdivision Surface level 2); Shade
    Smooth."""
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_mode(type='FACE')
    bpy.ops.mesh.select_all(action='DESELECT')
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    next(f for f in bm.faces if f.normal.z > 0.9).select_set(True)
    bmesh.update_edit_mesh(bpy.context.object.data)
    bpy.ops.mesh.inset(thickness=0.2)
    bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={'value': (0, 0, 1), 'orient_type': 'NORMAL', 'constraint_axis': (False, False, True)})
    bpy.ops.transform.translate(value=(0, 0, 0.5), constraint_axis=(False, False, True))
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.subdivision_set(level=2, relative=False)
    bpy.ops.object.shade_smooth()


def organize():
    """Shift A > Mesh > Monkey; Shift D, G X 3; M > New Collection "Props"; the Monkey parented to the Cube (Ctrl P);
    the duplicate hidden (H)."""
    bpy.ops.mesh.primitive_monkey_add(location=(0, 3, 0))
    bpy.ops.object.duplicate_move(TRANSFORM_OT_translate={'value': (3, 0, 0)})
    bpy.ops.object.move_to_collection(collection_uid=bpy.context.scene.collection.session_uid, is_new=True, new_collection_name='Props')
    select('Suzanne', 'Cube')
    bpy.ops.object.parent_set(type='OBJECT')
    # H (object.hide_view_set) on the selection, which needs a 3D Viewport: hides it as the operator does.
    bpy.data.objects['Suzanne.001'].hide_set(True)


def animate():
    """I on frame 1, frame 30 (typed in the Timeline), G Z 2, I."""
    # I (anim.keyframe_insert, which needs a 3D Viewport) keys the channels the Preferences name: Location, Rotation, Scale.
    def insert():
        for path in ('location', 'rotation_euler', 'scale'):
            bpy.context.object.keyframe_insert(path)
    bpy.context.scene.frame_set(1)
    insert()
    bpy.context.scene.frame_set(30)
    bpy.ops.transform.translate(value=(0, 0, 2), constraint_axis=(False, False, True))
    insert()


def material():
    """Material properties > New, Base Color red (0.8, 0.05, 0.05)."""
    ob = bpy.context.object
    bpy.ops.material.new()
    ma = bpy.data.materials[-1]
    ob.data.materials.clear()
    ob.data.materials.append(ma)
    ma.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.8, 0.05, 0.05, 1)


WORKFLOWS = {'block-out': block_out, 'edit-model': edit_model, 'organize': organize, 'animate': animate, 'material': material}


def main():
    results = {}
    for name, steps in WORKFLOWS.items():
        bpy.ops.wm.read_homefile(use_factory_startup=True)
        steps()
        results[name] = state()
    path = os.path.join(ROOT, 'tests', 'fixtures', 'workflows.json')
    with open(path, 'w') as f:
        json.dump(results, f, indent=1, sort_keys=True)
    print('wrote', path)


if __name__ == '__main__':
    main()
