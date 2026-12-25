"""Builds video-sequencer.blend and its picture poster.png: a short title edited in Blender's own Video Sequencer from a
picture, a color, a cross between them and a text, in Blender 5.2.3.

usage: blender -b --factory-startup -P video-sequencer.py
"""
import os

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
WIDTH, HEIGHT = 640, 360

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = 'Title'
scene.frame_start, scene.frame_end, scene.render.fps = 1, 96, 24
scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
scene.view_settings.view_transform = 'Standard'

# The 3D scene is empty but for its camera, which an exported page draws it through.
camera = scene.camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
camera.location, camera.rotation_euler.x = (0, -8, 0), 1.5707963
scene.collection.objects.link(camera)

# The picture: a sun over a sea, rows from the bottom.
poster = bpy.data.images.new('poster', WIDTH, HEIGHT)
pixels = []
for y in range(HEIGHT):
    for x in range(WIDTH):
        height = y / HEIGHT
        if height < 0.35:
            color = (0.05, 0.16 + 0.25 * height, 0.32 + 0.3 * height)
        elif (x - 430) ** 2 + (y - 190) ** 2 < 70 ** 2:
            color = (1, 0.86, 0.55)
        else:
            color = (0.98 - 0.3 * height, 0.62 - 0.25 * height, 0.38 + 0.2 * height)
        pixels += [*color, 1]
poster.pixels = pixels
poster.filepath_raw = os.path.join(HERE, 'poster.png')
poster.file_format = 'PNG'
poster.save()
bpy.data.images.remove(poster)

strips = scene.sequence_editor_create().strips
color = strips.new_effect('Background', 'COLOR', 1, 1, length=40)
color.color = (0.09, 0.12, 0.2)
picture = strips.new_image('Poster', os.path.join(HERE, 'poster.png'), 2, 25)
picture.right_handle = 97
strips.new_effect('Cross', 'CROSS', 3, 25, length=16, input1=color, input2=picture)
title = strips.new_effect('Title', 'TEXT', 4, 8, length=80)
title.text = 'Sea and Sun'
title.font_size = 56
title.location = (0.5, 0.18)
title.use_shadow = True

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'video-sequencer.blend'), compress=True)
picture.directory = '//'
bpy.ops.wm.save_mainfile(compress=True)
