# Writes Blender's Curve and Text objects as fixtures (tests/fixtures/curves/*.json): each case (an object added by its
# Add operator, settings by RNA path, Edit Mode operators on a selection, modifiers and text on a curve), the Curve's
# splines and text as RNA reads them after it, and the evaluated mesh (positions, edges, faces and corner vertices in
# Blender's element order), as tests/curves-wasm.test.js replays them; and operators.json: the edit data after each of
# Blender's Curve and Font operators (OPERATORS), read in Edit Mode.
# usage: blender -b --factory-startup --python tools/blender-reference/curve-fixtures.py -- OUT_DIR
#   inside an X server, for events.json (EVENTS: the same edits made by input): blender --factory-startup -p 0 0 800 600
#   --enable-event-simulate --python tools/blender-reference/curve-fixtures.py -- OUT_DIR [CASE ...], which keeps the
#   cases not named
import bpy, ctypes, json, os, re, struct, sys, tempfile

out_dir = sys.argv[sys.argv.index("--") + 1]
os.makedirs(out_dir, exist_ok=True)

BEZIER, CIRCLE = "curve.primitive_bezier_curve_add", "curve.primitive_bezier_circle_add"
NURBS, NURBS_CIRCLE, PATH, TEXT = "curve.primitive_nurbs_curve_add", "curve.primitive_nurbs_circle_add", "curve.primitive_nurbs_path_add", "object.text_add"
# The target a case's modifiers and follow_curve name: a Bezier curve, bent.
TARGET = {"add": BEZIER, "set": {"splines[0].bezier_points[1].co": [2.0, 1.0, 0.0], "splines[0].bezier_points[1].handle_left": [1.0, 1.5, 0.0],
                                  "splines[0].bezier_points[1].handle_right": [3.0, 0.5, 0.0]}}
CASES = {
    "bezier": {"add": BEZIER},
    "bezier-bevel": {"add": BEZIER, "set": {"bevel_depth": 0.2, "bevel_resolution": 3}},
    "bezier-extrude": {"add": BEZIER, "set": {"extrude": 0.3}},
    "bezier-extrude-bevel-offset": {"add": BEZIER, "set": {"extrude": 0.2, "bevel_depth": 0.05, "offset": 0.1}},
    "bezier-bevel-caps": {"add": BEZIER, "set": {"bevel_depth": 0.2, "use_fill_caps": True, "resolution_u": 6}},
    "bezier-bevel-factor": {"add": BEZIER, "set": {"bevel_depth": 0.1, "bevel_factor_start": 0.2, "bevel_factor_end": 0.7}},
    "bezier-bevel-profile": {"add": BEZIER, "set": {"bevel_depth": 0.1, "bevel_mode": "PROFILE"}},
    "bezier-tangent-twist": {"add": BEZIER, "set": {"bevel_depth": 0.1, "twist_mode": "TANGENT", "splines[0].bezier_points[0].tilt": 0.7}},
    "bezier-radius": {"add": BEZIER, "set": {"bevel_depth": 0.1, "splines[0].bezier_points[1].radius": 2.5}},
    "bezier-2d": {"add": BEZIER, "set": {"dimensions": "2D", "extrude": 0.1}},
    "circle": {"add": CIRCLE},
    "circle-2d-fill": {"add": CIRCLE, "set": {"dimensions": "2D", "fill_mode": "BOTH"}},
    "circle-2d-front-extrude": {"add": CIRCLE, "set": {"dimensions": "2D", "fill_mode": "FRONT", "extrude": 0.25}},
    "circle-bevel-resolution": {"add": CIRCLE, "set": {"bevel_depth": 0.3, "resolution_u": 3, "bevel_resolution": 1}},
    "nurbs": {"add": NURBS},
    "nurbs-bevel": {"add": NURBS, "set": {"bevel_depth": 0.1, "splines[0].order_u": 3, "splines[0].use_endpoint_u": True}},
    "nurbs-circle": {"add": NURBS_CIRCLE, "set": {"extrude": 0.1}},
    "path": {"add": PATH},
    "path-resolution": {"add": PATH, "set": {"resolution_u": 3, "bevel_depth": 0.05}},
    # Edit Mode operators, on all points (as an Add operator leaves them selected) or on `select`: (spline, point) pairs.
    "edit-subdivide": {"add": BEZIER, "edit": [["curve.subdivide", {"number_cuts": 2}]]},
    "edit-handle-vector": {"add": BEZIER, "edit": [["curve.handle_type_set", {"type": "VECTOR"}]]},
    "edit-handle-auto": {"add": BEZIER, "edit": [["curve.handle_type_set", {"type": "AUTOMATIC"}]]},
    "edit-cyclic": {"add": BEZIER, "edit": [["curve.cyclic_toggle", {}]]},
    "edit-delete-vert": {"add": CIRCLE, "select": [[0, 1]], "edit": [["curve.delete", {"type": "VERT"}]]},
    "edit-delete-segment": {"add": CIRCLE, "select": [[0, 1], [0, 2]], "edit": [["curve.delete", {"type": "SEGMENT"}]]},
    "edit-extrude": {"add": BEZIER, "select": [[0, 1]], "edit": [["curve.extrude", {}], ["transform.translate", {"value": [1.0, 0.5, 0.0]}]]},
    "edit-translate": {"add": BEZIER, "edit": [["transform.translate", {"value": [0.5, 1.0, 0.25]}]]},
    "edit-translate-knot": {"add": BEZIER, "select": [[0, 0]], "edit": [["transform.translate", {"value": [0.0, 1.0, 0.0]}]]},
    "edit-rotate": {"add": CIRCLE, "edit": [["transform.rotate", {"value": 0.5, "orient_axis": "Z"}]]},
    "edit-resize": {"add": CIRCLE, "edit": [["transform.resize", {"value": [2.0, 1.0, 1.0]}]]},
    "edit-switch-direction": {"add": BEZIER, "edit": [["curve.switch_direction", {}]]},
    "edit-spline-poly": {"add": BEZIER, "edit": [["curve.spline_type_set", {"type": "POLY"}]]},
    "edit-spline-nurbs": {"add": BEZIER, "edit": [["curve.spline_type_set", {"type": "NURBS"}]]},
    "edit-duplicate": {"add": BEZIER, "edit": [["curve.duplicate", {}], ["transform.translate", {"value": [0.0, 0.0, 1.0]}]]},
    "edit-add-circle": {"add": BEZIER, "edit": [["curve.primitive_bezier_circle_add", {"radius": 0.5}]]},
    "edit-nurbs-subdivide": {"add": NURBS, "edit": [["curve.subdivide", {"number_cuts": 1}]]},
    "edit-select-invert-delete": {"add": NURBS, "select": [[0, 0]], "edit": [["curve.select_all", {"action": "INVERT"}], ["curve.delete", {"type": "VERT"}]]},
    "text": {"add": TEXT},
    "text-size-shear": {"add": TEXT, "set": {"size": 2.0, "shear": 0.3}},
    "text-lines-spacing": {"add": TEXT, "body": "Hello World\nLine Two", "set": {"space_character": 1.5, "space_word": 2.0, "space_line": 1.2}},
    "text-center": {"add": TEXT, "body": "Ab\nCdef", "set": {"align_x": "CENTER", "align_y": "CENTER"}},
    "text-right-bottom": {"add": TEXT, "body": "Ab\nCdef", "set": {"align_x": "RIGHT", "align_y": "BOTTOM"}},
    "text-justify-box": {"add": TEXT, "body": "The quick brown fox jumps over the lazy dog", "set": {"align_x": "JUSTIFY", "text_boxes[0].width": 6.0}},
    "text-flush-box": {"add": TEXT, "body": "The quick brown fox", "set": {"align_x": "FLUSH", "text_boxes[0].width": 8.0}},
    "text-offset": {"add": TEXT, "set": {"offset_x": 0.5, "offset_y": -0.3}},
    "text-extrude-bevel": {"add": TEXT, "set": {"extrude": 0.1, "bevel_depth": 0.02, "bevel_resolution": 1}},
    "text-underline": {"add": TEXT, "body": "Under", "format": {"use_underline": True}, "set": {"underline_position": -0.1, "underline_height": 0.1}},
    "text-small-caps": {"add": TEXT, "body": "Small Caps", "format": {"use_small_caps": True}, "set": {"small_caps_scale": 0.6}},
    "text-kerning": {"add": TEXT, "body": "AVA", "set": {"body_format[1].kerning": 0.5}},
    "text-box-scale": {"add": TEXT, "body": "Overflowing text in a box", "set": {"overflow": "SCALE", "text_boxes[0].width": 3.0, "text_boxes[0].height": 1.0}},
    "text-box-truncate": {"add": TEXT, "body": "Overflowing text in a box", "set": {"overflow": "TRUNCATE", "text_boxes[0].width": 3.0, "text_boxes[0].height": 1.0}},
    "text-edit": {"add": TEXT, "edit": [["font.delete", {"type": "PREVIOUS_OR_SELECTION"}], ["font.text_insert", {"text": "xt é!"}],
                                        ["font.line_break", {}], ["font.text_insert", {"text": "Two"}], ["font.move", {"type": "PREVIOUS_WORD"}],
                                        ["font.move_select", {"type": "LINE_BEGIN"}], ["font.style_toggle", {"style": "BOLD"}]]},
    "text-edit-select-all-delete": {"add": TEXT, "edit": [["font.select_all", {}], ["font.delete", {"type": "PREVIOUS_OR_SELECTION"}],
                                                       ["font.text_insert", {"text": "New"}]]},
    "text-follow-curve": {"add": TEXT, "target": TARGET, "set": {"follow_curve": "TARGET"}},
    "text-curve-modifier": {"add": TEXT, "target": TARGET, "modifiers": [["CURVE", {"object": "TARGET"}]]},
    "text-curve-modifier-extrude": {"add": TEXT, "target": TARGET, "set": {"extrude": 0.05}, "modifiers": [["CURVE", {"object": "TARGET", "deform_axis": "POS_X"}]]},
}


# Edit data the operators below run on: steps from an empty scene, ending in Edit Mode with nothing selected. Settings
# in SENTINELS place the fields RNA does not give (edit_state).
EDIT = ["object.mode_set", {"mode": "EDIT"}]
NONE = ["curve.select_all", {"action": "DESELECT"}]
ALL = ["curve.select_all", {"action": "SELECT"}]
SURFACE = "surface.primitive_nurbs_surface_surface_add"
SCENES = {
    "bezier": [[BEZIER, {}], EDIT, ["curve.subdivide", {"number_cuts": 3}], NONE],
    "nurbs": [[NURBS, {}], EDIT, ["curve.subdivide", {"number_cuts": 1}], NONE],
    "two": [[BEZIER, {}], EDIT, [NURBS, {"location": [0, 3, 0]}], [CIRCLE, {"location": [4, 0, 0]}], NONE],
    "poly": [[BEZIER, {}], EDIT, ["curve.subdivide", {"number_cuts": 5}], ["curve.spline_type_set", {"type": "POLY"}], NONE],
    "surface": [[SURFACE, {}], EDIT, NONE],
    "text": [[TEXT, {}], EDIT, ["font.select_all", {}], ["font.delete", {"type": "SELECTION"}], ["font.text_insert", {"text": "Hello wide World"}],
             ["font.line_break", {}], ["font.text_insert", {"text": "Two é"}], ["font.move", {"type": "TEXT_BEGIN"}]],
}
MOVE = {"TRANSFORM_OT_translate": {"value": [0.5, -0.25, 1.0]}}
WORD = ["font.move_select", {"type": "NEXT_WORD"}]
# Name: [scene, selected (spline, point) pairs, steps].
OPERATORS = {
    "cyclic_toggle": ["bezier", [[0, 1]], [["curve.cyclic_toggle", {}]]],
    "cyclic_toggle-v": ["surface", [[0, 1]], [["curve.cyclic_toggle", {"direction": "CYCLIC_V"}]]],
    "de_select_first": ["two", [], [ALL, ["curve.de_select_first", {}]]],
    "de_select_last": ["two", [], [ALL, ["curve.de_select_last", {}]]],
    "decimate": ["bezier", [], [ALL, ["curve.decimate", {"ratio": 0.6}]]],
    "delete-vert": ["bezier", [[0, 2]], [["curve.delete", {"type": "VERT"}]]],
    "delete-segment": ["bezier", [[0, 1], [0, 2]], [["curve.delete", {"type": "SEGMENT"}]]],
    "delete-surface": ["surface", [[0, 0], [0, 1], [0, 2], [0, 3]], [["curve.delete", {"type": "VERT"}]]],
    "dissolve_verts": ["bezier", [[0, 1], [0, 3]], [["curve.dissolve_verts", {}]]],
    "duplicate": ["two", [[0, 0], [0, 1], [1, 2]], [["curve.duplicate", {}]]],
    "duplicate_move": ["two", [[0, 0], [2, 1]], [["curve.duplicate_move", MOVE]]],
    "extrude": ["bezier", [[0, 4]], [["curve.extrude", {}]]],
    "extrude-surface": ["surface", [[0, 0], [0, 1], [0, 2], [0, 3]], [["curve.extrude", {}]]],
    "extrude_move": ["two", [[0, 1], [1, 3]], [["curve.extrude_move", MOVE]]],
    **{f"handle_type_set-{type.lower()}": ["bezier", [[0, 1], [0, 2]], [["curve.handle_type_set", {"type": type}]]]
       for type in ("AUTOMATIC", "VECTOR", "ALIGNED", "FREE_ALIGN", "TOGGLE_FREE_ALIGN")},
    "hide": ["two", [[0, 0], [1, 1]], [["curve.hide", {}]]],
    "hide-unselected": ["two", [[0, 0], [1, 1]], [["curve.hide", {"unselected": True}]]],
    "reveal": ["two", [[0, 0], [1, 1]], [["curve.hide", {}], ["curve.reveal", {}]]],
    "make_segment": ["nurbs", [], [["curve.duplicate", {}], ALL, ["curve.de_select_first", {}], ["curve.duplicate", {}], ["curve.make_segment", {}]]],
    "make_segment-two": ["bezier", [[0, 0], [0, 4]], [["curve.make_segment", {}]]],
    "match_texture_space": ["bezier", [], [["curve.match_texture_space", {}]]],
    "normals_make_consistent": ["bezier", [[0, 1]], [["curve.handle_type_set", {"type": "FREE_ALIGN"}], ["curve.normals_make_consistent", {"calc_length": True}]]],
    "radius_set": ["two", [[0, 1], [1, 2]], [["curve.radius_set", {"radius": 2.5}]]],
    **{f"select_all-{action.lower()}": ["two", [[0, 1]], [["curve.select_all", {"action": action}]]] for action in ("TOGGLE", "SELECT", "INVERT")},
    "select_more": ["poly", [[0, 2]], [["curve.select_more", {}]]],
    "select_more-surface": ["surface", [[0, 5]], [["curve.select_more", {}]]],
    "select_less": ["poly", [[0, 1], [0, 2], [0, 3], [0, 4]], [["curve.select_less", {}]]],
    "select_linked": ["two", [[1, 1]], [["curve.select_linked", {}]]],
    "select_next": ["poly", [[0, 2]], [["curve.select_next", {}]]],
    "select_previous": ["poly", [[0, 2]], [["curve.select_previous", {}]]],
    "select_random": ["poly", [], [["curve.select_random", {"ratio": 0.5, "seed": 3}]]],
    **{f"select_similar-{type.lower()}": ["two", [[1, 1]], [["curve.radius_set", {"radius": 2}], ["curve.select_similar", {"type": type, "threshold": 0.2}]]]
       for type in ("TYPE", "RADIUS", "WEIGHT", "DIRECTION")},
    "separate": ["two", [[1, 0], [1, 1], [1, 2], [1, 3]], [["curve.separate", {}]]],
    "shade_flat": ["two", [[0, 1]], [["curve.shade_flat", {}]]],
    "shade_smooth": ["two", [[0, 1]], [["curve.shade_flat", {}], ["curve.shade_smooth", {}]]],
    "smooth": ["bezier", [[0, 1], [0, 2]], [["curve.smooth", {}]]],
    "smooth_radius": ["poly", [[0, 1], [0, 2], [0, 3]], [["curve.radius_set", {"radius": 3}], ALL, ["curve.de_select_first", {}], ["curve.de_select_last", {}], ["curve.smooth_radius", {}]]],
    "smooth_tilt": ["bezier", [[0, 1]], [["transform.tilt", {"value": 1.0}], ALL, ["curve.de_select_first", {}], ["curve.smooth_tilt", {}]]],
    "smooth_weight": ["bezier", [[0, 1]], [["curve.spline_weight_set", {"weight": 0.7}], ALL, ["curve.de_select_first", {}], ["curve.smooth_weight", {}]]],
    "spin": ["surface", [[0, 0], [0, 1], [0, 2], [0, 3]], [["curve.spin", {"center": [0, 0, 0], "axis": [0, 0, 1]}]]],
    **{f"spline_type_set-{scene}-{type.lower()}": [scene, [], [ALL, ["curve.spline_type_set", {"type": type, "use_handles": handles}]]]
       for scene, type, handles in (("bezier", "POLY", False), ("bezier", "NURBS", True), ("poly", "BEZIER", False), ("nurbs", "POLY", False), ("nurbs", "BEZIER", True))},
    "spline_weight_set": ["two", [[0, 1], [1, 2]], [["curve.spline_weight_set", {"weight": 0.4}]]],
    "split": ["bezier", [[0, 1], [0, 2]], [["curve.split", {}]]],
    "subdivide": ["two", [[0, 0], [0, 1], [1, 1], [1, 2]], [["curve.subdivide", {"number_cuts": 2}]]],
    "subdivide-surface": ["surface", [], [ALL, ["curve.subdivide", {"number_cuts": 1}]]],
    "switch_direction": ["two", [[0, 0], [1, 0]], [["curve.switch_direction", {}]]],
    "tilt": ["bezier", [[0, 1], [0, 2]], [["transform.tilt", {"value": 0.5}]]],
    "tilt_clear": ["bezier", [[0, 1], [0, 2]], [["transform.tilt", {"value": 0.5}], NONE, ALL, ["curve.de_select_first", {}], ["curve.tilt_clear", {}]]],
    "vertex_add": ["bezier", [[0, 4]], [["curve.vertex_add", {"location": [2, 1, 0.5]}]]],
    "vertex_add-new": ["nurbs", [], [["curve.vertex_add", {"location": [2, 1, 0.5]}], ["curve.vertex_add", {"location": [3, 1, 0.5]}]]],
    "radius": ["bezier", [[0, 1], [0, 2]], [["transform.transform", {"mode": "CURVE_SHRINKFATTEN", "value": [1.7, 0, 0, 0]}]]],
    "translate": ["two", [[0, 1], [1, 0], [2, 2]], [["transform.translate", {"value": [0.5, 1, 0.25]}]]],
    "rotate": ["two", [[0, 1], [1, 0], [2, 2]], [["transform.rotate", {"value": 0.5, "orient_axis": "Z"}]]],
    "resize": ["two", [[0, 1], [0, 0], [2, 2]], [["transform.resize", {"value": [2, 1, 1]}]]],
    **{f"add-{idname.split('primitive_')[1]}": [scene, [], [[idname, {"radius": 0.5, "location": [1, 2, 3], "rotation": [0, 0.5, 0]}]]]
       for scene, idnames in (("bezier", (BEZIER, CIRCLE, NURBS, NURBS_CIRCLE, PATH)),
                              ("surface", [f"surface.primitive_nurbs_surface_{kind}_add" for kind in ("curve", "circle", "surface", "cylinder", "sphere", "torus")])) for idname in idnames},
    **{f"font-case_set-{case.lower()}": ["text", [], [WORD, ["font.case_set", {"case": case}]]] for case in ("LOWER", "UPPER")},
    "font-case_toggle": ["text", [], [WORD, ["font.case_toggle", {}]]],
    "font-change_character": ["text", [], [["font.move", {"type": "NEXT_CHARACTER"}], ["font.change_character", {"delta": 3}]]],
    "font-change_spacing": ["text", [], [["font.move", {"type": "NEXT_CHARACTER"}], ["font.change_spacing", {"delta": 2}]]],
    **{f"font-delete-{type.lower()}": ["text", [], [["font.move", {"type": "NEXT_WORD"}], ["font.move", {"type": "NEXT_WORD"}], ["font.delete", {"type": type}]]]
       for type in ("NEXT_CHARACTER", "PREVIOUS_CHARACTER", "NEXT_WORD", "PREVIOUS_WORD", "NEXT_OR_SELECTION", "PREVIOUS_OR_SELECTION")},
    "font-delete-selection": ["text", [], [WORD, ["font.delete", {"type": "SELECTION"}]]],
    "font-line_break": ["text", [], [WORD, ["font.line_break", {}]]],
    **{f"font-move-{type.lower()}": ["text", [], [["font.move", {"type": "NEXT_WORD"}], ["font.move", {"type": type}]]]
       for type in ("LINE_BEGIN", "LINE_END", "TEXT_BEGIN", "TEXT_END", "PREVIOUS_CHARACTER", "NEXT_CHARACTER", "PREVIOUS_WORD", "NEXT_WORD", "PREVIOUS_LINE", "NEXT_LINE", "PREVIOUS_PAGE", "NEXT_PAGE")},
    **{f"font-move_select-{type.lower()}": ["text", [], [["font.move", {"type": "NEXT_WORD"}], ["font.move_select", {"type": type}]]]
       for type in ("LINE_BEGIN", "LINE_END", "TEXT_END", "PREVIOUS_CHARACTER", "NEXT_WORD", "NEXT_LINE")},
    "font-select_all": ["text", [], [["font.select_all", {}]]],
    "font-select_word": ["text", [], [["font.move", {"type": "NEXT_WORD"}], ["font.move", {"type": "NEXT_CHARACTER"}], ["font.select_word", {}]]],
    **{f"font-style_set-{style.lower()}": ["text", [], [WORD, ["font.style_set", {"style": style}]]] for style in ("BOLD", "ITALIC", "UNDERLINE", "SMALL_CAPS")},
    "font-style_set-clear": ["text", [], [WORD, ["font.style_set", {"style": "BOLD"}], ["font.style_set", {"style": "BOLD", "clear": True}]]],
    "font-style_toggle": ["text", [], [WORD, ["font.style_toggle", {"style": "ITALIC"}], ["font.style_toggle", {"style": "UNDERLINE"}], ["font.style_toggle", {"style": "ITALIC"}]]],
    "font-style_toggle-typed": ["text", [], [["font.style_toggle", {"style": "BOLD"}], ["font.text_insert", {"text": "ab"}]]],
    # What is copied is pasted in EVENTS, as Blender has no clipboard in the background.
    "font-text_copy": ["text", [], [WORD, ["font.text_copy", {}]]],
    "font-text_cut": ["text", [], [WORD, ["font.text_cut", {}]]],
    "font-text_insert": ["text", [], [WORD, ["font.text_insert", {"text": "xyzé"}]]],
    "font-text_insert-accent": ["text", [], [["font.text_insert", {"text": "a"}], ["font.text_insert", {"text": "\"", "accent": True}]]],
    "font-text_paste_from_file": ["text", [], [["font.text_paste_from_file", {"filepath": "TEXT_FILE"}]]],
    "font-textbox_add": ["text", [], [["font.textbox_add", {}], ["font.textbox_add", {}]]],
    "font-textbox_remove": ["text", [], [["font.textbox_add", {}], ["font.textbox_remove", {"index": 0}]]],
    "font-open": ["text", [], [["font.open", {"filepath": "FONT_FILE"}]]],
}
# Files the cases read, by the names their properties have.
FILES = {"TEXT_FILE": ("text.txt", b"from a file\nand more"), "FONT_FILE": ("FONT", None)}
SENTINELS = {"render_resolution_u": 77, "render_resolution_v": 78}


def resolve(owner, path):
    """The struct and property name an RNA path (`a.b[1].c`) names, from owner."""
    *parts, name = re.findall(r"(\w+)(?:\[(\d+)\])?", path)
    for part, index in parts:
        owner = getattr(owner, part)
        if index:
            owner = owner[int(index)]
    return owner, name


def set_path(owner, path, value, objects):
    owner, (name, index) = resolve(owner, path)
    value = objects.get(value, value) if isinstance(value, str) else value
    if index:
        getattr(owner, name)[int(index)] = value
    else:
        setattr(owner, name, value)


def add(case, objects):
    module, name = case["add"].split(".")
    getattr(getattr(bpy.ops, module), name)()
    ob = bpy.context.object
    if "body" in case:
        ob.data.body = case["body"]
    for key, value in case.get("format", {}).items():
        for char in ob.data.body_format:
            setattr(char, key, value)
    for path, value in case.get("set", {}).items():
        set_path(ob.data, path, value, objects)
    return ob


r = lambda v: [round(x, 5) for x in v]


def point_data(p, bezier):
    d = {"co": r(p.co), "radius": round(p.radius, 5), "tilt": round(p.tilt, 5), "hide": p.hide}
    if bezier:
        d.update(handle_left=r(p.handle_left), handle_right=r(p.handle_right), handle_left_type=p.handle_left_type,
                 handle_right_type=p.handle_right_type, select_left_handle=p.select_left_handle,
                 select_control_point=p.select_control_point, select_right_handle=p.select_right_handle)
    else:
        d.update(weight=round(p.weight, 5), select=p.select)
    return d


def curve_data(cu):
    d = {"splines": [{"type": s.type, "use_cyclic_u": s.use_cyclic_u, "order_u": s.order_u, "resolution_u": s.resolution_u,
                      "use_endpoint_u": s.use_endpoint_u, "use_bezier_u": s.use_bezier_u, "use_smooth": s.use_smooth,
                      "points": [point_data(p, s.type == "BEZIER") for p in (s.bezier_points if s.type == "BEZIER" else s.points)]}
                     for s in cu.splines],
         "dimensions": cu.dimensions, "use_path": cu.use_path}
    if cu.bl_rna.identifier == "TextCurve":
        d["body"] = cu.body
        d["body_format"] = [[c.use_bold, c.use_italic, c.use_underline, c.use_small_caps, round(c.kerning, 5)] for c in cu.body_format]
    return d


def mesh_data(ob):
    me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    if me is None:
        return None
    return {"positions": [r(v.co) for v in me.vertices], "edges": [list(e.vertices) for e in me.edges],
            "face_offsets": [p.loop_start for p in me.polygons] + [len(me.loops)], "corner_verts": [l.vertex_index for l in me.loops]}


def fields(cu, sentinel, count):
    """The ints that follow a sentinel in the Curve's memory: DNA RNA does not give."""
    memory = ctypes.string_at(cu.as_pointer(), 1000)
    at = memory.index(sentinel) + len(sentinel)
    return list(struct.unpack_from(f"{count}i", memory, at))


def edit_state(ob):
    """An edited curve's or text's data, as CurveObject (src/blenkernel/curve/curve.js) reads it."""
    cu = ob.data
    if ob.type == "FONT":
        cu.offset_y = 1234.5
        # Loads the edit text with its cursor and selection into the Curve; the cursor follows offset_y and linewidth.
        ob.update_from_editmode()
        pos, selstart, selend = fields(cu, struct.pack("f", 1234.5), 4)[1:]
        return {"body": cu.body, "pos": pos, "selstart": selstart, "selend": selend, "boxes": [r((b.x, b.y, b.width, b.height)) for b in cu.text_boxes],
                "format": [[c.use_bold | c.use_italic << 1 | c.use_underline << 2 | c.use_small_caps << 4, c.material_index, round(c.kerning, 5)] for c in cu.body_format],
                "font": cu.font.name}
    splines = [{"type": s.type, "cyclic": [s.use_cyclic_u, s.use_cyclic_v], "size": [s.point_count_u, s.point_count_v], "smooth": s.use_smooth,
                "order": [s.order_u, s.order_v], "resolution": s.resolution_u, "hide": s.hide,
                "points": [[*r(p.handle_left), *r(p.co), *r(p.handle_right), p.handle_left_type, p.handle_right_type, p.select_left_handle, p.select_control_point,
                            p.select_right_handle, round(p.radius, 5), round(p.tilt, 5), round(p.weight_softbody, 5), p.hide] if s.type == "BEZIER" else
                           [*r(p.co), p.select, round(p.radius, 5), round(p.tilt, 5), round(p.weight_softbody, 5), p.hide]
                           for p in (s.bezier_points if s.type == "BEZIER" else s.points)]} for s in cu.splines]
    return {"splines": splines, "active": fields(cu, struct.pack("2h", *SENTINELS.values()), 2), "texspace": [r(cu.texspace_location), r(cu.texspace_size)]}


def run(idname, props):
    module, op = idname.split(".")
    getattr(getattr(bpy.ops, module), op)(**{key: FILES[value][0] if isinstance(value, str) and value in FILES else value for key, value in props.items()} if props else {})


def select(ob, pairs):
    for s, p in pairs:
        spline = ob.data.splines[s]
        if spline.type == "BEZIER":
            point = spline.bezier_points[p]
            point.select_control_point = point.select_left_handle = point.select_right_handle = True
        else:
            spline.points[p].select = True


def write_cases():
    for name, case in CASES.items():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        objects = {}
        if "target" in case:
            objects["TARGET"] = add(case["target"], objects)
            objects["TARGET"].select_set(False)
        ob = add(case, objects)
        if "select" in case or "edit" in case:
            bpy.ops.object.mode_set(mode="EDIT")
            if "select" in case:
                bpy.ops.curve.select_all(action="DESELECT")
                for s, p in case["select"]:
                    spline = ob.data.splines[s]
                    if spline.type == "BEZIER":
                        point = spline.bezier_points[p]
                        point.select_control_point = point.select_left_handle = point.select_right_handle = True
                    else:
                        spline.points[p].select = True
            for idname, props in case.get("edit", []):
                module, op = idname.split(".")
                getattr(getattr(bpy.ops, module), op)(**props)
            bpy.ops.object.mode_set(mode="OBJECT")
        for type, props in case.get("modifiers", []):
            md = ob.modifiers.new(type.title(), type)
            for path, value in props.items():
                set_path(md, path, value, objects)
        data = {"case": case, "curve": curve_data(ob.data), "mesh": mesh_data(ob)}
        with open(os.path.join(out_dir, name + ".json"), "w") as f:
            json.dump(data, f, separators=(",", ":"))


def edited(scene, selected):
    """A scene of SCENES in the empty file, its points selected; the edited object."""
    for idname, props in SCENES[scene]:
        run(idname, props)
    ob = bpy.context.object
    for key, value in SENTINELS.items():
        setattr(ob.data, key, value)
    select(ob, selected)
    return ob


def write_operators():
    folder = tempfile.mkdtemp()
    for key, (file, content) in FILES.items():
        path = os.path.join(folder, file)
        if content:
            with open(path, "wb") as f:
                f.write(content)
        else:
            path = os.path.join(bpy.utils.system_resource("DATAFILES"), "fonts", "DejaVuSansMono.woff2")
        FILES[key] = (path, content)
    results, failed = {}, []
    for name, (scene, selected, steps) in OPERATORS.items():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        try:
            ob = edited(scene, selected)
            for idname, props in steps:
                run(idname, props)
            others = [o for o in bpy.context.scene.objects if o != ob]
            results[name] = {"scene": scene, "select": selected, "steps": steps, "result": edit_state(ob),
                             **({"other": [edit_state(o)["splines"] for o in others]} if others else {})}
        except Exception as error:
            failed.append(f"{name}: {error}")
    with open(os.path.join(out_dir, "operators.json"), "w") as f:
        json.dump({"scenes": SCENES, "operators": results}, f, separators=(",", ":"))
    print("fixtures written", len(CASES), "operators", len(results), "failed", failed)


# The same edit data changed by input, with event simulation, in an orthographic view from the top. An action is a click
# or drag at places (x and y in the object's plane, or a point's (spline, point, part)), a key with the text it types, or
# an operator; "tool" is the 3D View's active tool. Simulated events have no double click and no last
# position, which the Pen tool's drags need.
SHIFT, CTRL, ALT = "LEFT_SHIFT", "LEFT_CTRL", "LEFT_ALT"
CO, LEFT, RIGHT = "co", "handle_left", "handle_right"
EVENTS = {
    "click": {"scene": "poly", "do": [["click", (0, 2, CO)], ["curve.select_nth", {"skip": 1, "nth": 1}]]},
    "click-handle": {"scene": "bezier", "select": [[0, 2]], "do": [["click", (0, 2, RIGHT)]]},
    "click-nothing": {"scene": "two", "select": [[0, 1]], "do": [["click", (-2, 3)]]},
    "click-shift": {"scene": "two", "select": [[0, 1]], "do": [["click", (1, 1, CO), SHIFT], ["click", (2, 0, CO), SHIFT], ["click", (2, 0, CO), SHIFT]]},
    "click-surface": {"scene": "surface", "do": [["click", (0, 5, CO)], ["curve.select_row", {}]]},
    "linked-pick": {"scene": "two", "select": [[0, 1]], "do": [["move", (1, 1, CO)], ["key", "L"], ["move", (0, 0, CO)], ["key", "L", None, SHIFT]]},
    "path-pick": {"scene": "poly", "do": [["click", (0, 1, CO)], ["click", (0, 5, CO), CTRL]]},
    "add-point": {"scene": "bezier", "do": [["click", (0, 4, CO)], ["rightclick", (2, 1), CTRL]]},
    "box": {"scene": "two", "tool": "builtin.select_box", "do": [["drag", [(-2, 2), (0.5, 4.5)]], ["drag", [(3.5, -0.5), (4.5, 1.2)], SHIFT]]},
    "box-key": {"scene": "bezier", "select": [[0, 1]], "do": [["move", (-0.5, -0.5)], ["key", "B"], ["drag", [(-0.4, -0.5), (0.9, 0.5)]]]},
    "lasso": {"scene": "two", "do": [["rightdrag", [(-2, -1), (-2, 4), (0, 4.5), (0, -1)], CTRL]]},
    "circle": {"scene": "two", "do": [["move", (1, 0, CO)], ["key", "C"], ["click", (1, 0, CO)], ["key", "ESC"]]},
    "extrude": {"scene": "bezier", "select": [[0, 4]], "do": [["move", (1, 1)], ["key", "E"], ["move", (1.5, 1.25)], ["move", (2, 1.5)], ["click", (2, 1.5)]]},
    "duplicate": {"scene": "two", "select": [[1, 0], [1, 1]], "do": [["move", (1, 1)], ["key", "D", None, SHIFT], ["move", (1.5, 1.25)], ["move", (2, 1.5)], ["click", (2, 1.5)]]},
    "grab-axis": {"scene": "bezier", "select": [[0, 1]], "do": [["move", (1, 1)], ["key", "G"], ["key", "X"], ["key", "TWO", "2"], ["key", "RET"]]},
    "tilt": {"scene": "bezier", "select": [[0, 1]], "do": [["move", (1, 1)], ["key", "T", None, CTRL], ["key", "THREE", "3"], ["key", "ZERO", "0"], ["key", "RET"]]},
    "radius": {"scene": "bezier", "select": [[0, 1]], "do": [["move", (1, 1)], ["key", "S", None, ALT], ["key", "TWO", "2"], ["key", "RET"]]},
    "hide": {"scene": "two", "select": [[0, 1]], "do": [["move", (1, 1)], ["key", "H"]]},
    "pen": {"scene": "bezier", "select": [[0, 4]], "tool": "builtin.pen",
            "do": [["click", (2, 1)], ["click", (3, 0)], ["click", (0, 2, CO)]]},
    "pen-insert-delete": {"scene": "bezier", "tool": "builtin.pen", "do": [["click", (0, 1, CO), CTRL], ["click", (0, 0, CO)]]},
    "draw": {"scene": "bezier", "tool": "builtin.draw", "do": [["drag", [(-1 + 0.25 * i, 2 + 0.1 * i * (8 - i) / 4) for i in range(9)]]]},
    "text-click": {"scene": "text", "do": [["click", (1.4, 0.2)]]},
    "text-drag": {"scene": "text", "do": [["drag", [(0.7, 0.2), (1.5, 0.2), (2.6, 0.2)]]]},
    "text-type": {"scene": "text", "do": [["move", (1, 1)], ["type", "Ab cé"], ["key", "RET"], ["key", "BACK_SPACE"], ["type", "g x"]]},
    "text-move": {"scene": "text", "do": [["move", (1, 1)], ["key", "RIGHT_ARROW", None, CTRL], ["key", "RIGHT_ARROW", None, SHIFT], ["key", "RIGHT_ARROW", None, SHIFT],
                                                 ["key", "DOWN_ARROW", None, SHIFT]]},
    "text-style": {"scene": "text", "do": [["move", (1, 1)], ["key", "RIGHT_ARROW", None, CTRL, SHIFT], ["key", "B", None, CTRL], ["key", "END"], ["key", "I", None, CTRL], ["type", "it"]]},
    "text-clipboard": {"scene": "text", "do": [["move", (1, 1)], ["key", "RIGHT_ARROW", None, CTRL, SHIFT], ["key", "B", None, CTRL], ["key", "C", None, CTRL], ["key", "END"],
                                                      ["key", "V", None, CTRL], ["key", "A", None, CTRL], ["key", "X", None, CTRL], ["type", "x"], ["key", "V", None, CTRL]]},
    "text-delete": {"scene": "text", "do": [["move", (1, 1)], ["key", "DEL"], ["key", "DEL", None, CTRL], ["key", "END"], ["key", "BACK_SPACE", None, CTRL]]},
}


def write_events():
    """Runs EVENTS in the window (a generator, resumed by a timer after each event)."""
    window = bpy.context.window_manager.windows[0]
    path, names = os.path.join(out_dir, "events.json"), sys.argv[sys.argv.index("--") + 2:]
    results = {}
    if os.path.exists(path):
        with open(path) as f:
            results = json.load(f)["cases"]
    for name in names or EVENTS:
        case = EVENTS[name]
        area = next(a for a in window.screen.areas if a.type == "VIEW_3D")
        region = next(r for r in area.regions if r.type == "WINDOW")
        rv3d = area.spaces.active.region_3d
        with bpy.context.temp_override(window=window, area=area, region=region):
            if bpy.context.object and bpy.context.object.mode != "OBJECT":
                bpy.ops.object.mode_set(mode="OBJECT")
            for ob in list(bpy.data.objects):
                bpy.data.objects.remove(ob)
            # Its Adjust Last Operation panel would take the clicks over it.
            area.spaces.active.show_region_hud = False
            rv3d.view_perspective = "ORTHO"
            rv3d.view_rotation = (1, 0, 0, 0)
            rv3d.view_distance, rv3d.view_location = 12, (1, 1, 0)
            ob = edited(case["scene"], [])
            bpy.ops.wm.tool_set_by_id(name="builtin.select")
        yield 0.5
        events, held = [], []

        def at(place):
            if len(place) == 3:
                spline = ob.data.splines[place[0]]
                point = (spline.bezier_points if spline.type == "BEZIER" else spline.points)[place[1]]
                place = getattr(point, place[2])
            return [round(c) for c in location_3d_to_region_2d(region, rv3d, Vector((*place[:2], 0)))]

        def event(type, value, text=None):
            events.append([type, value, *pointer] + ([text] if text else []))
            if type in (SHIFT, CTRL, ALT):
                (held.append if value == "PRESS" else held.remove)(type)
            window.event_simulate(type=type, value=value, x=region.x + pointer[0], y=region.y + pointer[1], unicode=text, shift=SHIFT in held,
                                  ctrl=CTRL in held, alt=ALT in held)
            return 0.1

        pointer = at((-3, -3))
        # Clicks on nothing first: the window takes the first ones after a mode change for its focus and tool.
        for type, value in (("MOUSEMOVE", "NOTHING"), ("LEFTMOUSE", "PRESS"), ("LEFTMOUSE", "RELEASE"), ("LEFTMOUSE", "PRESS"), ("LEFTMOUSE", "RELEASE")):
            yield event(type, value)
        yield 0.5
        events.clear()
        with bpy.context.temp_override(window=window, area=area, region=region):
            run(*(["font.move", {"type": "TEXT_BEGIN"}] if case["scene"] == "text" else NONE))
            bpy.ops.wm.tool_set_by_id(name=case.get("tool", "builtin.select"))
        select(ob, case.get("select", []))
        for action, *given in case["do"]:
            if "." in action:
                events.append([action, given[0]])
                with bpy.context.temp_override(window=window, area=area, region=region):
                    try:
                        run(action, given[0])
                    except RuntimeError as error:
                        print(name, action, error, flush=True)
                continue
            if action in ("key", "type"):
                keys = [(TYPED.get(c, c.upper()), c) for c in given[0]] if action == "type" else [(given[0], given[1] if len(given) > 1 else None)]
                mods = given[2:] if action == "key" else []
                for mod in mods:
                    yield event(mod, "PRESS")
                for type, text in keys:
                    yield event(type, "PRESS", text)
                    yield event(type, "RELEASE")
            else:
                place, *mods = given
                places = [at(p) for p in place] if "drag" in action else [at(place)]
                # A drag's pointer moves in steps, as a hand's does.
                places = places[:1] + [[a + (b - a) * i // 4 for a, b in zip(p, q)] for p, q in zip(places, places[1:]) for i in range(1, 5)]
                button = "RIGHTMOUSE" if "right" in action else "LEFTMOUSE"
                pointer = places[0]
                yield event("MOUSEMOVE", "NOTHING")
                for mod in mods:
                    yield event(mod, "PRESS")
                if action != "move":
                    yield event(button, "PRESS")
                    for p in places[1:]:
                        pointer = p
                        yield event("MOUSEMOVE", "NOTHING")
                    yield event(button, "RELEASE")
            for mod in reversed(mods):
                yield event(mod, "RELEASE")
            yield 0.5
        results[name] = {"scene": case["scene"], "select": case.get("select", []), **({"tool": case["tool"]} if "tool" in case else {}), "events": events, "result": edit_state(ob)}
        print(name, flush=True)
        view = {"viewmat": [rv3d.view_matrix[r][c] for c in range(4) for r in range(4)], "winmat": [rv3d.window_matrix[r][c] for c in range(4) for r in range(4)],
                "winx": region.width, "winy": region.height, "persp": rv3d.is_perspective}
        # After each case, as a slow machine runs them in several runs.
        with open(path, "w") as f:
            json.dump({"view": view, "scenes": SCENES, "cases": results}, f, separators=(",", ":"))
    print("events written", len(results), flush=True)
    bpy.ops.wm.quit_blender()


TYPED = {" ": "SPACE", "é": "E"}
if bpy.app.background:
    write_cases()
    write_operators()
else:
    from bpy_extras.view3d_utils import location_3d_to_region_2d
    from mathutils import Vector
    # The splash screen would take the first clicks.
    bpy.context.preferences.view.show_splash = False
    queue = write_events()
    bpy.app.timers.register(lambda: next(queue, None), first_interval=2.0, persistent=True)
