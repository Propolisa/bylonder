"""Builds Subsurface Gallery (tests/fixtures/subsurface-gallery.blend), the Shader Gallery's way for subsurface
scattering: eight skin colored spheres seen from above by an orthographic camera, a sun from the side, and a thin bar
whose shadow crosses each column, so scattering shows where light meets shade. With an output path, also renders it in
EEVEE there (the reference the side-by-side compares with).

  1 No Scatter       Principled, Subsurface Weight 0
  2 Burley 0.05      Principled Burley, Radius (1, 0.2, 0.1), Scale 0.05
  3 Burley 0.2       the same at Scale 0.2
  4 Random Walk      Principled Random Walk at Scale 0.05 (EEVEE scales its radius by 4 pi)
  5 Scatter Node     the Subsurface Scattering node at Scale 0.05
  6 Half Weight      Principled Burley, Subsurface Weight 0.5, Scale 0.1
  7 Grey             a grey Principled sphere that does not scatter
  8 Ring             a skin torus at Scale 0.1: a thin tube

usage: blender -b --factory-startup -P tools/blender-reference/subsurface-fixtures.py -- OUT.blend [RENDER.png]
"""
import os
import sys

import bpy

args = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = 'Subsurface Gallery'
scene.render.engine = 'BLENDER_EEVEE'
# 128 pixels a unit, a row of 128 pixels for each row of the gallery.
scene.render.resolution_x, scene.render.resolution_y = 512, 256
scene.view_settings.view_transform = 'Standard'
scene.world = bpy.data.worlds.new('World')
scene.world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.05, 0.05, 0.05, 1)

camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
camera.data.type, camera.data.ortho_scale, camera.location = 'ORTHO', 4.0, (0, 0, 10)
# A clip end near the scene: EEVEE's orthographic shadows lose their resolution with a far one (100 m).
camera.data.clip_end = 12.0
scene.collection.objects.link(camera)
scene.camera = camera
sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN'))
sun.data.energy, sun.data.angle = 4.0, 0.0
sun.rotation_euler = (0.0, 0.9, 0.0)
scene.collection.objects.link(sun)
SKIN = (0.8, 0.55, 0.42, 1)


def principled(name, weight=1.0, scale=0.05, method='BURLEY', color=SKIN):
    ma = bpy.data.materials.new(name)
    bsdf = ma.node_tree.nodes['Principled BSDF']
    for key, value in {'Base Color': color, 'Roughness': 0.5, 'Subsurface Weight': weight, 'Subsurface Radius': (1.0, 0.2, 0.1),
                       'Subsurface Scale': scale}.items():
        bsdf.inputs[key].default_value = value
    bsdf.subsurface_method = method
    return ma


def scatter_node(name, scale=0.05):
    ma = bpy.data.materials.new(name)
    nodes = ma.node_tree.nodes
    nodes.remove(nodes['Principled BSDF'])
    sss = nodes.new('ShaderNodeSubsurfaceScattering')
    sss.falloff = 'BURLEY'
    for key, value in {'Color': SKIN, 'Scale': scale, 'Radius': (1.0, 0.2, 0.1)}.items():
        sss.inputs[key].default_value = value
    ma.node_tree.links.new(sss.outputs['BSSRDF'], nodes['Material Output'].inputs['Surface'])
    return ma


GALLERY = [
    ('No Scatter', principled('No Scatter', weight=0.0)),
    ('Burley 0.05', principled('Burley 0.05')),
    ('Burley 0.2', principled('Burley 0.2', scale=0.2)),
    ('Random Walk', principled('Random Walk', method='RANDOM_WALK')),
    ('Scatter Node', scatter_node('Scatter Node')),
    ('Half Weight', principled('Half Weight', weight=0.5, scale=0.1)),
    ('Grey', principled('Grey', weight=0.0, color=(0.5, 0.5, 0.5, 1))),
    ('Ring', principled('Ring', scale=0.1)),
]
# Row by row from the top left, as the camera sees them.
for i, (name, ma) in enumerate(GALLERY):
    location = (-1.5 + i % 4, 0.5 - i // 4, 0)
    if name == 'Ring':
        bpy.ops.mesh.primitive_torus_add(major_radius=0.3, minor_radius=0.12, location=location)
    else:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.45, segments=64, ring_count=32, location=location)
    ob = bpy.context.object
    ob.name = name
    bpy.ops.object.shade_smooth()
    ob.data.materials.append(ma)
# A bar above each column, unseen by the camera: its shadow crosses the column's spheres on their lit side.
bar = principled('Bar', weight=0.0, color=(0.2, 0.2, 0.2, 1))
for column in range(4):
    bpy.ops.mesh.primitive_cube_add(location=(-1.05 + column, 0, 0.6))
    ob = bpy.context.object
    ob.name = f'Shadow Bar {column + 1}'
    ob.scale = (0.03, 1.2, 0.03)
    ob.visible_camera = False
    ob.data.materials.append(bar)

# No .blend1 beside a fixture saved again.
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args[0]), compress=True)
if len(args) > 1:
    scene.render.filepath = os.path.abspath(args[1])
    bpy.ops.render.render(write_still=True)
