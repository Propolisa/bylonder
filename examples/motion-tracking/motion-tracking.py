"""Motion Tracking: a brass monkey put into filmed footage by matching the camera that filmed it.

The footage (footage/shot_0001.jpg and on) is a rendered stand-in for a filmed one: a hand-held camera passing a tiled
table with toy blocks and three printed targets. motion-tracking.blend knows nothing of that camera: Blender detects
features in the footage, tracks them, solves the camera, and orients the solution by the targets, as a user does.

blender -b --factory-startup -P motion-tracking.py   (writes footage/ and motion-tracking.blend beside this file)
"""
import math
import os

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector, noise

HERE = os.path.dirname(os.path.abspath(__file__))
FRAMES = 24
LENS = 35.0
# The printed targets on the table: the origin, and one meter from it along X and Y.
TARGETS = {"Origin": (0.0, 0.0), "Along X": (1.0, 0.0), "Along Y": (0.0, 1.0)}


def material(name, color, roughness=0.5, metallic=0.0):
    m = bpy.data.materials.new(name)
    m.diffuse_color = color
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return m


def flat(name, faces, m, z):
    """A mesh of flat faces at a height, each given by its corners in the plane."""
    mesh = bpy.data.meshes.new(name)
    corners = [(x, y, z) for face in faces for x, y in face]
    ends = [0]
    for face in faces:
        ends.append(ends[-1] + len(face))
    mesh.from_pydata(corners, [], [list(range(a, b)) for a, b in zip(ends, ends[1:])])
    mesh.materials.append(m)
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def wedge(x, y, radius, start, end, steps=10):
    angles = [start + (end - start) * i / steps for i in range(steps + 1)]
    return [(x, y)] + [(x + radius * math.cos(a), y + radius * math.sin(a)) for a in angles]


def light_room(scene):
    """A window's light in a dim room: the filmed one, and the same for the monkey."""
    scene.world = bpy.data.worlds.new("Room")
    background = scene.world.node_tree.nodes["Background"].inputs
    background["Color"].default_value, background["Strength"].default_value = (0.42, 0.5, 0.6, 1), 0.7
    window = bpy.data.objects.new("Window", bpy.data.lights.new("Window", "AREA"))
    window.data.energy, window.data.size, window.data.color = 260, 2.2, (1.0, 0.9, 0.78)
    window.location = (-3.2, 1.5, 3.4)
    window.rotation_euler = (Vector((0, 0.7, 0)) - window.location).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(window)


def film():
    """The footage: the table through the hand-held camera; returns where the targets are in the first frame."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    # Cream tiles over dark grout, with an ink diamond where their corners meet.
    grout, cream = material("Grout", (0.12, 0.1, 0.09, 1), 0.9), material("Cream", (0.72, 0.66, 0.55, 1), 0.45)
    ink, paper = material("Ink", (0.015, 0.03, 0.05, 1), 0.5), material("Paper", (0.9, 0.9, 0.88, 1), 0.8)
    size, gap, count = 0.5, 0.012, 8
    flat("Grout", [[(-9, -9), (9, -9), (9, 9), (-9, 9)]], grout, 0.0)
    cells = [(x * size, y * size) for x in range(-count, count) for y in range(-count, count)]
    flat("Tiles", [[(x + gap, y + gap), (x + size - gap, y + gap), (x + size - gap, y + size - gap), (x + gap, y + size - gap)] for x, y in cells], cream, 0.004)
    flat("Diamonds", [[(x + dx, y + dy) for dx, dy in ((0.07, 0), (0, 0.07), (-0.07, 0), (0, -0.07))] for x, y in cells
                      if (x, y) not in TARGETS.values()], ink, 0.006)
    # The targets: a paper disc with two ink quarters, whose point the tracker holds.
    flat("Target Paper", [wedge(x, y, 0.13, 0, 2 * math.pi, 32)[1:-1] for x, y in TARGETS.values()], paper, 0.008)
    flat("Target Ink", [wedge(x, y, 0.1, a, a + math.pi / 2) for x, y in TARGETS.values() for a in (0, math.pi)], ink, 0.01)

    colors = [(0.7, 0.09, 0.05, 1), (0.03, 0.18, 0.42, 1), (0.8, 0.45, 0.04, 1), (0.06, 0.3, 0.16, 1)]
    paints = [material(f"Paint {i}", c, 0.4) for i, c in enumerate(colors)]
    blocks = [(-1.15, 0.35, 0.36, 0.3, 0), (-1.1, 0.4, 0.28, 0.9, 1), (1.45, 1.15, 0.42, 0.5, 2), (0.35, 2.1, 0.5, 0.15, 3), (-0.8, 1.7, 0.3, 1.1, 2),
              (1.6, 0.05, 0.26, 1.2, 1), (0.95, 2.3, 0.3, 0.7, 0), (-1.75, 1.2, 0.34, 0.4, 3)]
    tops = {}
    for i, (x, y, edge, turn, paint) in enumerate(blocks):
        z = tops.get((round(x), round(y)), 0.004)
        bpy.ops.mesh.primitive_cube_add(size=edge, location=(x, y, z + edge / 2), rotation=(0, 0, turn))
        block = bpy.context.object
        block.name = f"Block {i}"
        block.data.materials.append(paints[paint])
        bevel = block.modifiers.new("Bevel", "BEVEL")
        bevel.width, bevel.segments = edge * 0.06, 3
        # Paper dots on every side, like a die's.
        dots = flat(f"Dots {i}", [wedge(u * edge / 4, v * edge / 4, edge * 0.07, 0, 2 * math.pi, 16)[1:-1] for u, v in ((-1, -1), (1, 1), (-1, 1), (1, -1), (0, 0))[: 3 + i % 3]], paper, edge / 2 + 0.002)
        for side in ((0, 0, 0), (math.pi / 2, 0, 0), (0, math.pi / 2, 0), (0, -math.pi / 2, 0)):
            copy = dots.copy()
            copy.parent, copy.rotation_euler = block, side
            scene.collection.objects.link(copy)
        bpy.data.objects.remove(dots)
        tops[(round(x), round(y))] = z + edge

    light_room(scene)

    # A step to the right by someone holding the camera: an arc with its breath and sway.
    camera = bpy.data.objects.new("Filming Camera", bpy.data.cameras.new("Filming Camera"))
    camera.data.lens = LENS
    scene.collection.objects.link(camera)
    scene.camera = camera
    for frame in range(1, FRAMES + 1):
        t = (frame - 1) / (FRAMES - 1)
        sway = noise.noise_vector(Vector((t * 2.3, 0.4, 7.1))) * 0.05
        camera.location = Vector((-1.3 + 2.5 * t, -2.9 - 0.45 * math.sin(math.pi * t), 1.75 + 0.25 * t)) + sway
        aim = Vector((0.12, 0.85, 0.1)) + noise.noise_vector(Vector((t * 2.9, 5.2, 1.3))) * 0.05
        camera.rotation_mode = "QUATERNION"
        camera.rotation_quaternion = (aim - camera.location).to_track_quat("-Z", "Y")
        camera.keyframe_insert("location", frame=frame)
        camera.keyframe_insert("rotation_quaternion", frame=frame)

    render = scene.render
    render.engine = "CYCLES"
    scene.cycles.samples, scene.cycles.use_denoising = 24, True
    scene.view_settings.view_transform = "Standard"
    render.resolution_x, render.resolution_y = 640, 360
    render.image_settings.file_format, render.image_settings.quality = "JPEG", 82
    render.filepath = os.path.join(HERE, "footage", "shot_")
    scene.frame_start, scene.frame_end = 1, FRAMES
    bpy.ops.render.render(animation=True)
    scene.frame_set(1)
    return {name: world_to_camera_view(scene, camera, Vector((x, y, 0.01))).to_2d() for name, (x, y) in TARGETS.items()}


def match(targets):
    """motion-tracking.blend: the footage tracked and solved, and the brass monkey standing on its table."""
    bpy.ops.wm.read_factory_settings(use_empty=True, app_template="VFX")
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, FRAMES
    render = scene.render
    render.resolution_x, render.resolution_y = 640, 360
    blend = os.path.join(HERE, "motion-tracking.blend")
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=blend)
    clip = bpy.data.movieclips.load("//footage/shot_0001.jpg")
    clip.name = "Table Shot"
    scene.active_clip = clip
    tracking = clip.tracking
    tracking.camera.sensor_width, tracking.camera.focal_length = 36, LENS

    # The clip in every Movie Clip Editor of the VFX template's workspaces, the largest of Motion Tracking's to work in.
    window = bpy.context.window_manager.windows[0]
    editors = [a for screen in bpy.data.screens for a in screen.areas if a.type == "CLIP_EDITOR"]
    for editor in editors:
        editor.spaces.active.clip = clip
    area = max((a for a in window.screen.areas if a in editors), key=lambda a: a.width * a.height)
    region = next(r for r in area.regions if r.type == "WINDOW")
    with bpy.context.temp_override(window=window, area=area, region=region):
        ops = bpy.ops.clip
        ops.detect_features(placement="FRAME", margin=16, threshold=0.2, min_distance=36)
        for name, at in targets.items():
            track = tracking.tracks.new(name=name, frame=1)
            track.markers[0].co = at
            track.color, track.use_custom_color = (1.0, 0.55, 0.1), True
        for track in tracking.tracks:
            track.select, track.motion_model = True, "Affine"
        ops.track_markers(backwards=False, sequence=True)
        ops.clean_tracks(frames=FRAMES - 2, error=0, action="DELETE_TRACK")
        settings = tracking.settings
        settings.use_keyframe_selection = False
        tracking.objects[0].keyframe_a, tracking.objects[0].keyframe_b = 1, FRAMES
        ops.solve_camera()
        # What slipped onto another diamond is told by its error: the worst go first, as their pull hides the others.
        for error in (4, 1.5, 0.5):
            ops.clean_tracks(frames=0, error=error, action="DELETE_TRACK")
            ops.solve_camera()
        print("SOLVED", tracking.reconstruction.average_error, "px,", len(tracking.tracks), "tracks")

        # The table is the floor, the Origin target the world's origin, the Along X target one meter from it.
        def select(*names):
            for track in tracking.tracks:
                track.select = track.name in names
            tracking.tracks.active = tracking.tracks[names[-1]]

        camera = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
        scene.collection.objects.link(camera)
        scene.camera = camera
        solver = camera.constraints.new("CAMERA_SOLVER")
        solver.use_active_clip = True
        camera.data.sensor_width, camera.data.lens = 36, tracking.camera.focal_length
        bpy.context.view_layer.update()
        select(*TARGETS)
        ops.set_plane(plane="FLOOR")
        select("Origin")
        ops.set_origin()
        select("Along X")
        ops.set_axis(axis="X")
        select("Origin", "Along X")
        ops.set_scale(distance=1.0)
        for track in tracking.tracks:
            track.select = False

    # The footage behind what the camera sees.
    camera.data.show_background_images = True
    background = camera.data.background_images.new()
    background.source, background.clip, background.alpha = "MOVIE_CLIP", clip, 1.0

    brass, slate = material("Brass", (0.75, 0.42, 0.12, 1), 0.22, 1.0), material("Slate", (0.05, 0.06, 0.07, 1), 0.35)
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.34, depth=0.12, location=(0.35, 0.85, 0.06))
    plinth = bpy.context.object
    plinth.name = "Plinth"
    plinth.data.materials.append(slate)
    bevel = plinth.modifiers.new("Bevel", "BEVEL")
    bevel.width, bevel.segments, bevel.limit_method = 0.015, 3, "ANGLE"
    bpy.ops.mesh.primitive_monkey_add(size=0.62, location=(0.35, 0.85, 0.4), rotation=(-0.18, 0, -0.1))
    monkey = bpy.context.object
    monkey.name = "Brass Monkey"
    monkey.data.materials.append(brass)
    subdivision = monkey.modifiers.new("Subdivision", "SUBSURF")
    subdivision.levels = subdivision.render_levels = 2
    for ob in (plinth, monkey):
        ob.data.shade_smooth()
    light_room(scene)
    render.film_transparent = True
    scene.frame_set(1)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = monkey
    print("camera", scene.camera.matrix_world.translation)
    bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True)


match(film())
