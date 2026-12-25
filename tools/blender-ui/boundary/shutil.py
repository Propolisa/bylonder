# Python's shutil for Blender's scripts, over os.path's file system.
import os

__pragma__('js', '{}', '/* js-import {files as moduleFiles, fileTimes} from ../port/wasm.js */')


def copyfile(source, target):
    if os.path.isdir(target):
        target = os.path.join(target, os.path.basename(source))
    source, target = os.path.normpath(source), os.path.normpath(target)
    if not __pragma__('js', '{}', 'moduleFiles.has (source)'):
        raise FileNotFoundError('No such file: ' + source)
    __pragma__('js', '{}', 'moduleFiles.set (target, moduleFiles.get (source).slice ()); fileTimes.set (target, Date.now ());')
    return target


copy = copyfile


def move(source, target):
    copyfile(source, target)
    os.remove(source)
    return target


def _under(directory):
    return [file for file in os.path._module_names() if file.startswith(os.path.normpath(directory) + '/')]


def copytree(source, target, **kwargs):
    os.makedirs(target)
    for file in _under(source):
        copyfile(file, os.path.normpath(target) + file[len(os.path.normpath(source)):])
    return target


def rmtree(directory, ignore_errors=False, **kwargs):
    for file in _under(directory):
        os.remove(file)
    os.rmdir(directory)
