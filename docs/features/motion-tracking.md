---
id: motion-tracking
title: Motion Tracking
summary: Find where footage was filmed from in Blender's Movie Clip Editor, with Blender's own trackers and camera solver (libmv and Ceres), and stand 3D objects in the shot; also plane tracks and 2D stabilization.
expect: Detecting, tracking, solving, plane tracks and stabilization run Blender's own code with its settings; footage is an image sequence (JPEG, PNG, OpenEXR and the others Blender reads), not a movie file.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/movie_clip/index.html
  - https://docs.blender.org/manual/en/5.2/movie_clip/tracking/index.html
  - https://docs.blender.org/manual/en/5.2/movie_clip/tracking/clip/toolbar/track.html
  - https://docs.blender.org/manual/en/5.2/movie_clip/tracking/clip/toolbar/solve.html
example: motion-tracking
thumbnail: motion-tracking/thumbnail.png
media:
  - motion-tracking/opened.png
  - motion-tracking/detected.png
  - motion-tracking/tracked.gif
  - motion-tracking/solved.png
  - motion-tracking/scene.png
ui:
  - CLIP_EDITOR
  - CLIP_HT_header
  - CLIP_MT*
  - CLIP_PT*
operators:
  - clip.open
  - clip.detect_features
  - clip.add_marker
  - clip.track_markers
  - clip.refine_markers
  - clip.clean_tracks
  - clip.solve_camera
  - clip.set_plane
  - clip.set_origin
  - clip.set_axis
  - clip.set_scale
  - clip.create_plane_track
  - clip.track_to_empty
  - clip.bundles_to_mesh
  - clip.setup_tracking_scene
code:
  - src/editors/screen/blender-area.js
  - src/blenkernel/bpath.js
  - tools/blender-port/deps/ceres.sh
  - tools/blender-port/blender_build.py
tests:
  - tests/wm-jobs-wasm.test.js
limits:
  - A clip is an image sequence; movie files (MP4, MOV) do not open, as the module has no FFmpeg. Save the footage as images first.
  - The footage does not show behind the scene in the 3D View or a render, as cameras' background images are not drawn yet; the Movie Clip Editor shows it.
  - A Movie Clip Editor starts in its Clip view; the Graph and Dopesheet views are picked in its header, whatever the .blend showed.
  - Tracking and solving use the page's processors, and one thread where the page is not cross-origin isolated, which takes longer.
---
# Motion Tracking

Motion tracking follows points of filmed footage from frame to frame and works out from them where the camera was, so
that 3D objects can stand in the shot. The Movie Clip Editor is Blender's own, and so is what it runs: the feature
detector, the trackers and the solver are Blender's libmv, with the Ceres solver, in the module. Tracking and solving
run as jobs beside the page, which shows the tracks as they grow; each is one undo step.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=motion-tracking)

The demo is a brass monkey standing on a tiled table filmed by a hand-held camera. The footage is 24 frames, rendered as
a stand-in for a filmed shot. 33 tracks solve its camera to an average error of 0.11 pixels, and three printed targets on
the table orient the solution: the floor, the origin and one meter along X. It is built by a Blender script
(`motion-tracking.py`).

## Steps

1. **Open the footage.** Turn the 3D Viewport into the Movie Clip Editor in its header's Editor Type menu, or open the
   example, whose Motion Tracking workspace has three. Choose Clip > Open..., then From Disk in the File Browser, and
   pick every image of the [footage](../../examples/motion-tracking/footage). The frames whose names count on become
   one clip. In the toolbar's Track tab, Clip > Set Scene Frames makes the scene as long as the footage.

   ![The footage in the Movie Clip Editor](../media/features/motion-tracking/opened.png)

2. **Detect features.** In the Track tab, Marker > Detect Features finds points that can be followed, here the diamonds
   between the tiles and the dots of the blocks. Its Threshold and Distance are in Adjust Last Operation. Ctrl click adds
   one by hand: do so on the three targets.

   ![Features detected](../media/features/motion-tracking/detected.png)

3. **Track them.** Press Ctrl T (Track > Track Motion > Track Forwards). The markers follow their points through the
   footage, and their paths are drawn behind them.

   ![Markers tracked through the footage](../media/features/motion-tracking/tracked.gif)

4. **Solve the camera.** In the sidebar's Track tab, set the camera's Focal Length (35 mm on a 36 mm sensor here). In
   the Solve tab, pick two keyframes the camera moved well between (1 and 24) and press Solve Camera Motion (Shift S >
   Solve Camera). The header shows the solve error in pixels, here the example's. Track > Clean Up > Clean Tracks deletes tracks whose
   error is above a limit; solve again without them.

   ![The solved camera's error in the header](../media/features/motion-tracking/solved.png)

5. **Stand something in the shot.** Reconstruction > Setup Tracking Scene gives the scene a camera that follows the
   solve. With the three targets selected, Orientation > Floor lays them on the ground; Set Origin, Set X Axis and Set
   Scale do the rest from one or two of them. What stands on the floor now stands on the table: the example has a
   monkey there.

   ![The monkey through the solved camera](../media/features/motion-tracking/scene.png)

## Project files

- [motion-tracking.py](../../examples/motion-tracking/motion-tracking.py): the Blender script that renders the footage,
  then detects, tracks, solves and orients it.
- [motion-tracking.blend](../../examples/motion-tracking/motion-tracking.blend): the file the script saves.
- [footage](../../examples/motion-tracking/footage): the shot's 24 frames.
- [index.js](../../examples/motion-tracking/index.js): opens the .blend with Blender's reader.
- Recorded by [record-motion-tracking.mjs](../../tools/docs/record-motion-tracking.mjs).
