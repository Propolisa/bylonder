# importlib.util for the scripts Blender loads by file (bpy.utils.execfile): a module the tree compiled from that file,
# which loaded with the tree, so executing it again does nothing; or a preset's source (Blender's or the user's), which
# runs each time it executes: assignments, some under an if or its else.
from _files import modules as _modules_by_path
from _modules import _module


class _Script:
    pass


class _Loader:
    def __init__(self, origin):
        self.origin = origin

    def exec_module(self, module):
        if self.origin in _modules_by_path:
            return
        names, taken, quoted = {}, True, False
        for source in _open(self.origin).readlines():
            line = source.strip()
            quoted = quoted != (line.count('"""') == 1)
            if quoted or not line or line.startswith(('#', '"""')) or (source[0].isspace() and not taken):
                continue
            if line.startswith('import '):
                names[line[7:]] = _module(line[7:])
            elif line.startswith('if '):
                taken = _py_eval(line[3:-1], names)
            elif line == 'else:':
                taken = not taken
            else:
                taken = taken or not source[0].isspace()
                _py_exec(line, names)


class ModuleSpec:
    def __init__(self, name, origin):
        self.name, self.origin, self.loader = name, origin, _Loader(origin)


def spec_from_file_location(name, location=None, loader=None, submodule_search_locations=None):
    return ModuleSpec(name, location)


def module_from_spec(spec):
    return _module(_modules_by_path[spec.origin]) if spec.origin in _modules_by_path else _Script()


def find_spec(name, package=None):
    return ModuleSpec(name, None) if _module(name) is not None else None
