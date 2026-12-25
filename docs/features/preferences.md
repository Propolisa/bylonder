---
id: preferences
title: Preferences
summary: Blender's Preferences editor with all of its sections and settings, kept in this browser, with laptop input (Emulate 3 Button Mouse, Emulate Numpad, trackpad gestures), Blender's keymaps to edit, and its themes on the interface.
expect: Input, navigation, keymaps and themes work and are kept in this browser; settings a browser cannot honor (NDOF, file paths, viewport quality, add-on installs) are greyed out.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/editors/preferences/index.html
  - https://docs.blender.org/manual/en/5.2/editors/preferences/input.html
  - https://docs.blender.org/manual/en/5.2/editors/preferences/navigation.html
  - https://docs.blender.org/manual/en/5.2/editors/preferences/keymap.html
  - https://docs.blender.org/manual/en/5.2/editors/preferences/themes.html
  - https://docs.blender.org/manual/en/5.2/editors/3dview/navigate/navigation.html
example: chess
thumbnail: preferences/thumbnail.png
media:
  - preferences/open.png
  - preferences/input.png
  - preferences/keymap.png
  - preferences/themes.png
  - preferences/bylonder.png
  - preferences/blender-only.png
ui:
  - PREFERENCES
  - VIEW_3D
  - TOPBAR_MT_blender
  - TOPBAR_MT_edit
  - USERPREF_*
operators:
  - screen.userpref_show
  - wm.save_userpref
  - wm.read_userpref
  - wm.read_factory_userpref
  - preferences.keyconfig_activate
  - preferences.reset_default_theme
  - view3d.rotate
  - view3d.move
  - view3d.zoom
  - view3d.view_axis
  - view3d.view_persportho
  - view3d.view_selected
code:
  - src/editors/space_userpref/editor.js
  - src/editors/space_userpref/support.js
  - src/editors/space_userpref/userpref-operators.js
  - src/windowmanager/wm-userdef.js
  - src/windowmanager/keyconfig.js
  - src/windowmanager/wm-window.js
  - src/windowmanager/wm-event-system.js
  - src/editors/space_view3d/navigation.js
  - src/editors/interface/theme-tokens.js
  - src/workspace/preferences.js
  - src/windowmanager/blender-only.js
  - tools/blender-port/wasm/wm-api.cc
  - tools/blender-port/wasm/ghost-paths.cc
tests:
  - tests/preferences-wasm.test.js
  - tests/context.test.js
  - tests/e2e/smoke.mjs
limits:
  - NDOF devices are greyed out: Bylonder is built without NDOF input, so the Gamepad API is not read.
  - Interface settings the page draws itself (Line Width, fonts, pie menu timing, tooltips' Python) are greyed out until the page's interface follows them.
  - Viewport quality settings (Anti-Aliasing, Texture Limit, Anisotropic Filtering, Clip Alpha) and Studio Lights are shown greyed out; Babylon's drawing does not take them yet.
  - Theme colors that no design token stands for are greyed out. Reset to Default Theme gives Blender Dark; the theme presets menu (Blender Light) does not load its XML yet.
  - Add-ons lists every add-on Blender 5.2 ships; only Bylonder's own and the Pose Library run in the app, the others are greyed out as not included. Installing add-ons from disk or online is greyed out.
  - The Keymap lists operators Bylonder runs its own way as unavailable, as Blender lists an operator it lacks; their keys still work.
  - GPU Backend takes effect at the next start, and a browser without WebGPU draws with WebGL 2; docs/webgpu.md lists what differs on WebGPU.
  - The Mouse panel's labels are cut short at the window's default width.
  - File Paths are greyed out: projects and their files live in the browser.
---
# Preferences

Edit > Preferences opens Blender's Preferences editor: Blender's own `space_userpref` running in the module, its
header, navigation bar and every panel of every section drawn from Blender's Python UI over Blender's Preferences
(`U`). Settings Bylonder honors work as in Blender; the ones a browser cannot honor, or Bylonder does not yet, are
greyed out with their reason in the tooltip, never hidden. Bylonder's own settings are in System > Bylonder, a panel
with the Bylonder icon.

The Preferences belong to the user, not to a project: Save Preferences writes Blender's `userpref.blend`, which this
browser keeps, and startup reads it as Blender does. Auto-Save Preferences saves changed preferences when the page is
hidden or closed, and Load Factory Preferences and Revert to Saved Preferences are Blender's.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=chess)

The demo, Chess Endgame, is a board of turned ivory and ebony pieces lit by one low lamp: small objects close
together, where how the view orbits and zooms (Navigation), which keys do what (Input, Keymap) and how the interface
looks (Themes) shape the work. The steps below change Preferences over it.

## Steps

1. **Open the Preferences.** Edit > Preferences opens Blender's Preferences in a window of its own, which can be moved
   by its title. Preferences can also be shown in any area through its Editor Type menu. With Interface > Editors >
   Temporary Editors > Preferences set to Maximized Area, Edit > Preferences fills the app's area instead.

   ![Edit > Preferences opens Blender's Preferences window](../media/features/preferences/open.png)

2. **Set up a laptop.** In Input, turn on Emulate 3 Button Mouse and Emulate Numpad (the number row is the numpad).
   Touchpad > Multi-touch Gestures turns on trackpad gestures, and Scroll Direction sets natural scrolling. The table
   below lists each view and navigation action's route without a numpad or a middle mouse button.

   ![Input with Emulate 3 Button Mouse and Emulate Numpad on](../media/features/preferences/input.png)

   | Action | Mouse with a middle button and numpad | Laptop |
   | --- | --- | --- |
   | Orbit | Middle drag | Alt left drag (Emulate 3 Button Mouse), two-finger drag, or drag the navigation gizmo |
   | Pan | Shift middle drag | Shift Alt left drag, Shift two-finger drag, or drag the hand button |
   | Zoom | Wheel, Ctrl middle drag | Ctrl Alt left drag, pinch, Ctrl two-finger drag, or drag the magnifier button |
   | Front, Right, Top views | Numpad 1, 3, 7 | 1, 3, 7 (Emulate Numpad), the backtick View pie, or click the gizmo's axes |
   | Opposite views | Ctrl Numpad 1, 3, 7 | Ctrl 1, 3, 7 (Emulate Numpad), or click an axis again |
   | Perspective and orthographic | Numpad 5 | 5 (Emulate Numpad), or the projection button |
   | Camera view | Numpad 0 | 0 (Emulate Numpad), or the camera button |
   | Frame selected | Numpad . | View > Frame Selected |

   Touch screens map their gestures onto the same trackpad events: two fingers pan and pinch, three fingers orbit
   (see Touch and Pen).

3. **Navigate as you prefer.** Navigation's Orbit Method (Turntable or Trackball), Orbit Around Selection, Auto
   Perspective, Zoom to Mouse Position and Invert Zoom Wheel apply to the 3D Viewport at once: its navigation is
   Blender's own operators, which read them.

4. **Edit the keymap.** Keymap lists Blender's keymaps. Pick Blender or Industry Compatible as the preset; Select With
   Left or Right and Spacebar Action change the keys Blender's preset makes. Click a key item's key and press the new
   key (with its modifiers) to rebind it; Restore puts a keymap back. The changes are kept with the Preferences.

   ![Keymap with Blender's preset and its options](../media/features/preferences/keymap.png)

5. **Change the theme.** Themes applies a theme to the interface through its design tokens: Reset to Default Theme
   gives Blender Dark, and colors that a token stands for can be edited one by one.

   ![Themes, its User Interface colors](../media/features/preferences/themes.png)

6. **Bylonder's settings.** System > Bylonder holds GPU Backend (WebGL 2 or WebGPU: Reload Now draws the scene with
   it at once, Later from the next start), Keep Scenes Loaded and the Video Sequencer's setup: whether it asks when the
   Video Sequencer opens on an empty edit, and the choice it remembers.

   ![System > Bylonder](../media/features/preferences/bylonder.png)

7. **Show Blender's interface alone.** Blender Only, in System > Bylonder and in the application menu (the icon left of
   File), hides everything Bylonder adds: its panels, menu entries, editors, workspaces, node types and runtime choices,
   and the file title and run state around them. The Video Sequencer entry then opens Blender's own Sequencer instead of
   KubeezCut. What is left is laid out as Blender lays it out, and File > New > General opens Blender's own startup
   file, as does the app's first start this way. The application menu's icon turns into Blender's, and its
   last entry, Show Bylonder's Features, brings everything back. Areas arranged in one way of showing stay as they were
   when the other is shown.

   ![Chess Endgame in Blender Only](../media/features/preferences/blender-only.png)

   Hidden is not removed: a runtime other than Blender's, a behavior, a lightmap or a video edit made before stays in
   the file and in effect. A link opens the app this way for one visit, without changing the preference:
   [#example=chess&ui=blender](https://propolisa.github.io/bylonder/#example=chess&ui=blender), or `#ui=blender` alone;
   `#ui=bylonder` shows everything where the preference hides it.

   What a browser needs and Blender has no place for is where Blender has the nearest entry:

   | Need | In Blender Only |
   | --- | --- |
   | Open a file from disk, a folder or browser storage | File > Open; recent projects in File > Open Recent |
   | Choose where a file is kept, or keep a copy on disk | The first File > Save, File > Save As and File > Save Copy |
   | Which file is open, and whether it is saved | The browser tab's title, with a `*` before an unsaved file's name |
   | Allow access to a file or folder on disk again | The file title comes back until access is given |
   | External files the browser has to be shown | File > External Data > Find Missing Files |
   | Recover work after a crash | File > Recover |

8. **Keep them.** Save Preferences (or Auto-Save Preferences) keeps them in this browser; reload the page and they
   apply at startup.

## Project files

- [chess.py](../../examples/chess/chess.py): builds the board, the pieces as lathes of their profiles, the lights and
  the camera in Blender 5.2.
- [chess.blend](../../examples/chess/chess.blend): the file the script saves.
- [index.js](../../examples/chess/index.js): opens the .blend with Blender's reader. Preferences belong to the browser,
  not to a project.
- Recorded by [record-preferences.mjs](../../tools/docs/record-preferences.mjs).
