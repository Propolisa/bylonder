# Screenshots of Blender's UI in the states of ui-states.json, for the visual parity harness (parity.mjs), taken by
# Blender's own Save Screenshot, with event simulation so the states come from real input:
#   blender --factory-startup --enable-event-simulate START.blend --python ui-shots.py -- OUT_DIR [STATE ...]
#   blender ... ui-shots.py -- OUT_DIR --workspaces PLAN.json (the workspaces parity.mjs compares, with their steps)
# START.blend is the factory startup saved as a file, which skips the splash screen. Coordinates assume a
# 1600 x 950 window at UI scale 1.
import inspect
import json
import os
import re
import shutil
import subprocess
import sys
import traceback
import types

import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import workflows

args = sys.argv[sys.argv.index("--") + 1:]
out, only = args[0], args[1:]
plan = json.load(open(args[2])) if args[1:2] == ["--workspaces"] else None
bpy.context.preferences.view.show_tooltips = False
# UI scale 1 whatever the display's scaling (Windows at 150 % scales Blender's UI by 1.5): Blender's dpi is 72 at scale 1.
view = bpy.context.preferences.view
view.ui_scale *= 72 / bpy.context.preferences.system.dpi
STATES = json.load(open(os.path.join(os.path.dirname(__file__), "ui-states.json")))["states"]

# Header buttons, in window pixels from the bottom left.
FILE_MENU = (42, 938)
OBJECT_MENU = (318, 913)
# The Move tool, the third button of the 3D View's toolbar.
MOVE_TOOL = (30, 772)
# Where the mouse rests, as a fraction of the 3D View from its top left; the same point as parity.mjs uses.
REST = (0.25, 0.75)
# The third channel row's centre below a channel region's top: the search row, two rows, half a row (as parity.mjs).
CHANNEL_ROW_2 = 67


def window():
    return bpy.context.window_manager.windows[0]


# A PNG of nearly no bytes: a window of one color.
BLANK = 25000
reads_window = True


# Blender's own Save Screenshot; with some versions of Mesa it reads the window as black, and the X server has it right.
def save_window(path):
    global reads_window
    if reads_window:
        with bpy.context.temp_override(window=window()):
            bpy.ops.screen.screenshot(filepath=path)
        reads_window = os.path.getsize(path) > BLANK or not shutil.which("import")
    if not reads_window:
        subprocess.run(["import", "-window", "root", "-depth", "8", "-strip", path], check=True)


def area(kind):
    return next(a for a in window().screen.areas if a.type == kind)


def view3d_point(fx, fy):
    region = next(r for r in area("VIEW_3D").regions if r.type == "WINDOW")
    return round(region.x + region.width * fx), round(region.y + region.height * (1 - fy))


def move(x, y):
    window().event_simulate(type="MOUSEMOVE", value="NOTHING", x=x, y=y)


def click(x, y):
    move(x, y)
    window().event_simulate(type="LEFTMOUSE", value="PRESS", x=x, y=y)
    window().event_simulate(type="LEFTMOUSE", value="RELEASE", x=x, y=y)


def shift_click(x, y):
    move(x, y)
    window().event_simulate(type="LEFTMOUSE", value="PRESS", x=x, y=y, shift=True)
    window().event_simulate(type="LEFTMOUSE", value="RELEASE", x=x, y=y, shift=True)


# The text a key types, which numeric input reads.
TEXT = {"MINUS": "-", "PERIOD": ".", "ZERO": "0", "ONE": "1", "TWO": "2", "THREE": "3", "FOUR": "4", "FIVE": "5", "SIX": "6",
        "SEVEN": "7", "EIGHT": "8", "NINE": "9"}


def text(type):
    return {"unicode": TEXT[type]} if type in TEXT else {}


# A key press with the mouse at (x, y): simulated events carry their own mouse position.
def key(type, x, y, **modifiers):
    move(x, y)
    window().event_simulate(type=type, value="PRESS", x=x, y=y, **modifiers)
    window().event_simulate(type=type, value="RELEASE", x=x, y=y, **{k: v for k, v in modifiers.items() if k != "unicode"})


# A point of the scene in window pixels, as the 3D View shows it.
def view3d_project(co):
    view = area("VIEW_3D")
    region = next(r for r in view.regions if r.type == "WINDOW")
    p = location_3d_to_region_2d(region, view.spaces.active.region_3d, co)
    return round(region.x + p.x), round(region.y + p.y)


def outliner_point(fx, fy):
    region = next(r for r in area("OUTLINER").regions if r.type == "WINDOW")
    return round(region.x + region.width * fx), round(region.y + region.height * (1 - fy))


def rest():
    move(*view3d_point(*REST))


def add_subdivision():
    cube = bpy.data.objects["Cube"]
    with bpy.context.temp_override(window=window(), object=cube, active_object=cube):
        bpy.ops.object.modifier_add(type="SUBSURF")
    area("PROPERTIES").spaces.active.context = "MODIFIER"


def material_slots():
    cube = bpy.data.objects["Cube"]
    with bpy.context.temp_override(window=window(), object=cube, active_object=cube):
        for _ in range(2):
            bpy.ops.object.material_slot_add()
    cube.active_material_index = 0
    area("PROPERTIES").spaces.active.context = "MATERIAL"


def add_geometry_nodes():
    cube = bpy.data.objects["Cube"]
    with bpy.context.temp_override(window=window(), object=cube, active_object=cube):
        bpy.ops.object.modifier_add(type="NODES")
    area("PROPERTIES").spaces.active.context = "MODIFIER"


# The cube's location keyed at frames 1 and 40, then an area (the Timeline's) showing another editor.
def animation_editor(ui_type, kind="DOPESHEET_EDITOR"):
    cube = bpy.data.objects["Cube"]
    cube.keyframe_insert("location", frame=1)
    cube.location = (2, 0, 1)
    cube.keyframe_insert("location", frame=40)
    bpy.context.scene.frame_set(1)
    area(kind).ui_type = ui_type
# The sidebar of an area's editor on a tab (Region.active_panel_category).
def sidebar_tab(kind, category):
    region = next(r for r in area(kind).regions if r.type == "UI")
    region.active_panel_category = category


# The Graph Editor in the 3D View's area with a Generator and an Envelope added to the active F-Curve (X Location) by
# graph.fmodifier_add, as its Add Modifier menu adds them, its sidebar on the Modifiers tab.
def graph_fmodifiers():
    animation_editor("FCURVES", "VIEW_3D")
    graph = area("GRAPH_EDITOR")
    with bpy.context.temp_override(window=window(), area=graph, region=next(r for r in graph.regions if r.type == "WINDOW")):
        for type in ("GENERATOR", "ENVELOPE"):
            bpy.ops.graph.fmodifier_add(type=type, only_active=True)
    later(0.3, lambda: sidebar_tab("GRAPH_EDITOR", "Modifiers"))


# A driver on the cube's Y location (driver_add), the Drivers editor in the 3D View's area, the driver clicked in its
# channel list (the third row) to make it active, its sidebar on the Drivers tab.
def drivers_editor():
    bpy.data.objects["Cube"].driver_add("location", 1)
    view = area("VIEW_3D")
    view.ui_type = "DRIVERS"
    def click_driver():
        region = next(r for r in area("GRAPH_EDITOR").regions if r.type == "CHANNELS")
        click(region.x + 80, region.y + region.height - CHANNEL_ROW_2)
    later(0.5, click_driver)
    later(1.0, lambda: sidebar_tab("GRAPH_EDITOR", "Drivers"))


# The cube's location keyed, the 3D View's area a Dope Sheet in a mode (SpaceDopeSheetEditor.ui_mode).
def dope_sheet_mode(mode):
    def setup():
        view = area("VIEW_3D")
        animation_editor("DOPESHEET", "VIEW_3D")
        view.spaces.active.ui_mode = mode
    return setup


def properties_tab(name, tab):
    """The object made active and selected alone, and the Properties editor on a tab."""
    def setup():
        layer = window().view_layer
        for ob in layer.objects:
            ob.select_set(ob.name == name, view_layer=layer)
        layer.objects.active = bpy.data.objects[name]
        area("PROPERTIES").spaces.active.context = tab
    return setup


def click_tool():
    # A toolbar button takes events once a redraw after the hover has made it active.
    for i, (kind, value) in enumerate([("MOUSEMOVE", "NOTHING"), ("LEFTMOUSE", "PRESS"), ("LEFTMOUSE", "RELEASE")]):
        bpy.app.timers.register(lambda kind=kind, value=value: window().event_simulate(type=kind, value=value, x=MOVE_TOOL[0], y=MOVE_TOOL[1]) and None,
                                first_interval=0.1 + 0.3 * i)


def set_tool(name):
    with bpy.context.temp_override(window=window(), area=area("VIEW_3D")):
        bpy.ops.wm.tool_set_by_id(name=name)


# A step once the events sent before it are handled.
def later(seconds, step):
    bpy.app.timers.register(lambda: step() and None, first_interval=seconds)


def cursor_tool():
    set_tool("builtin.cursor")
    later(0.5, lambda: click(*view3d_point(0.55, 0.42)))


def inset_tool():
    key("TAB", *view3d_point(*REST))
    later(0.5, lambda: key("A", *view3d_point(*REST)))
    later(1.0, lambda: set_tool("builtin.inset_faces"))


# Edit Mode with everything selected and an Edit Mode tool, the mouse over `anchor` (a scene point) or resting.
def edit_tool(name, anchor=None):
    def setup():
        key("TAB", *view3d_point(*REST))
        later(0.5, lambda: key("A", *view3d_point(*REST)))
        later(1.0, lambda: set_tool(name))
        later(1.5, lambda: move(*(view3d_project(anchor) if anchor else view3d_point(*REST))))
    return setup


# The cube deleted, then an object added by its operator in the 3D View, then Edit Mode, as Delete, the Add menu and
# Tab do in parity.mjs.
def add_and_edit(module, name, **props):
    bpy.data.objects.remove(bpy.data.objects["Cube"])
    view = area("VIEW_3D")
    region = next(r for r in view.regions if r.type == "WINDOW")
    with bpy.context.temp_override(window=window(), area=view, region=region):
        getattr(getattr(bpy.ops, module), name)(**props)
        bpy.ops.object.mode_set(mode="EDIT")


# Keys typed in turn with the mouse resting, as event types ("S", "THREE", "RET"), a quarter second apart so the view
# and a modal operator are ready for each; `shift` holds Shift for the first. Returns the seconds they take.
def keys(*types, start=0.0, shift=False):
    for i, type in enumerate(types):
        later(start + 0.25 * (i + 1), lambda type=type, i=i: key(type, *view3d_point(*REST), shift=shift and i == 0, **text(type)))
    return start + 0.25 * len(types)


# The cube duplicated and moved by typed values (Shift D, then axis and value keys). Returns the seconds it takes.
def duplicate(*moves):
    end = keys("D", *moves[0], "RET", shift=True)
    for move in moves[1:]:
        end = keys("G", *move, "RET", start=end)
    return end


# docs/lava-material.md as parity.mjs makes it through Bylonder's UI (tests/e2e/lava.mjs): the cube deleted, a UV
# sphere with Subdivision Surface and Displace by a new Clouds texture, the Properties editor on the Texture tab.
def displaced_sphere():
    bpy.data.objects.remove(bpy.data.objects["Cube"])
    view = area("VIEW_3D")
    with bpy.context.temp_override(window=window(), area=view, region=next(r for r in view.regions if r.type == "WINDOW")):
        bpy.ops.mesh.primitive_uv_sphere_add()
    sphere = bpy.context.view_layer.objects.active
    sphere.modifiers.new("Subdivision", "SUBSURF")
    sphere.modifiers.new("Displace", "DISPLACE").texture = bpy.data.textures.new("Texture", "CLOUDS")
    # The Texture tab shows once a redraw has found the texture user.
    later(0.5, lambda: setattr(area("PROPERTIES").spaces.active, "context", "TEXTURE"))
    return sphere


# The displaced sphere in Solid shading with Cavity of one type, set as the Viewport Shading popover sets it, framed.
def cavity(kind):
    def setup():
        displaced_sphere()
        shading = area("VIEW_3D").spaces.active.shading
        shading.show_cavity = True
        shading.cavity_type = kind
        later(1.0, lambda: key("NUMPAD_PERIOD", *view3d_point(0.5, 0.5)))
    return setup


# The startup cube over a plane, the cube selected again, with Shadow on, as the Viewport Shading popover sets it.
def shadow_on_plane():
    view = area("VIEW_3D")
    with bpy.context.temp_override(window=window(), area=view, region=next(r for r in view.regions if r.type == "WINDOW")):
        bpy.ops.mesh.primitive_plane_add(size=10, location=(0, 0, -1))
    cube = bpy.data.objects["Cube"]
    bpy.context.active_object.select_set(False)
    cube.select_set(True)
    bpy.context.view_layer.objects.active = cube
    view.spaces.active.shading.show_shadows = True


# The displaced sphere with Shadow on, framed.
def shadow_sphere():
    displaced_sphere()
    area("VIEW_3D").spaces.active.shading.show_shadows = True
    later(1.0, lambda: key("NUMPAD_PERIOD", *view3d_point(0.5, 0.5)))


# Then the Shading workspace and a new material with the lava nodes, placed as lava.mjs places them.
def lava_material():
    sphere = displaced_sphere()
    material = bpy.data.materials.new("Material")
    sphere.data.materials.append(material)
    nodes, links = material.node_tree.nodes, material.node_tree.links
    principled = nodes["Principled BSDF"]
    coord, noise, ramp, detail, bump = (nodes.new(idname) for idname in
                                        ("ShaderNodeTexCoord", "ShaderNodeTexNoise", "ShaderNodeValToRGB", "ShaderNodeTexNoise", "ShaderNodeBump"))
    for node, location in [(coord, (-900, 200)), (noise, (-650, 300)), (ramp, (-400, 300)), (detail, (-650, -50)), (bump, (-400, -100))]:
        node.location = location
    noise.noise_dimensions = detail.noise_dimensions = "4D"
    detail.inputs["Detail"].default_value = 8.0
    ramp.color_ramp.elements[1].color = (1.0, 0.117, 0.0, 1.0)
    ramp.color_ramp.elements[0].position = 0.5
    principled.inputs["Base Color"].default_value = (0.003, 0.003, 0.003, 1.0)
    for a, output, b, input in [(coord, "Object", noise, "Vector"), (coord, "Object", detail, "Vector"), (noise, "Fac", ramp, "Fac"),
                                (ramp, "Color", principled, "Emission Color"), (noise, "Fac", principled, "Emission Strength"),
                                (detail, "Fac", bump, "Height"), (bump, "Normal", principled, "Normal")]:
        links.new(a.outputs[output], b.inputs[input])
    window().workspace = bpy.data.workspaces["Shading"]
    # The view framed on the sphere (View Selected over the 3D Viewport), so the material fills it.
    later(1.0, lambda: key("NUMPAD_PERIOD", *view3d_point(0.5, 0.5)))


SETUP = {
    "startup": lambda: None,
    "object-menu": lambda: click(*OBJECT_MENU),
    "file-menu": lambda: click(*FILE_MENU),
    "add-menu": lambda: key("A", *view3d_point(0.5, 0.5), shift=True),
    "edit-mode": lambda: key("TAB", *view3d_point(*REST)),
    "modifier-tab": add_subdivision,
    "graph-editor": lambda: animation_editor("FCURVES"),
    "dope-sheet": lambda: animation_editor("DOPESHEET"),
    "graph-editor-large": lambda: animation_editor("FCURVES", "VIEW_3D"),
    "graph-fmodifiers": graph_fmodifiers,
    "drivers-editor": drivers_editor,
    "action-editor": dope_sheet_mode("ACTION"),
    "object-tab": properties_tab("Cube", "OBJECT"),
    "material-tab": material_slots,
    "geometry-nodes-modifier": add_geometry_nodes,
    "light-data": properties_tab("Light", "DATA"),
    "camera-data": properties_tab("Camera", "DATA"),
    "toolbar": click_tool,
    "cursor-tool": cursor_tool,
    "inset-tool": inset_tool,
    "loop-cut-tool": edit_tool("builtin.loop_cut", (1, 1, 0)),
    "spin-tool": edit_tool("builtin.spin"),
    "poly-build-tool": edit_tool("builtin.poly_build", (1, 1, 0)),
    "sidebar-item": lambda: key("N", *view3d_point(*REST)),
    "curve-edit": lambda: add_and_edit("curve", "primitive_bezier_circle_add"),
    "text-edit": lambda: add_and_edit("object", "text_add"),
    "scripting": lambda: setattr(window(), "workspace", bpy.data.workspaces["Scripting"]),
    "outliner-expanded": lambda: key("A", *outliner_point(0.5, 0.5), shift=True),
    "outline-scale-3": lambda: keys("S", "THREE", "RET"),
    "outline-active-selected": lambda: later(duplicate(("Y", "THREE")) + 0.5, lambda: shift_click(*view3d_point(0.5, 0.5))),
    "outline-occluded": lambda: duplicate(("Y", "THREE"), ("X", "MINUS", "TWO")),
    "xray": lambda: later(0.25, lambda: key("Z", *view3d_point(*REST), alt=True)),
    "displaced-sphere": displaced_sphere,
    "lava-material": lava_material,
    "solid-object-color": lambda: setattr(area("VIEW_3D").spaces.active.shading, "color_type", 'OBJECT'),
    "solid-random-color": lambda: setattr(area("VIEW_3D").spaces.active.shading, "color_type", 'RANDOM'),
    "solid-single-color": lambda: setattr(area("VIEW_3D").spaces.active.shading, "color_type", 'SINGLE'),
    "solid-world-background": lambda: setattr(area("VIEW_3D").spaces.active.shading, "background_type", 'WORLD'),
    "solid-viewport-background": lambda: setattr(area("VIEW_3D").spaces.active.shading, "background_type", 'VIEWPORT'),
    "solid-backface-culling": lambda: setattr(area("VIEW_3D").spaces.active.shading, "show_backface_culling", True),
    "solid-outline": lambda: setattr(area("VIEW_3D").spaces.active.shading, "show_object_outline", True),
    "solid-cavity-world": cavity("WORLD"),
    "solid-cavity-screen": cavity("SCREEN"),
    "solid-cavity-both": cavity("BOTH"),
    "solid-shadow": shadow_on_plane,
    "solid-shadow-sphere": shadow_sphere,
}


def steps():
    for state in STATES:
        if only and state["id"] not in only:
            continue
        with bpy.context.temp_override(window=window()):
            bpy.ops.wm.read_homefile()
        yield 1.0
        rest()
        yield 0.3
        SETUP[state["id"]]()
        # Seconds to settle: the sidebar fades in slowly under Xvfb.
        yield state.get("settle", 1.5)
        # Draws what the last events changed: Blender redraws on events, and the last ones can be handled after.
        for a in window().screen.areas:
            a.tag_redraw()
        yield 0.5
        save_window(os.path.join(out, state["id"] + ".png"))
        areas[state["id"]] = [
            {"type": a.type, "x": a.x, "y": window().height - a.y - a.height, "width": a.width, "height": a.height}
            for a in window().screen.areas
        ]
        print("shot", state["id"], flush=True)
    with open(AREAS, "w") as file:
        json.dump(areas, file, indent=1)
    bpy.ops.wm.quit_blender()


# Area rectangles per state from the top left, for mismatch scores per editor.
AREAS = os.path.join(out, "areas.json")
areas = json.load(open(AREAS)) if os.path.exists(AREAS) else {}


# The workspaces parity.mjs --workspaces compares: each in its startup file as it opens, a picture and its data (areas,
# regions, headers, tools, panels, settings), the same with every sidebar open, then its steps from real input, each
# with a picture and the scene in numbers (workflows.py summary()).
# The panels drawn since the last redraw was asked for: (region, panel class).
DRAWN = set()
# Where the mouse rests, from the window's top left, for Bylonder's to rest at the same place.
MOUSE = [0, 0]


def watch_panels():
    """Keeps which panels' layouts are drawn: the open ones."""
    def drawn(self, context):
        DRAWN.add((context.region.as_pointer(), type(self).__name__))
    for cls in bpy.types.Panel.__subclasses__():
        if hasattr(cls, "draw"):
            cls.append(drawn)


class Recorder:
    """A layout that keeps the menus, popovers, operators and properties drawn in it in order, by identifier, and the
    label each shows."""
    LAYOUTS = {"row", "column", "split", "box", "column_flow", "grid_flow"}
    NAMED = {"menu", "operator", "operator_menu_hold", "operator_menu_enum", "prop", "prop_menu_enum", "prop_search", "prop_with_popover",
             "template_ID", "template_node_tree_interface", "template_search"}
    operator_context = "INVOKE_REGION_WIN"

    def __init__(self):
        self.names, self.labels = [], {}

    def __getattr__(self, name):
        if name in self.LAYOUTS:
            return lambda *_args, **_props: self
        return self.named if name in self.NAMED else lambda *_args, **_props: None

    def template_header(self):
        self.names.append("ui_type")

    def template_edit_mode_selection(self):
        if bpy.context.mode == "EDIT_MESH":
            self.names.append("mesh.select_mode")

    def template_header_3D_mode(self):
        self.template_edit_mode_selection()
        self.names += {"PAINT_TEXTURE": ["use_paint_mask"], "PAINT_VERTEX": ["use_paint_mask", "use_paint_mask_vertex"],
                       "PAINT_WEIGHT": ["use_paint_mask", "use_paint_mask_vertex"]}.get(bpy.context.mode, [])

    def template_asset_shelf_popover(self, *_args, **_props):
        self.names.append("ASSETSHELF_PT_popover_panel")

    def menu_contents(self, name):
        cls = getattr(bpy.types, name)
        cls.draw(Instance(cls, self), bpy.context)

    def popover(self, panel, **_props):
        cls = getattr(bpy.types, panel)
        # Its header's buttons (a toggle) stand before it.
        if hasattr(cls, "draw_header"):
            cls.draw_header(Instance(cls, self, is_popover=True), bpy.context)
        self.names.append(panel)

    def popover_group(self, *, space_type, region_type, context, category):
        wanted = {"bl_space_type": space_type, "bl_region_type": region_type, "bl_context": context, **({"bl_category": category} if category else {})}
        for cls in panel_classes():
            if all(getattr(cls, name, "") == value for name, value in wanted.items()) and not getattr(cls, "bl_parent_id", "") and polled(cls):
                self.popover(cls.__name__)

    def named(self, *args, **props):
        name = next(each for each in (*args, *props.values()) if isinstance(each, str))
        if self.names[-1:] != [name]:
            self.names.append(name)
        struct = getattr(next((each for each in args if not isinstance(each, str)), None), "bl_rna", None)
        self.labels[name] = props.get("text") or (struct.properties[name].name if struct and name in struct.properties else "")
        return ToolName(self.names)


def polled(cls):
    try:
        return not hasattr(cls, "poll") or cls.poll(bpy.context)
    except Exception:
        return False


class ToolName:
    """The properties of an operator button: a tool's is known by its name."""
    def __init__(self, names):
        self.__dict__["names"] = names

    def __setattr__(self, name, value):
        if name == "name" and self.names[-1] == "wm.tool_set_by_id":
            self.names[-1] = value

    def __getattr__(self, _name):
        return self


class Instance:
    """Stands in for a header's or menu's instance: its class's attributes and methods, with a recording layout."""
    def __init__(self, cls, layout, **own):
        self.__dict__.update(cls=cls, layout=layout, **own)

    def __getattr__(self, name):
        value = inspect.getattr_static(self.cls, name)
        return types.MethodType(value, self) if isinstance(value, types.FunctionType) else getattr(self.cls, name)


def header(area, region):
    layout = Recorder()
    for cls in bpy.types.Header.__subclasses__():
        if getattr(cls, "bl_space_type", None) == area.type and getattr(cls, "bl_region_type", "HEADER") == region.type and polled(cls):
            cls.draw(Instance(cls, layout), bpy.context)
    return layout


def topbar_names():
    """The top bar's menus, workspaces by name and buttons (its area is the window's, which bpy does not list)."""
    layout, header = Recorder(), bpy.types.TOPBAR_HT_upper_bar
    layout.menu_contents("TOPBAR_MT_editor_menus")
    layout.names += [workspace.name for workspace in bpy.data.workspaces]
    header.draw_right(Instance(header, layout), bpy.context)
    return layout.names


def tool_names(area):
    from bl_ui.space_toolsystem_common import ToolSelectPanelHelper
    helper, layout = ToolSelectPanelHelper._tool_class_from_space_type(area.type), Recorder()
    if helper:
        helper.draw_cls(layout, bpy.context)
    return layout.names


def choices(struct, name):
    """The values an enum can take now, as the error of a wrong one lists them; none where it cannot be set."""
    try:
        setattr(struct, name, "?")
    except TypeError as error:
        return re.findall(r"'([^']*)'", str(error).split(" not found in ")[-1])
    except AttributeError:
        return []


# The panel contexts of a mode's tools (ED_view3d_buttons_region_layout_ex, buttons_main_region_layout_tool).
MODE_CONTEXTS = {
    "OBJECT": {".objectmode"}, "EDIT_MESH": {".mesh_edit"}, "POSE": {".posemode"}, "SCULPT": {".paint_common", ".sculpt_mode"},
    "PAINT_TEXTURE": {".paint_common", ".imagepaint"}, "PAINT_GREASE_PENCIL": {".paint_common", ".greasepencil_paint"}, "EDIT_GREASE_PENCIL": {".grease_pencil_edit"},
}


def panel_contexts(area):
    space = area.spaces.active
    if area.type == "PROPERTIES" and space.context != "TOOL":
        return {space.context.lower().replace("particles", "particle")}
    if area.type == "IMAGE_EDITOR":
        return {".paint_common_2d", ".imagepaint_2d"} if space.mode == "PAINT" else set()
    return MODE_CONTEXTS.get(bpy.context.mode, set())


def panel_classes():
    """Blender's panels written in Python, in the order they register."""
    import bl_ui
    listed = [cls for module in bl_ui._modules_loaded for cls in getattr(module, "classes", ()) if issubclass(cls, bpy.types.Panel)]
    return listed + [cls for cls in bpy.types.Panel.__subclasses__() if cls not in listed]


def panels(area, region):
    """A region's panels as ED_region_panels_layout chooses them, each with whether it is open."""
    contexts, space_type, region_type = panel_contexts(area), area.type, region.type
    active = region.active_panel_category if region.type == "UI" else None
    if area.type == "PROPERTIES" and region.type == "WINDOW" and area.spaces.active.context == "TOOL":
        space_type, region_type, active = "VIEW_3D", "UI", "Tool"
    found = []
    for cls in panel_classes():
        if getattr(cls, "bl_space_type", None) != space_type or getattr(cls, "bl_region_type", None) != region_type or not cls.is_registered:
            continue
        if getattr(cls, "bl_context", "") and cls.bl_context not in contexts:
            continue
        if active and getattr(cls, "bl_category", active) != active or not hasattr(cls, "bl_label"):
            continue
        if polled(cls):
            found.append((getattr(cls, "bl_order", 0), cls))
    names = {cls.__name__ for _, cls in found}
    is_open = lambda cls: (region.as_pointer(), cls.__name__) in DRAWN
    parent = lambda cls: getattr(cls, "bl_parent_id", None)
    shown = [cls for _, cls in sorted(found, key=lambda each: each[0]) if not parent(cls) or parent(cls) in names]
    by_name = {cls.__name__: cls for cls in shown}
    visible = lambda cls: not parent(cls) or (parent(cls) in by_name and is_open(by_name[parent(cls)]) and visible(by_name[parent(cls)]))
    return [[cls.__name__, is_open(cls)] for cls in shown if visible(cls)]


def area_data(area):
    height = window().height
    rect = lambda each: [each.x, height - each.y - each.height, each.width, each.height]
    data = {"ui_type": area.ui_type, "rect": rect(area), "regions": [], "headers": {}, "labels": {}, "tools": [], "tabs": [], "panels": {}}
    for region in area.regions:
        if region.width <= 1 or region.height <= 1:
            continue
        data["regions"].append({"type": region.type, "rect": rect(region), "alignment": region.alignment})
        with bpy.context.temp_override(window=window(), area=area, region=region):
            if region.type in {"HEADER", "TOOL_HEADER", "FOOTER"}:
                layout = header(area, region)
                data["headers"][region.type], data["labels"] = layout.names, {**data["labels"], **layout.labels}
            elif region.type == "TOOLS":
                data["tools"] = tool_names(area)
            elif region.type == "UI" or area.type == "PROPERTIES":
                data["panels"][region.type] = panels(area, region)
        if region.type == "UI":
            data["tabs"] = choices(region, "active_panel_category")
            data["tab"] = region.active_panel_category if data["tabs"] else None
    if area.type == "PROPERTIES":
        data["tabs"], data["tab"] = choices(area.spaces.active, "context"), area.spaces.active.context
    data["settings"] = workflows.settings(area.spaces.active)
    return data


def screen_data():
    with bpy.context.temp_override(window=window()):
        return {"workspace": window().workspace.name, "mode": bpy.context.mode, "window": [window().width, window().height],
                "mouse": MOUSE[:], "areas": [area_data(area) for area in window().screen.areas]}


def tag_all():
    DRAWN.clear()
    for area in window().screen.areas:
        area.tag_redraw()


def read_bytes(path):
    with open(path, "rb") as file:
        return file.read()


def picture(path):
    """Saves the window once what the last events changed is drawn, a view EEVEE renders once it changes no more: its
    shaders compile and its samples add up over many frames."""
    tag_all()
    yield 0.5
    save_window(path)
    if any(a.type == "VIEW_3D" and a.spaces.active.shading.type in {"MATERIAL", "RENDERED"} for a in window().screen.areas):
        for _ in range(60):
            before = read_bytes(path)
            yield 1.0
            save_window(path)
            if read_bytes(path) == before:
                break


def move_mouse(x, y):
    MOUSE[:] = [x, window().height - y]
    move(x, y)


def main_region(area):
    preview = getattr(area.spaces.active, "view_type", "") == "PREVIEW" or getattr(area.spaces.active, "view", "CLIP") != "CLIP"
    return next(region for region in area.regions if region.type == ("PREVIEW" if preview else "WINDOW"))


def step_area(kind):
    """The largest area of an editor type (Area.ui_type), or the one numbered after it: "VIEW_3D 1"."""
    name, _, index = kind.partition(" ")
    return sorted((a for a in window().screen.areas if a.ui_type == name), key=lambda a: -a.width * a.height)[int(index or 0)]


def step_point(area, at):
    """A step's place in window pixels: fractions of the main region from its top left, a point of the scene, or one of
    the region's own view (a UV map's, a time and channel)."""
    region = main_region(area)
    if isinstance(at, dict) and "point" in at:
        p = location_3d_to_region_2d(region, area.spaces.active.region_3d, at["point"])
        return round(region.x + p.x), round(region.y + p.y)
    if isinstance(at, dict):
        x, y = region.view2d.view_to_region(*at["view"], clip=False)
        return region.x + x, region.y + y
    return round(region.x + region.width * at[0]), round(region.y + region.height * (1 - at[1]))


def step_events(step):
    """Sends a step's input, waiting after each event so Blender has drawn and a running operator is ready."""
    area = step_area(step["in"])
    x, y = step_point(area, step.get("at", [0.5, 0.5]))
    move_mouse(x, y)
    yield 0.1
    if "python" in step:
        region = main_region(area)
        with bpy.context.temp_override(window=window(), area=area, region=region):
            exec(step["python"], {"bpy": bpy, "area": area, "space": area.spaces.active, "context": bpy.context})
            bpy.ops.ed.undo_push(message=step["name"])
        yield 0.2
    held = {name: True for name in step.get("held", [])}
    if "click" in step or "drag" in step:
        window().event_simulate(type="LEFTMOUSE", value="PRESS", x=x, y=y, **held)
        yield 0.1
        for at in step.get("drag", []):
            x, y = step_point(area, at)
            move(x, y)
            yield 0.05
        window().event_simulate(type="LEFTMOUSE", value="RELEASE", x=x, y=y, **held)
        yield 0.2
    for event in step.get("events", []):
        modifiers = {name: True for name in event["modifiers"]}
        key(event["type"], x, y, **modifiers, **({"unicode": event["text"]} if event.get("text") else {}))
        yield 0.15


def open_workspace(entry):
    # The template's startup file, as File > New opens it.
    with bpy.context.temp_override(window=window()):
        bpy.ops.wm.read_homefile(app_template=entry.get("template", ""), use_factory_startup=True)
    yield 1.0
    window().workspace = bpy.data.workspaces[entry["name"]]
    yield 1.0


def workspace_shots(entry):
    folder = os.path.join(out, entry["id"])
    os.makedirs(folder, exist_ok=True)
    save = lambda name: picture(os.path.join(folder, f"blender-{name}.png"))
    yield from open_workspace(entry)
    largest = max(window().screen.areas, key=lambda a: a.width * a.height)
    move_mouse(*step_point(largest, REST))
    yield 1.0
    yield from save("start")
    with bpy.context.temp_override(window=window()):
        result = {"start": {**screen_data(), "topbar": topbar_names(), "summary": workflows.summary()}, "steps": []}
    for area in window().screen.areas:
        if hasattr(area.spaces.active, "show_region_ui"):
            area.spaces.active.show_region_ui = True
    # A sidebar slides in.
    yield 1.5
    yield from save("sidebars")
    result["sidebars"] = screen_data()
    yield from open_workspace(entry)
    for i, step in enumerate(entry["steps"]):
        try:
            yield from step_events(step)
            yield step.get("settle", 0.5)
            yield from save(i)
            with bpy.context.temp_override(window=window()):
                result["steps"].append({"summary": workflows.summary()})
        except Exception as error:
            result["steps"].append({"error": f"{type(error).__name__}: {error}"})
    with open(os.path.join(folder, "blender.json"), "w") as file:
        json.dump(result, file, indent=1, default=str)
    print("workspace", entry["id"], flush=True)


def every_workspace():
    watch_panels()
    for entry in plan:
        try:
            yield from workspace_shots(entry)
        except Exception:
            traceback.print_exc()
    bpy.ops.wm.quit_blender()


queue = every_workspace() if plan else steps()


def advance():
    try:
        return next(queue, None)
    except Exception:
        traceback.print_exc()
        bpy.ops.wm.quit_blender()


bpy.app.timers.register(advance, first_interval=2.0, persistent=True)
