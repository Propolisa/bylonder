# Curves and text

Blender's Curve and Text objects (`OB_CURVES_LEGACY`, `OB_FONT`) in Bylonder: Blender's own C++ for the data, its evaluation, Edit Mode and text layout, in the module (`src/bmesh/bmesh.wasm`). Decided 2026-10-28.

## Data

- A curve or text object is a Babylon mesh whose geometry is the mesh Blender evaluates for it. Its Curve data is held in RNA's terms in the object's creation recipe (`metadata.wbCreation.curve`), like a mesh's Mesh data, so undo, saving and duplicating carry it: settings by RNA identifier (`bevel_depth`, `align_x`), splines with their points (`co`, `handle_left`, `handle_left_type`, `select_control_point`), the text with its character formats, text boxes and fonts, and the objects it follows by name (`follow_curve`, `bevel_object`, `taper_object`). See `src/blenkernel/curve/curve.js`.
- In the module the data is a Curve ID in the shared Main (`main_object_add` with `OB_CURVES_LEGACY` or `OB_FONT`, as `BKE_curve_add` makes it). Settings are written at their DNA offsets, which `tools/blender-port/modifier_dna.py SRC curves` reads from `rna_curve.cc` with Clang (`src/makesrna/dna-curves.json`), and described by Blender's RNA (`tools/blender-reference/curves.py`, `rna-curves.json`). Splines and text cross through `tools/blender-port/wasm/curve-api.cc`.
- RNA: `Curve`, `TextCurve`, `Spline`, `BezierSplinePoint`, `SplinePoint`, `TextCharacterFormat`, `TextBox` and `VectorFont` are bound over this data (`src/makesrna/rna-curve.js`); a write re-evaluates the object, or changes the edit data in Edit Mode.

## Evaluation

- Main's depsgraph evaluates a curve or text object (`BKE_displist_make_curveTypes`): text through `BKE_vfont_to_curve` (layout, size, shear, spacing, alignment, text boxes and overflow, offset, underline, small caps, kerning), deform modifiers on the control points, tessellation, bevel, extrude, taper, profile, fill and twist, then the other modifiers on the mesh. A filled, extruded or beveled curve gives a mesh; otherwise the wire of its evaluated curves (`curve_to_wire_mesh`, as Object > Convert makes it), which Bylonder draws as loose edges.
- The objects a curve follows are its pointers in Main (`main-sync.js` `pushCurve`), so the depsgraph evaluates them first and a change to one evaluates its followers again. The view draws the result (`main-view.js`).
- Text along a path: `follow_curve` (Blender's text on a curve) and the Curve modifier (`MOD_curve.cc`, deforming the text's points before tessellation) both run Blender's code.

## Fonts

- FreeType 2.13.3 (Blender's pinned version) is built into the module as a private dependency: only `blenfont` sees its headers, so the rest of the build stays cached. Blender's `blenfont` is built headless (`WITH_HEADLESS`): glyph outlines (`BLF_character_to_curves`) and text drawn into images. Brotli (Blender's pinned version too) reads the WOFF2 fonts Blender ships.
- The built-in font is Blender's `bfont.pfb`, embedded as Blender's datatoc embeds it (`datatoc_bfont_pfb`, fetched at the manifest's tag into the build, outside the source tree) and registered with `BKE_vfont_builtin_register` when types are set up. `G_MAIN` is the module's Main, where `BKE_vfont_builtin_ensure` keeps it.
- Other TrueType, OpenType and Type 1 fonts are VFonts in Main (`font.open`, a read file's).

## Edit Mode

- Edit Mode is Blender's on Main's own object, as a mesh's is (`docs/blender-boundary.md`): `object.mode_set` makes the edit data (`EditNurb`, `EditFont`) and loads it back, Blender's window runs the Curve and Font keymaps, the modes' tools and their modal operators, and undo loads Blender's curve and font undo steps. Nothing of it is the page's but the drawing (`src/editors/object/main-modes.js` names the modes).
- A click and the box, circle and lasso selections are Blender's `view3d` operators, run from the page as in Mesh Edit Mode.
- The overlay (`src/draw/overlay-main-edit.js` with `overlay-edit-curve.js` and `overlay-edit-text.js`) draws Main's edit data after each evaluation: handles in their type's theme colors by the 3D View's Handles setting (a curve's over any surface, as Blender draws them), the lines between NURBS and poly points, the points, the evaluated curve's normals where the 3D View shows them, and for text the cursor and selection where Blender's layout put them. The curve or text itself is Main's evaluated geometry.
- The object's recipe (`metadata.wbCreation.curve`) follows when the mode is left; until then the edit data is ahead of it, as a mesh's edit mesh is. Project code that reads or writes the curve through RNA meanwhile reads and writes the edit data (`src/editors/curve/curve-objects.js`).
- The clipboard is Blender's text clipboard over the browser's (`src/windowmanager/wm-clipboard.js`): pasted text keeps its styles. The key that pastes waits for the browser's paste event, which brings what another program copied without asking for permission; a menu's Paste and the touch bar's Ctrl V read the clipboard first, for which the browser may ask.
- Adding: Object Mode's Add > Curve and Add > Text make a new object whose Curve Blender's own primitive operator fills (`ED_curve_add_nurbs_primitive`), as `curvesurf_prim_add` does for a new object; in Edit Curve mode the primitive joins the edit object.

## Tests

`tools/blender-reference/curve-fixtures.py` runs Blender 5.2.3 on 56 cases (curves with bevel, extrude, offset, caps, bevel factors, profiles, twist, radius, 2D fill; NURBS and paths; Edit Mode operators and transforms on selections; text layout settings, text boxes, formats and editing; text on a curve and the Curve modifier) and writes the splines and the evaluated mesh; on every `curve.*`, `font.*` and `surface.*` operator and writes the edit data after it (`operators.json`); and, with simulated input in its window, on clicks, drags, keys and typing (`events.json`). `tests/curves-wasm.test.js` replays the cases and `tests/editmode-main.test.js` the operators and the input (`tests/curve-edits.js`) on Main's objects in the module, and they compare points, handles, radii, tilts, selection, text, styles, cursor and evaluated meshes (positions within 1e-4). Simulated input has no double click and no drags for the Pen tool, so those are not compared.
