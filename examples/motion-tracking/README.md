# Motion Tracking

A brass monkey standing on a filmed table, made in Blender 5.2 by `motion-tracking.py` (`blender -b --factory-startup -P
motion-tracking.py`) and opened here with Blender's own reader.

- **The footage.** `footage/shot_0001.jpg` to `shot_0024.jpg`: a hand-held camera passing a tiled table with blocks and
  three printed targets, rendered as a stand-in for a filmed shot. A clip is an image sequence, not a movie file.
- **The tracks.** In the Motion Tracking workspace, Detect Features found the table's corners and dots, and Track
  Forwards (Ctrl T) followed them; the three targets were added by hand (Ctrl click).
- **The camera.** Solve Camera Motion (Shift S > Solve Camera) found where the footage was filmed from. The targets orient it: they lie
  on the floor, Origin is the world's origin and Along X is one meter away.
- **The scene.** The camera follows the solve by its Camera Solver constraint, so what stands on the floor stands on
  the filmed table.
