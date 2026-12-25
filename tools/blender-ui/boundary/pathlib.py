# Python's pathlib for Blender's scripts, over os.path's file system: what the pose library and the editors use.
import os


class Path:
    def __init__(self, *parts):
        self.path = os.path.normpath(os.path.join(*[str(part) for part in parts])) if parts else '.'

    def __str__(self):
        return self.path

    def __eq__(self, other):
        return isinstance(other, Path) and self.path == other.path

    def __truediv__(self, other):
        return Path(self.path, str(other))

    @property
    def parent(self):
        return Path(os.path.dirname(self.path))

    @property
    def stem(self):
        return os.path.splitext(os.path.basename(self.path))[0]

    @property
    def suffix(self):
        return os.path.splitext(self.path)[1]

    def exists(self):
        return os.path.exists(self.path)

    def is_file(self):
        return os.path.isfile(self.path)

    def is_dir(self):
        return os.path.isdir(self.path)

    def unlink(self):
        os.remove(self.path)
