---
id: import-export
title: Import and Export
summary: Bring scenes in and write them out with Blender's own importers and exporters (Wavefront OBJ, Stanford PLY, STL, FBX) and its default add-ons (glTF 2.0, FBX export, Motion Capture, SVG as Curves), through the browser's file dialogs with each format's options.
expect: OBJ, PLY, STL, FBX, glTF 2.0, BVH and SVG import and export with Blender's own code and options; the add-ons' entries wait a few seconds for Python the first time File opens, Alembic and USD are greyed out, and an export's extra files download. File > Export > JavaScript asks which GPU engine its page makes (WebGPU, WebGL 2, or WebGPU where the browser has it) and which runtime each feature exports with, for the package, a feature or one instance, which branches of the scene run in the page, are baked or left out (modifier and Geometry Nodes stacks, curves, volumes, post-processing, the compositor), and writes one minified bundle per package that needs no CDN (or ES modules, with Bundle off). With Scope set to Selected Objects it writes the selection alone, which load({ scene }) adds to a Babylon scene of yours under `__root__` as a .glb loads, with SceneLoader and AssetContainer copies too. Animations exports the timeline, an animation group per action (clips, as a .glb's, played by `blend.play`), or both. Its page has a control panel at the canvas's top right corner: every control of the scene under Blender's names, dragged and typed as in Blender, hiding what is at Blender's defaults, with the view's navigation and links to Babylon's Inspector and node editors.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/files/import_export/index.html
  - https://docs.blender.org/manual/en/5.2/files/import_export/obj.html
  - https://docs.blender.org/manual/en/5.2/files/import_export/ply.html
  - https://docs.blender.org/manual/en/5.2/files/import_export/stl.html
  - https://docs.blender.org/manual/en/5.2/files/import_export/fbx.html
  - https://docs.blender.org/manual/en/5.2/addons/import_export/scene_gltf2.html
  - https://docs.blender.org/manual/en/5.2/addons/import_export/anim_bvh.html
  - https://docs.blender.org/manual/en/5.2/addons/import_export/curve_svg.html
example: import-export
thumbnail: import-export/thumbnail.png
media:
  - import-export/import-menu.png
  - import-export/import-options.png
  - import-export/place.gif
  - import-export/imported.png
  - import-export/export-menu.png
  - import-export/export-options.png
  - import-export/export-javascript.png
  - import-export/export-javascript-override.png
  - import-export/export-javascript-units.png
  - import-export/export-javascript-branches.png
  - import-export/export-javascript-clips.png
  - import-export/control-panel-button.png
  - import-export/control-panel-open.png
  - import-export/noodle-shop.gif
  - import-export/control-panel-material-colours.png
  - import-export/control-panel-drag.gif
  - import-export/control-panel-search.png
  - import-export/control-panel-all.png
  - import-export/control-panel-collections.png
  - import-export/control-panel-collections.gif
  - import-export/control-panel-timeline.png
  - import-export/control-panel-timeline.gif
  - import-export/control-panel-touch.gif
  - import-export/character-live.gif
  - import-export/character-controls.gif
  - import-export/character-tail.gif
ui:
  - TOPBAR_MT_file
  - TOPBAR_MT_file_import*
  - TOPBAR_MT_file_export*
  - VIEW_3D
  - OBJECT
operators:
  - wm.obj_import
  - wm.obj_export
  - wm.ply_import
  - wm.ply_export
  - wm.stl_import
  - wm.stl_export
  - wm.fbx_import
  - import_scene.gltf
  - export_scene.gltf
  - import_scene.fbx
  - export_scene.fbx
  - import_anim.bvh
  - export_anim.bvh
  - import_curve.svg
  - object.delete
code:
  - src/windowmanager/wm-fileselect.js
  - tools/blender-port/wasm/fileselect.cc
  - src/editors/io/io-ops.js
  - src/editors/io/addon-menus.json
  - tools/blender-port/wasm/patches/gltf_ctypes.patch
  - src/draw/mesh-batch-buffers.js
  - src/io_scene_babylon/export-options.js
  - src/io_scene_babylon/sampling.js
  - src/io_scene_babylon/runtime/asset.js
  - src/io_scene_babylon/runtime/scene-loader.js
  - src/io_scene_babylon/export-dialog.js
  - src/io_scene_babylon/branches.js
  - src/io_scene_babylon/bundle.js
  - src/io_scene_babylon/babylon-sources.js
  - src/editors/interface/components/ExportDialog.vue
  - src/editors/interface/components/SettingRow.vue
  - src/runtimes/runtimes.js
  - src/io_scene_babylon/unit-manifest.js
  - src/io_scene_babylon/controls-export.js
  - src/io_scene_babylon/collections-export.js
  - src/io_scene_babylon/runtime/collections.js
  - src/io_scene_babylon/runtime/playhead.js
  - src/io_scene_babylon/clip-export.js
  - src/io_scene_babylon/runtime/clips.js
  - src/io_scene_babylon/runtime/pose-constraints.js
  - src/io_scene_babylon/runtime/pose-kernels.js
  - src/io_scene_babylon/pose-export.js
  - src/io_scene_babylon/rig-export.js
  - src/io_scene_babylon/polyfill/constraints.js
  - tools/blender-port/wasm/constraint-api.cc
  - tools/blender-port/wasm/pose-depsgraph.cc
  - src/io_scene_babylon/runtime/control-panel.js
  - src/io_scene_babylon/runtime/control-panel-ui.js
  - src/io_scene_babylon/runtime/control-panel-model.js
  - src/io_scene_babylon/runtime/control-panel-camera.js
  - src/io_scene_babylon/runtime/control-panel-coverage.js
  - src/io_scene_babylon/runtime/dev-tools.js
tests:
  - tests/export-shadings-wasm.test.js
  - tests/io-wasm.test.js
  - tests/io-addons-wasm.test.js
  - tests/e2e/smoke.mjs
  - tests/export-options.test.js
  - tests/export-compositor-wasm.test.js
  - tests/export-live-bevel-wasm.test.js
  - tests/export-curves-wasm.test.js
  - tests/export-volumes-wasm.test.js
  - tests/export-code-scene-wasm.test.js
  - tests/export-package-wasm.test.js
  - tests/export-bundle-wasm.test.js
  - tests/control-panel.test.js
  - tests/export-asset-wasm.test.js
  - tests/export-runtime.test.js
  - tests/collections-sdk-wasm.test.js
  - tests/collection-time-offset-wasm.test.js
  - tests/playhead.test.js
  - tests/export-clips-wasm.test.js
  - tests/export-pose-constraints-wasm.test.js
  - tests/constraints-module-wasm.test.js
  - tests/unit-swap-wasm.test.js
  - tests/runtimes-armature-wasm.test.js
  - tests/texture-paint-wasm.test.js
limits:
  - Alembic is greyed out until the module is built with C++ exceptions, which its reader relies on.
  - Universal Scene Description is greyed out; OpenUSD needs threads and run-time plugins the module does not have.
  - glTF 2.0, FBX export, Motion Capture (.bvh) and SVG as Curves are Blender's Python add-ons: opening File starts Python, and their entries stay greyed out until it has (a few seconds the first time).
  - glTF's Draco and meshoptimizer compression are not available; their libraries are native ones Bylonder does not build.
  - The file dialogs are the browser's; an export with several files (an OBJ's .mtl, a .gltf's .bin and textures) saves the first where you choose and downloads the others.
  - Imported color attributes are kept in Main; Solid shading's Attribute color and the Color Attribute node do not draw them yet.
  - File > Export > JavaScript's GPU Engine: a WebGL 2 package still ships the few WebGPU overrides its runtime files import (node material samplers, curves' attributes, the world cube's texture type); they do nothing on WebGL 2.
  - File > Export's Runtime: an armature and shape keys export the same on Blender and Babylon (mapped), through the mapping (docs/runtimes.md, Export); the choice changes what an image's sampling exports.
  - Grease Pencil drawings export as Blender draws them: Babylon (mapped) chosen for them is reported to the Info editor, as GreasedLine's own settings are not written yet.
  - A runtime a feature does not offer (Babylon (native) for an armature) is reported to the Info editor, and its instances export with their own.
  - The export's settings are asked each time; they are not saved with the project.
  - File > Export > JavaScript's Units leaves a replaced unit's code out of the package; the page registers its own (docs/units/escaping-the-gpl.md). Curves, volumes, the compositor and a material not built from its graph cannot be replaced yet.
  - File > Export > JavaScript's Bundle runs esbuild in the browser: the first bundled export downloads Babylon.js's sources from Bylonder's own site (4.4 MB), kept by the browser so later exports bundle offline.
  - A bundled page still loads Babylon's shaders and the evaluators on demand, one small file each in bundle/: a page makes about 50 to 60 requests before its scene shows, and the package holds about 130 to 190 files.
  - A bundled package made for WebGPU carries Babylon's GLSL to WGSL compilers (2.7 MB in bundle/webgpu/), which a page fetches only when it creates a WebGPU engine.
  - A material takes as many lights as its shader's uniform blocks hold (8 on most GPUs); in the app a mesh more lights reach is lit by the strongest at it and the weakest are left out.
  - An exported page with more lights than that draws its point and spot lights without shadows in clusters (Clustered Lights), so none is left out; area lights, suns and shadowed lights still take a place each, a Custom Distance is cut per screen tile once clustered, a package with volumes is not clustered, and clustered lights are not in Babylon's scene.lights (the SDK's nodeOf finds them).
  - A package with area lights carries Babylon's LTC table they read (64 KB in babylon-assets/), as the app serves it, and points Babylon at it unless the page has set its own Tools.AssetBaseUrl.
  - A Geometry Nodes stack exports Live (run in the page, shipping Blender's Geometry Nodes kernels, about 87 MB) or Baked (its evaluated mesh, no kernels). By default one nothing in the page drives (no input of a value, no tree reading the frame) is Baked, and so is Smooth by Angle unless its angle is animated.
  - A Baked branch is the scene as exported: a baked stack does not follow the frame or the page's controls, and a baked compositor offers none of its settings as controls.
  - Curves, volumes and post-processing are Live or Off for the whole scene, not per object. Off leaves curves' materials in the package, unused.
  - Selected Objects loaded into a scene of yours take its lighting, image processing and engine as they are: Bylonder's WebGPU overrides and the scene's view transform come only with load(engine). Constraints the page runs work in the world of the scene they were exported from, so under a moved `__root__` they place their objects as if it were not there. Curves, point clouds and Geometry Nodes the page draws are not under `__root__` yet.
  - instantiate() copies share materials and geometry, as a .glb's do: a material control or a live modifier on one copy changes them all, and particle systems are not copied.
  - The package's createEngine is for pages; in Node (the headless SDK) pass a NullEngine to load as before.
  - The control panel shows the controls the export lists (transforms, visibility, lights, the camera, node inputs, custom properties, modifier and Geometry Nodes inputs); a property the page cannot drive yet is not in it, and enum properties have no controls yet, so its dropdowns choose only an image.
  - The control panel labels a node by its name, not its label, and a property by Blender's name for it (Euler Rotation, where the N panel says Rotation).
  - Babylon's Inspector and node editors are Babylon's own bundles, which read the page's Babylon from a global: a bundled package holds the whole of Babylon's core (about 3 MB) in bundle/ for them, fetched only when one opens. With Editors set to In the Package, the package holds the editors and Babylon's GUI in bylonder-dev-tools/ (about 7 MB), and they open offline.
  - File > Export's Shading ships Material Preview and Rendered only: Solid and Wireframe need the workbench drawing, which the page does not have yet.
  - A page's Material Preview lights with the studio light's image as a whole: the sun EEVEE takes out of it (with its shadows) is not separated, and the view's background under a World Opacity below 1 is the scene's clear color, not the theme's.
  - Shading reads the screen's largest 3D View; its studio light is Material Preview's only while that view shows Material Preview or Rendered, else Forest.
  - The control panel's navigation copies the chosen camera's view onto the exported one each frame, so the view transform and compositor stay; a camera's roll is not kept, and Walk finds the floor by casting down from the camera.
  - On Screen measures the materials' shares from a 64 pixel wide drawing of the scene, a few times a second while the panel is open: a material smaller than a pixel there shows no share, and a material's share counts where it is drawn, behind transparent ones too. A material's icon colour is the average of the frame's pixels there, at the same size, so it mixes its lit and shaded sides; where it is not seen, the icon shows its Base Color (or Color) if it has one as a control, else the plain icon.
  - File > Export's Sample Rate keys what is baked (sampled) on Blender's frame grid, for every object or one object; Babylon interpolates between the keys (rotations and bone poses spherically), so a rate below the scene's rounds off quick motion. Exact keys and F-Curves the page runs ignore it, and a boolean is keyed at each frame it changes at.
  - UDIM images (tiled textures) do not export: a material reading one gets Babylon's missing-texture checker. A single-tile UDIM could be written as a plain image of its 1001 tile at export; several tiles need an atlas or a texture array.
  - A collection's Time Offset is the page's own: Blender has no such setting, so the app plays every collection on the scene's frame. An object in two collections takes the first in the outliner's order; a material's animation and particle systems ignore it.
  - An exported page plays the scene's frames on one clock through sub-frames, smoother than Blender's whole frames; its playhead's snap shows whole frames. Particle systems pause with it but do not seek.
  - An armature's bone constraints run in the page on Blender's constraint kernels (bylonder-constraints/, 1.6 MB of WebAssembly, about 280 KB brotli, GPL) where its skeleton holds every bone and every constraint reads matrices alone: all types but Follow Path, Clamp To, Spline IK, Shrinkwrap, Action, the motion tracking ones, Transform Cache and Geometry Attribute, both IK solvers, B-Bones. Elsewhere the page's own solvers run IK of one or two bones, Damped Track, Track To, Copy Rotation of all axes (Replace) and Limit Rotation. The export keeps them only where they give Blender's pose at every sampled frame; otherwise the pose is sampled as before. A constraint's influence is a control, so a driver (an IK/FK switch) or the page sets it; its other settings keep their exported values. A B-Bone's segments bend with the constraints that move its handles and with its animated B-Bone shape (its curve, roll, ease and scale are controls).
  - A rig the kernels cannot run (Action constraints, as Blender Studio's Snow) runs on the clean-room native rig runtime (bylonder/native/, MIT): its constraints and drivers in the page, and the meshes Babylon cannot skin for what follows their Armature modifier (Corrective Smooth, Lattice, Mask, Mirror, Subdivision Surface) deformed by it on the CPU each frame, each checked against Blender's evaluated mesh and reported. A mesh whose Surface Deform reads a mesh the armature deforms (teeth on a helper) deforms on it too, from the binding Blender stored. Geometry Nodes after the Armature (but a last Smooth by Angle) still export as Blender evaluated them at the frame exported. Its clips key each bone's own location, rotation and scale, which the runtime solves. A page layers on the solved pose (a foot lock, a look-at) in the skeleton's `bylonderRig.onSolved`: what it writes to bones lasts that frame, for skinned and runtime-deformed meshes alike. Corrective Smooth's correction differs from Blender's by up to a few centimeters (Snow's body), B-Bone deform on some rigs by about a centimeter.
  - A rig's custom properties, its pose bones' and its constraints' influences are controls; a shape key's value is a control of its morph target, so a custom property driving a key (a slider) runs in the page, and a driver reading a bone (a corrective) runs after the pose each frame. A mesh with shape keys and an Armature modifier is morphed, then skinned, by Babylon.
  - Preserve Volume skins with dual quaternions in the page, as Blender for bones that rotate and move; a scaled bone's scale blends linearly, which differs a little from Blender. File > Export > Babylon's .babylon file has no runtime, so Babylon's loader skins it linearly.
  - A deforming B-Bone bends as Blender's: the joints of its segments are bones of the skeleton, each vertex weighted between two of them as Blender places it. The joints are sampled from Blender, so moving a B-Bone's handles or curves from the page's code does not bend it. A vertex that shape keys move keeps the segment of its Basis shape.
  - File > Export's Animations as Clips exports objects' transforms, bones and shape keys per action; other animated values (materials, lights, modifier settings) play on the timeline only, so Clips alone leaves them still. An action of one frame (a pose) gives no clip.
  - A clip's NLA strip gives its blending, influence, speed and repeat; blend in and out, animated influence and time, reversed strips and Subtract and Multiply are not kept, and Combine plays as Add. Babylon adds an additive clip's rotation by multiplying, where Blender's Add adds Euler angles.
  - The scene's markers are told as the playhead plays past them, not on a seek; a clip's markers as Babylon plays it.
  - The Node Material Editor opens in a window of its own, which a browser's popup blocker may stop.
  - The splash's Open from URL downloads only from servers that allow downloads from a web page (CORS); Blender's demo files are served from Bylonder's own copy for that reason.
---
# Import and Export

File > Import and File > Export are Blender's own menus, and each format is Blender's own importer or exporter
compiled into the WebAssembly module: Wavefront OBJ (with its .mtl materials), Stanford PLY, STL and FBX import. The
add-ons Blender enables by default, glTF 2.0, FBX export, Motion Capture (.bvh) and SVG as Curves, are Blender's Python,
which runs in the module's CPython: opening File starts it, and their entries, at Blender's places, become live once
they have registered. Where
Blender opens its File Browser, Bylonder opens the browser's file dialog; the format's options are the ones Blender's
File Browser shows beside the files, drawn from the operator's own layout. What an import makes is in Main, so it is
undone with Ctrl Z, saved in the project and drawn by Babylon with its UVs, materials and normals, custom normals
included.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=import-export)

The demo, Import and Export, is a gallery: a plinth between two spot lights, and on it a bronze bust brought in
from the example's [bust.glb](../../examples/import-export/bust.glb), a glTF 2.0 file with the bust's mesh and its
Bronze and Marble materials. The steps below take the bust out and import it again.

An exported page runs live on this site: the Compositor example's File > Export > JavaScript package, with its
control panel, on WebGL 2, loading Babylon.js from its CDN. [Open the demo](https://propolisa.github.io/bylonder/docs/demos/compositor/).

## Steps

1. **Make room.** Click Bust in the Outliner, hover the 3D Viewport and press Delete. Open File > Import: OBJ, PLY,
   STL, FBX, SVG, Motion Capture and glTF 2.0 run; Alembic and USD are greyed out, their tooltip says why.

   ![File > Import](../media/features/import-export/import-menu.png)

2. **Import.** Choose glTF 2.0 (.glb/.gltf) and pick bust.glb in the file dialog. The importer's options follow;
   click Import glTF 2.0. The bust arrives at the world origin with its materials, selected and active.

   ![The glTF importer's options](../media/features/import-export/import-options.png)

3. **Place it.** Hover the 3D Viewport and press G, Z, type 1.1 and press Enter: the bust stands on the plinth.

   ![G Z 1.1: onto the plinth](../media/features/import-export/place.gif)

4. **Look at it.** Press Numpad 0 and pick Rendered shading: the spot lights pick out the bronze, as before.

   ![The bust in the gallery, Rendered](../media/features/import-export/imported.png)

5. **Export.** File > Export lists the exporters. Choose STL (.stl): its options come first (General, Geometry),
   then the save dialog. Wavefront (.obj), Stanford PLY (.ply), FBX and glTF 2.0 export the same way.

   ![File > Export](../media/features/import-export/export-menu.png)

   ![The STL exporter's options](../media/features/import-export/export-options.png)

6. **Export for Babylon.** File > Export > JavaScript (.zip) writes a package that loads in plain Babylon.js. Below its
   checkboxes, its settings are a tree: GPU Engine; Modifier Stack, the scene's own setting saved in the .blend
   (Render, the default, evaluates what Disable in Viewports leaves off, as Blender renders; Viewport leaves it off),
   which the Export editor's Game mode's header shows and sets too; Bundle, on by default, which writes one minified bundle with the
   Babylon.js modules the scene uses, so the page needs no CDN, import map or bundler (Off: ES modules importing
   Babylon module by module), and under it Minify; Control Panel; Branches, which step 9 shows; then Runtime with each
   feature that has a runtime choice and, under
   each, the scene's instances of it, then Units: the scene's units by category, each Blender's code (GPL) or Replaced
   by a unit your page registers, whose code the package then leaves out ([Escaping the GPL](../units/escaping-the-gpl.md)). A setting left unset shows what it inherits greyed, with a linked decorator; hover
   it to see where the value comes from. Unset everywhere, each instance exports with its own
   [runtime](../runtimes.md).

   ![File > Export > JavaScript's settings, inherited](../media/features/import-export/export-javascript.png)

7. **Override.** Set Runtime to Babylon (native): every feature inherits it, and an armature, which does not offer it,
   shows an error icon (its instances export with their own, reported in the Info editor). Right click Rig and choose
   Blender: its field turns teal with the override decorator, as Blender draws an overridden property; Remove Override
   in the same menu, or the decorator, makes it inherit again.

   ![A package-wide runtime and the rig's override](../media/features/import-export/export-javascript-override.png)

8. **Replace units.** Under Units, set Shader Nodes to Replaced: each shader node inherits it, its icon a script for
   your own code instead of Blender's logo. Set Principled BSDF back to Blender (GPL). The package leaves out the
   replaced nodes' code, and your page registers its own units for them
   ([Escaping the GPL](../units/escaping-the-gpl.md)).

   ![Shader nodes replaced but Principled BSDF](../media/features/import-export/export-javascript-units.png)

9. **Branches.** Open the Compositor example and File > Export > JavaScript. Branches lists the parts of the scene a
   package can run in its page (Live), freeze to their evaluated result (Baked, no code of their own shipped) or leave
   out (Off): Modifiers and Geometry Nodes, each with the objects' stacks under it, Curves, Volumes, Post-processing and
   the Compositor, those the scene has. Unset, each takes its default, hover it to see why: a modifier stack is Baked
   (Live with File > Export > JavaScript, Live Modifiers); a Geometry Nodes stack an input or the frame drives is Live,
   one nothing drives, and Smooth by Angle, are Baked, so this package ships none of Blender's Geometry Nodes kernels
   (87 MB); the others are Live. Set Upstairs Bar to Live to run its Smooth by Angle in the page, and Compositor to
   Baked: it still composites, with none of its settings as controls.

   ![Branches: Upstairs Bar Live, the compositor Baked](../media/features/import-export/export-javascript-branches.png)

10. **The page's control panel.** Open the package's page and move the pointer to the canvas's top right corner (or
    tap there): a button shows, which opens the control panel. Custom properties come first, then the materials (those
    you named before Blender's Material.001), each with its nodes, then objects, lights, cameras, the world and the
    scene, every property under Blender's name for it. On Screen, beside Materials, orders the materials by how much of
    the view each covers, its share beside its name (off: the scene's order). Each material's icon takes the colour
    it shows on screen, else its Base Color. What is at Blender's defaults is hidden; All shows it. A swatch opens a
    color picker that changes the scene as you drag. On a touch screen a swipe across a number field covers its range,
    and a second finger slows it. Drag the grip at the header's left to dock the panel to any side of the view (its
    button moves to that side's corner), and drag its inner edge to resize it; the page remembers both. Control Panel,
    in the export's settings, turns the panel off.

    ![The button at the corner](../media/features/import-export/control-panel-button.png)

    ![The control panel](../media/features/import-export/control-panel-open.png)

    ![Each material's icon in the colour it shows on screen](../media/features/import-export/control-panel-material-colours.png)

11. **Drag and type.** Drag a number field sideways as in Blender: Shift for precision, Ctrl to snap, Escape to undo
    the drag. Click it to type a value, with units (20cm) and arithmetic (2 * 3); a rotation is typed in degrees. The
    arrow keys step it, Backspace resets it to the scene's value, Ctrl C and Ctrl V copy and paste it, Ctrl Shift C
    copies its data path for the page's own code (`blend.set(path, value)`). A factor is a slider, a colour a swatch
    with its values under the arrow beside it. Ctrl F searches.

    ![Glow dragged, snapped and undone; Detail dragged](../media/features/import-export/control-panel-drag.gif)

    ![A search](../media/features/import-export/control-panel-search.png)

    ![All, with the properties at Blender's defaults](../media/features/import-export/control-panel-all.png)

    Collections lists the scene's collections as the outliner does, with their colour tags and the count of objects
    each holds. The checkbox excludes a collection, the eye hides it (Shift: with its children) and the camera disables
    it in renders; a collection hidden by one holding it is dimmed. Click a collection's name to show only what its
    objects use, and again to show everything. The icons are Blender's, a unit (`block:icons`) a licence-free package
    replaces with the panel's own. The number beside each name, marked with Bylonder's icon, is its Time Offset: drag it
    to 12 and the collection's objects play their animation 12 frames later, the offsets of nested collections added up.

    ![The Collections view](../media/features/import-export/control-panel-collections.png)

    ![Rain hidden by its eye, then the panel filtered to Street](../media/features/import-export/control-panel-collections.gif)

12. **View and editors.** View plays and pauses the scene's frames, and its slider scrubs them, on the page's one
    clock: everything that moves with the frame follows it. It chooses the camera the page looks through, and how you move it: Fixed (the camera as
    exported), Orbit, Fly (W A S D, E and Q), Walk (at eye height with gravity) and, on a touch screen, Sticks. Navigation,
    in the export's settings under Control Panel, sets the page's first mode and which are offered. Shading, in the
    export's settings, ships Material Preview, Rendered or both, with the largest 3D View's settings for each (its studio
    light, Strength, Rotation, World Opacity and Blur, and whether it uses the scene's world and lights), and sets the
    one the page opens with; with both, View switches between them. The icon beside an
    object, a material or the header opens Babylon's Inspector there, or a node material in the Node Material Editor;
    they load from Babylon's CDN, or from the package with Editors set to In the Package. On a phone one finger scrolls
    the panel or drags a field sideways, and a pinch scales it.

    ![The timeline in View](../media/features/import-export/control-panel-timeline.png)

    ![The rain paused, scrubbed to the last frame, then played](../media/features/import-export/control-panel-timeline.gif)

    ![On a phone: scroll, drag, pinch, then Orbit](../media/features/import-export/control-panel-touch.gif)

    A rig's bone constraints run in the page too: the Rigged Character's arms and legs reach for their IK targets and
    its head turns toward the empty Look as the animation plays, and when the page's code or the panel moves a target,
    the rig follows.

    ![The Rigged Character's animation, then its right hand's IK target and the empty moved by the page's code](../media/features/import-export/character-live.gif)

    Its tail is one B-Bone of eight segments: it bends and curls in the page as in Blender while it swishes.

    ![The Rigged Character's B-Bone tail from the side as the animation plays](../media/features/import-export/character-tail.gif)

    The rig's custom properties are controls too: its `ik_fk.L` switch blends the left arm between FK and IK, and its
    `breathe` slider swells the chest through a shape key; a corrective shape key keeps the elbow's volume as it bends.

    ![The control panel's Rig properties set by the page's code: the left arm from IK to FK and back, the chest breathing](../media/features/import-export/character-controls.gif)

13. **Use it in a game.** Set Scope, at the top of the settings, to Selected Objects: the package holds the selected
    objects and what they need (the parents that place them, their meshes, materials, images, skeletons and
    animation), without the scene's world, camera effects, compositor or collections, and Bundle defaults to off, so
    it loads with your page's own Babylon.js. Its `load` is the one a whole scene has: given an engine, it builds the
    scene in a scene of its own; given `{ scene }`, it adds the objects to yours, as a .glb loads, under a node
    `__root__` turned as glTF's loader turns its root, and `{ scene, root }` hangs that from a node of yours. Both give
    the same controller, with what was added in `blend.entries` (`meshes[0]` is `__root__`) and a playhead of its own.
    `loadAssetContainer(scene)` gives an AssetContainer whose `instantiate()` makes copies as `instantiateModelsToScene`
    does, sharing geometry, materials and textures, each with its own controller. Imported once, the package's
    `bylonder/scene-loader.js` lets Babylon's SceneLoader take its `scene.bylonder` file.

    ```js
    // A .glb                                         // A Bylonder package, Scope Selected Objects
    import '@babylonjs/loaders/glTF';                 import './girl/bylonder/scene-loader.js';
    await ImportMeshAsync('girl.glb', scene);         await ImportMeshAsync('girl/scene.bylonder', scene);
    // or, with its controller:                       import { load } from './girl/scene.js';
                                                      const girl = await load({ scene, root: player });
                                                      girl.play('Walk');
    ```

    The [Noodle Shop](https://propolisa.github.io/bylonder/docs/demos/noodle-shop/) is a small game made this way, in
    [game.js](../demos/noodle-shop/game.js): the Compositor example exported twice. The lane is the scene without the
    woman on a tea break, Scope Scene, built by `load(engine)` with its world, view transform, compositor and camera.
    She is Scope Selected Objects with Animations set to Clips, added with `load({ scene })`; her actions play as her
    controller's clips, and the cup parented to her hand's bone stays in her hand.

    ```js
    const { scene } = await loadLane(engine);
    const girl = await loadGirl({ scene });
    girl.play('Sit', { loop: false }).onAnimationGroupEndObservable.addOnce(() => girl.play('Idle'));
    ```

    Walk with W A S D and drag to look, or on a phone with the left and right thumbs; when a prompt shows, press E or
    tap the button: sit, buy a tea, sip it, and go home. Its sounds are listed in
    [sounds/CREDITS.md](../demos/noodle-shop/sounds/CREDITS.md).

    ![The Noodle Shop](../media/features/import-export/noodle-shop.gif)

14. **Clips.** Open the Nonlinear Animation example and File > Export > JavaScript. Set Animations to Clips: each
    action becomes an animation group of its own, named by the action (Slide, Hop, Turn), as Blender's glTF exporter
    writes a .glb's actions and Babylon's glTF loader names them. Each is the action evaluated alone by Blender over its
    frame range, starting at 0 and waiting to be played; its NLA strip gives how it plays: Hop, an Add strip, is an
    additive group repeated three times, Turn plays at half weight. Both keeps the timeline's group too, and a clip
    playing takes its objects from it. The controller plays them on Babylon's clock and tells markers as they pass:

    ```js
    const box = await load(engine);
    box.play('Slide');                          // as a .glb's animation group plays
    box.play('Hop', { loop: false });           // added on top, once
    box.onMarker.add(({ name, clip }) => console.log(name, clip));
    await box.crossFade('Slide', 'Turn', 0.5);  // weights ramped over half a second
    box.clips();                                // [{ name, group }]
    ```

    ![Animations set to Clips](../media/features/import-export/export-javascript-clips.png)

## Project files

- [import-export.py](../../examples/import-export/import-export.py): writes bust.glb with Blender 5.2's glTF exporter,
  builds the gallery, imports the bust onto the plinth and saves import-export.blend.
- [bust.glb](../../examples/import-export/bust.glb): the asset.
- [import-export.blend](../../examples/import-export/import-export.blend): the file the script saves.
- [index.js](../../examples/import-export/index.js): opens the .blend with Blender's reader.
- [io-fixtures.py](../../tools/blender-reference/io-fixtures.py) and
  [io-addon-fixtures.py](../../tools/blender-reference/io-addon-fixtures.py): the files and Blender's own import results
  the tests compare with ([io-wasm.test.js](../../tests/io-wasm.test.js),
  [io-addons-wasm.test.js](../../tests/io-addons-wasm.test.js)).
- [record-import-export.mjs](../../tools/docs/record-import-export.mjs) and
  [record-export-javascript.mjs](../../tools/docs/record-export-javascript.mjs) (on the Rigged Character and Compositor
  examples):
  record this page's pictures, and [record-control-panel.mjs](../../tools/docs/record-control-panel.mjs) (on the Lava
  example, with custom properties added, and the Compositor example for its materials' colours) the control panel's.
- [export-demo.mjs](../../tools/docs/export-demo.mjs): writes the live demo, the Compositor example's package, to
  [docs/demos/compositor/](../demos/compositor/index.html), and the Noodle Shop's two packages to
  [docs/demos/noodle-shop/](../demos/noodle-shop/index.html), whose page and [game.js](../demos/noodle-shop/game.js)
  are written by hand.
