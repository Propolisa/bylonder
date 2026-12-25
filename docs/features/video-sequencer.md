---
id: video-sequencer
title: Video Sequencer
summary: Blender's own Video Sequencer, with its strips, their settings and its preview, beside KubeezCut, the editor Bylonder renders videos from.
expect: Strips, their handles, menus, sidebar and the preview are Blender's; sound does not play from it, the waveform and vectorscope draw no samples, and Bylonder's video renders use KubeezCut's timeline, not these strips.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/video_editing/index.html
  - https://docs.blender.org/manual/en/5.2/editors/video_sequencer/index.html
example: video-sequencer
thumbnail: video-sequencer/thumbnail.png
media:
  - video-sequencer/open.gif
  - video-sequencer/color.png
  - video-sequencer/picture.png
  - video-sequencer/cross.png
  - video-sequencer/preview.gif
ui:
  - SEQUENCE_EDITOR
  - SEQUENCER_*
operators:
  - sequencer.effect_strip_add
  - sequencer.image_strip_add
  - sequencer.select_all
  - sequencer.split
  - sequencer.view_all
  - sequencer.view_toggle
code:
  - src/editors/screen/editors.js
  - src/editors/screen/blender-area.js
  - src/editors/interface/region-draw.js
  - tools/blender-port/wasm/region-draw.cc
  - tools/blender-port/wasm/gpu-record.cc
tests:
  - tests/wm-wasm.test.js
limits:
  - Render Animation and Export use KubeezCut's timeline, which holds clips of its own; the two editors do not share strips.
  - The preview's Waveform, RGB Parade and Vectorscope show their scales without the image's samples, and Show Overexposed draws nothing, as they run on the GPU in Blender; the Histogram works.
  - Sound strips show no waveform and are not heard.
---
# Video Sequencer

Blender's own Video Sequencer edits a scene's strips: colors, pictures, movies, texts, scenes and effects on channels,
over frames. The module runs `space_sequencer` and the sequencer behind it, Blender's operators and keys included, and
the page draws what they record. The preview shows the frame Blender composes from the strips.

It sits beside KubeezCut, the editor the Video Sequencer entry of the editor type menu opens and the Video Editing
workspace shows. KubeezCut has a timeline of its own, plays sound, and is what Render Animation and Export take their
video from. The Blender Sequencer entry opens this one, which edits the scene's own strips, those a .blend file holds.
The two do not share strips: use KubeezCut for a video to render here, and Blender's Sequencer to open, edit and save a
.blend file's edit.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=video-sequencer)

The demo is a title of 4 seconds: a dark blue that crosses into a picture of the sea, with a text over both.

## Steps

1. **Open the Sequencer.** Start from a new project and pick Blender Sequencer in the Timeline's editor type menu, the
   button at the left of its header. Drag its top edge up for room.

   ![The Timeline turned into Blender's Sequencer](../media/features/video-sequencer/open.gif)

2. **Add a color.** Add > Color puts a strip at the current frame. In the sidebar (N) set its Color to a dark blue, and
   its Duration to 40.

   ![The color strip and its settings](../media/features/video-sequencer/color.png)

3. **Add the picture.** At frame 25, Add > Image/Sequence opens the File Browser: pick `poster.png`. Its strip lands on
   the channel above; drag its right handle to frame 97.

   ![The picture over the end of the color](../media/features/video-sequencer/picture.png)

4. **Cross and text.** Select the color, then the picture with Shift, and use Add > Transition > Cross for the frames
   they share. Add > Text puts a text over both; type it into the sidebar's Text field.

   ![The cross and the text](../media/features/video-sequencer/cross.png)

5. **See it.** Ctrl Tab over the strips switches to the preview, and Ctrl Tab again back. Drag in the time ruler to move
   through the edit.

   ![The preview at three frames](../media/features/video-sequencer/preview.gif)

## Project files

- [video-sequencer.blend](../../examples/video-sequencer/video-sequencer.blend) and
  [poster.png](../../examples/video-sequencer/poster.png), made by
  [video-sequencer.py](../../examples/video-sequencer/video-sequencer.py) in Blender 5.2.
- Recorded by [record-video-sequencer.mjs](../../tools/docs/record-video-sequencer.mjs).
