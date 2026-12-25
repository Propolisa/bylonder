# Python's io and open() for Blender's scripts, over os.path's file system.
from os.path import isfile as _isfile, normpath as _normpath

__pragma__('js', '{}', '/* js-import {files as moduleFiles, fileTimes} from ../port/wasm.js */')


class StringIO:
    def __init__(self, initial=''):
        self.parts = [initial]

    def write(self, text):
        self.parts.append(text)
        return len(text)

    def getvalue(self):
        return ''.join(self.parts)

    def read(self):
        return self.getvalue()

    def close(self):
        pass


BytesIO = StringIO


class _TextFile:
    """A text file read: read, readline, iteration and `with`."""

    def __init__(self, text):
        self.text, self.at = text, 0

    def read(self):
        rest, self.at = self.text[self.at:], len(self.text)
        return rest

    def readline(self):
        end = self.text.find('\n', self.at)
        end = len(self.text) if end < 0 else end + 1
        line, self.at = self.text[self.at:end], end
        return line

    def readlines(self):
        return self.read().splitlines(True)

    def __iter__(self):
        return self

    def __next__(self):
        line = self.readline()
        if not line:
            raise StopIteration()
        return line

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def close(self):
        pass


class _Written:
    """A file being written: its text or bytes go to the module's file system when it closes."""

    def __init__(self, path, start=''):
        self.path, self.parts = path, [start] if start else []

    def write(self, data):
        self.parts.append(data)
        return len(data)

    def writelines(self, lines):
        self.parts.extend(lines)

    def flush(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
        return False

    def close(self):
        _write(self.path, self.parts)


def _write(path, parts):
    __pragma__('js', '{}', 'const data = parts.flatMap ((part) => Array.from (typeof part == "string" ? new TextEncoder ().encode (part) : part)); moduleFiles.set (path, new Uint8Array (data)); fileTimes.set (path, Date.now ());')


def _read(path):
    return __pragma__('js', '{}', 'new TextDecoder ().decode (moduleFiles.get (path))')


def _open(path, mode='r', encoding=None, **kwargs):
    """open() for Blender's scripts: Blender's scripts that hold text (_files), read-only, and the module's files."""
    from _files import scripts
    path = _normpath(str(path))
    here = path not in scripts and _isfile(path)
    if 'w' in mode or 'x' in mode or 'a' in mode:
        if not path.startswith(('/user/', '/tmp/')):
            raise PermissionError('Permission denied: ' + path)
        return _Written(path, _read(path) if 'a' in mode and here else '')
    if not here and path not in scripts:
        raise FileNotFoundError('No such file: ' + path)
    return _TextFile(_read(path) if here else scripts[path])
