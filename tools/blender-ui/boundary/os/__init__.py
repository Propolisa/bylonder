# Python's os for Blender's scripts in the browser, over os.path's file system.
import os.path as path

__pragma__('js', '{}', '/* js-import {files as moduleFiles, fileTimes} from ../port/wasm.js */')

sep = '/'
pathsep = ':'
curdir = '.'
environ = {}


def listdir(directory='.'):
    prefix = path.normpath(directory) + '/'
    return sorted({entry[len(prefix):].split('/')[0] for entry in path.files + sorted(path._directories) + path._module_names() if entry.startswith(prefix)})


class DirEntry:
    def __init__(self, directory, name):
        self.name, self.path = name, path.join(directory, name)

    def is_dir(self):
        return path.isdir(self.path)

    def is_file(self):
        return path.isfile(self.path)


def scandir(directory='.'):
    return [DirEntry(directory, name) for name in listdir(directory)]


def getcwd():
    return '/'


def fspath(name):
    return name


def getenv(key, default=None):
    return environ.get(key, default)


def makedirs(directory, mode=0o777, exist_ok=False):
    parts = path.normpath(directory).split('/')
    for end in range(2, len(parts) + 1):
        path._directories.add('/'.join(parts[:end]))


mkdir = makedirs


def remove(file):
    file = path.normpath(file)
    if not __pragma__('js', '{}', 'moduleFiles.delete (file)'):
        raise FileNotFoundError('No such file: ' + file)


unlink = remove


def rmdir(directory):
    path._directories.discard(path.normpath(directory))


def rename(source, target):
    source, target = path.normpath(source), path.normpath(target)
    if not __pragma__('js', '{}', 'moduleFiles.has (source)'):
        raise FileNotFoundError('No such file: ' + source)
    __pragma__('js', '{}', 'moduleFiles.set (target, moduleFiles.get (source)); moduleFiles.delete (source); fileTimes.set (target, Date.now ());')


def walk(top):
    names = listdir(top)
    directories = [name for name in names if path.isdir(path.join(top, name))]
    out = [(top, directories, [name for name in names if name not in directories])]
    for name in directories:
        out += walk(path.join(top, name))
    return out
