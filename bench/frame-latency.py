# Blender's side of bench/frame-latency.mjs, on its default cube scene: the 3D View turned every 4 ms from a timer, 600
# times per run, for each scene, mode and shading (the large scene adds a 512 x 256 UV sphere, as Bylonder's does);
# each change and each viewport draw logged on QPC microseconds, one JSON file per run.
# Environment: LATENCY_OUT (the directory), LATENCY_PLAN (JSON: scenes, modes, shadings, runs).
import bpy, gpu, ctypes, os, json, time, mathutils

OUT, PLAN = os.environ["LATENCY_OUT"], json.loads(os.environ["LATENCY_PLAN"])
STEPS, INTERVAL = 600, 0.004
os.makedirs(OUT, exist_ok=True)


def microseconds():
    if os.name != "nt":
        return time.perf_counter_ns() / 1000
    count, frequency = ctypes.c_int64(), ctypes.c_int64()
    ctypes.windll.kernel32.QueryPerformanceCounter(ctypes.byref(count))
    ctypes.windll.kernel32.QueryPerformanceFrequency(ctypes.byref(frequency))
    return count.value * 1e6 / frequency.value


draws, changes, start = [], [], [0.0]
bpy.types.SpaceView3D.draw_handler_add(lambda: start.__setitem__(0, microseconds()), (), 'WINDOW', 'PRE_VIEW')
bpy.types.SpaceView3D.draw_handler_add(lambda: draws.append((start[0], microseconds())), (), 'WINDOW', 'POST_PIXEL')
CASES = [(s, m, sh, r) for s in PLAN["scenes"] for m in PLAN["modes"] for sh in PLAN["shadings"] for r in range(1, PLAN["runs"] + 1)]


def view():
    win = bpy.context.window_manager.windows[0]
    area = max((a for a in win.screen.areas if a.type == 'VIEW_3D'), key=lambda a: a.width * a.height)
    return win, area, next(r for r in area.regions if r.type == 'WINDOW')


def prepare(scene, mode, shading):
    win, area, region = view()
    with bpy.context.temp_override(window=win, area=area, region=region):
        if scene == 'large' and 'Sphere' not in bpy.data.objects:
            bpy.ops.object.mode_set(mode='OBJECT')
            bpy.ops.mesh.primitive_uv_sphere_add(segments=512, ring_count=256, radius=1.5, location=(3, 0, 0))
        bpy.ops.object.mode_set(mode=mode.upper())
    area.spaces[0].shading.type = shading.upper()


def measure(name, then):
    _, area, region = view()
    view3d = area.spaces[0].region_3d
    base, step_index = view3d.view_rotation.copy(), [0]
    draws.clear()
    changes.clear()

    def write():
        if name:
            with open(os.path.join(OUT, name + ".json"), "w") as f:
                json.dump({"renderer": gpu.platform.renderer_get(), "size": [region.width, region.height], "changes": changes, "draws": draws, "frames": []}, f)
        view3d.view_rotation = base
        then()

    def step():
        i = step_index[0] = step_index[0] + 1
        if i > STEPS:
            bpy.app.timers.register(write, first_interval=0.3)
            return None
        angle = 0.004 * ((i % 60) if (i // 60) % 2 == 0 else 60 - (i % 60))
        view3d.view_rotation = mathutils.Quaternion((0, 0, 1), angle) @ base
        area.tag_redraw()
        changes.append(microseconds())
        return INTERVAL
    bpy.app.timers.register(step, first_interval=0.05)


def screenshot(name):
    win, area, region = view()
    with bpy.context.temp_override(window=win, area=area, region=region):
        bpy.ops.screen.screenshot_area(filepath=os.path.join(OUT, name + ".png"))


VIEW = (1280, 720)


def fit_view(then, tries=0):
    """The 3D View maximized and the window resized until the view draws VIEW pixels, as Bylonder's is; then `then`."""
    win, area, region = view()
    if tries == 0 and len(win.screen.areas) > 1:
        with bpy.context.temp_override(window=win, area=area, region=region):
            bpy.ops.screen.screen_full_area()
    elif (region.width, region.height) == VIEW or tries > 6 or os.name != "nt":
        then()
        return
    elif tries > 0:
        user32, pid, found = ctypes.windll.user32, os.getpid(), []
        callback = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def visit(hwnd, _):
            owner = ctypes.c_ulong()
            user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd), ctypes.byref(owner))
            if owner.value == pid and user32.IsWindowVisible(ctypes.c_void_p(hwnd)):
                found.append(hwnd)
            return True
        user32.EnumWindows(callback(visit), 0)
        rect = (ctypes.c_long * 4)()
        user32.GetWindowRect(ctypes.c_void_p(found[0]), rect)
        width, height = rect[2] - rect[0] + VIEW[0] - region.width, rect[3] - rect[1] + VIEW[1] - region.height
        user32.SetWindowPos(ctypes.c_void_p(found[0]), None, 0, 0, width, height, 0x16)
    bpy.app.timers.register(lambda: fit_view(then, tries + 1) or None, first_interval=0.5)


def settle(then, since=None):
    """Then, once no shader compiles and the viewport has drawn nothing for half a second."""
    now = microseconds()
    busy = bpy.app.is_job_running('SHADER_COMPILATION') or (draws and now - draws[-1][1] < 500000)
    since = None if busy else since or now
    if since and now - since >= 500000:
        then()
        return
    bpy.app.timers.register(lambda: settle(then, since), first_interval=0.05)


def run(index=0):
    if index >= len(CASES):
        bpy.ops.wm.quit_blender()
        return
    scene, mode, shading, r = CASES[index]
    case = f"{scene}-{mode}-{shading}"
    measured = lambda: settle(lambda: measure(f"{case}-{r}", lambda: run(index + 1)))
    if r > 1:
        return measured()
    prepare(scene, mode, shading)
    # Settled, pictured, then a discarded spin compiles whatever only a moving view needs.
    settle(lambda: (screenshot(case), measure(None, measured)))


bpy.context.preferences.inputs.use_mouse_continuous = False
bpy.app.timers.register(lambda: fit_view(lambda: settle(run)) or None, first_interval=2.0)
