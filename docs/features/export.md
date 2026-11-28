---
id: export
title: Export Editor
summary: Bylonder's own editor that shows the scene as File > Export > JavaScript ships it, live as you edit, as the exported page (Package mode) or as the page's runtime playing the project's game (Game mode), in its area or in a window of its own.
expect: Package mode writes the package in memory and shows its page as an exported page draws it; Live, each edit, undo or redo reaches the page as a patch once the app is idle, and Static holds it until Regenerate; Controls shows the page's control panel; Window pulls the area out into a window of its own, which the same patches reach, and closing it or Dock brings it back; a change exports the objects it reaches again, and the whole scene when it reaches the scene's own settings, so a large scene's Regenerate takes as long as its export.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/files/import_export.html
  - https://docs.blender.org/manual/en/5.2/interface/window_system/areas.html
example: rigged-character
thumbnail: export/thumbnail.png
media:
  - export/open.gif
  - export/follow.gif
  - export/controls.gif
  - export/static.gif
  - export/game.gif
  - export/window.gif
ui:
  - TOPBAR_MT_file_export
operators:
  - screen.area_dupli
  - ed.undo
  - ed.redo
code:
  - src/editors/space_export/export-view.js
  - src/editors/space_export/ExportView.vue
  - src/editors/space_export/package-mode.js
  - src/editors/space_export/package-preview.js
  - src/editors/screen/runtime.js
  - src/io_scene_babylon/export-dialog.js
  - src/io_scene_babylon/scoped-export.js
  - src/io_scene_babylon/scene-patch.js
  - src/io_scene_babylon/runtime/scene-tables.js
tests:
  - tests/package-preview-wasm.test.js
  - tests/export-scoped-wasm.test.js
  - tests/live-package-wasm.test.js
  - tests/export-patch-wasm.test.js
  - tests/export-patch-apply-wasm.test.js
  - tests/export-patch-integrity-wasm.test.js
  - tests/e2e/smoke.mjs
limits:
  - A change exports again the objects it reaches (per datablock); a change of the scene, its world, a node group or a collection exports the whole scene.
  - Package mode draws with WebGL 2 for now, not WebGPU.
  - The scene's own settings (world, render pipelines, post-processes, compositor, its frame range and rate) load the page again instead of patching it.
  - Controls starts off in each area; File > Export > JavaScript does not keep its options in the project yet, so its Live destination hands its Control Panel to the area.
  - Window works for Export areas only; Blender's Duplicate Area into New Window duplicates any area.
---

# Export Editor

The Export editor shows the scene the way File > Export > JavaScript ships it, in memory, as you edit. It has two
modes, as the 3D View has Object and Edit Mode: Package shows the exported page with plain Babylon.js and the page's own
`load()`, and Game plays it with the page's runtime and the project's game code ([Game](game.md)). It is Bylonder's own
editor, chosen from an area's editor type menu, and several areas can show it, each in its own mode.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=rigged-character)

## Steps

1. Open an area's editor type menu and choose Export. In Package mode the scene is exported and its page loads in the
   area. File > Export > JavaScript with Destination Live does the same.

   ![The Export editor in Package mode](../media/features/export/open.gif)

2. Edit the scene: move an object, change a material's color, move a key. While the header says Live, the page takes
   the change as a patch once the app is idle, without loading again. Undo and redo reach it the same way.

   ![The page following an edit](../media/features/export/follow.gif)

3. Press Controls: the page is exported again with its control panel, as an exported page shows it.

   ![Controls on](../media/features/export/controls.gif)

4. Press Static: edits no longer reach the page. Regenerate exports the scene again and loads the page as it is now.

   ![Static, then Regenerate](../media/features/export/static.gif)

5. Choose Game in the mode menu at the header's left and press Play: the page's runtime plays the project's game in
   the area ([Game](game.md)).

   ![Game mode playing](../media/features/export/game.gif)

6. Press Window, or choose Duplicate Area into New Window in the header's context menu: the page or the game opens in
   a window of its own, which edits keep reaching, and the area says so. Close the window, or press Dock, to bring it
   back into the area.

   ![Pulled out into a window and docked back](../media/features/export/window.gif)

## Project files

The [Rigged Character](../../examples/rigged-character/) example's files.
