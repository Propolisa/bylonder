# Python's os.path for Blender's scripts: POSIX path strings, over Blender's scripts where Blender has them (_files,
# written by tree.py, read-only) and the module's file system (port/wasm.js), whose /user the browser keeps.
from _files import files

__pragma__('js', '{}', '/* js-import {files as moduleFiles, fileTimes} from ../port/wasm.js */')

_directories = set()
for _file in files:
    _parts = _file.split('/')
    for _end in range(2, len(_parts)):
        _directories.add('/'.join(_parts[:_end]))
_files_set = set(files)
# Install folders Blender always has, whether Bylonder ships any of what they hold (its core add-ons).
_directories.add('/blender/scripts/addons_core')
sep = '/'


def join(first, *rest):
    out = first
    for part in rest:
        out = part if part.startswith('/') else (out + part if out == '' or out.endswith('/') else out + '/' + part)
    return out


def split(name):
    i = name.rfind('/')
    if i < 0:
        return '', name
    return (name[:i] or '/'), name[i + 1:]


def basename(name):
    return split(name)[1]


def dirname(name):
    return split(name)[0]


def splitext(name):
    base = basename(name)
    dot = base.rfind('.')
    return (name, '') if dot <= 0 else (name[:len(name) - len(base) + dot], base[dot:])


def normpath(name):
    parts = []
    for part in name.split('/'):
        if part == '..' and parts and parts[-1] != '..':
            parts.pop()
        elif part not in ('', '.'):
            parts.append(part)
    return ('/' if name.startswith('/') else '') + '/'.join(parts) or '.'


def abspath(name):
    return normpath(name if name.startswith('/') else '/' + name)


def expanduser(name):
    return name


def isabs(name):
    return name.startswith('/')


def _module_names():
    return __pragma__('js', '{}', 'Array.from (moduleFiles.keys ())')


def isfile(path):
    path = normpath(path)
    return path in _files_set or __pragma__('js', '{}', 'moduleFiles.has (path)')


def isdir(path):
    path = normpath(path)
    return path in _directories or path == '/' or __pragma__('js', '{}', "moduleFiles.keys ().some ((file) => file.startsWith (path + '/'))")


def samefile(a, b):
    return normpath(a) == normpath(b)


def relpath(path, start='/'):
    parts, base = normpath(path).split('/'), normpath(start).split('/')
    same = 0
    while same < min(len(parts), len(base)) and parts[same] == base[same]:
        same += 1
    return '/'.join(['..'] * (len(base) - same) + parts[same:]) or '.'


def commonpath(paths):
    parts = [normpath(path).split('/') for path in paths]
    same = 0
    while len(parts[0]) > same and all([len(p) > same and p[same] == parts[0][same] for p in parts]):
        same += 1
    return '/'.join(parts[0][:same]) or '/'


def commonprefix(paths):
    first, last = min(paths), max(paths)
    same = 0
    while same < len(first) and first[same] == last[same]:
        same += 1
    return first[:same]


def getsize(path):
    path = normpath(path)
    return __pragma__('js', '{}', 'moduleFiles.get (path)?.length ?? 0')


def exists(name):
    return isfile(name) or isdir(name)


def islink(name):
    return False


def getmtime(path):
    """Seconds since 1970; Blender's scripts, which never change once loaded, have none."""
    path = normpath(path)
    return __pragma__('js', '{}', '(fileTimes.get (path) ?? 0) / 1000')


def _mount(directory, names):
    """Folders Bylonder adds to the file system (its examples as Blender's app templates)."""
    for name in names:
        _directories.add(normpath(join(directory, name)))
    parts = normpath(directory).split('/')
    for end in range(2, len(parts) + 1):
        _directories.add('/'.join(parts[:end]))
