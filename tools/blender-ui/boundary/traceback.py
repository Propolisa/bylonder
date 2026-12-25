# Python's traceback for Blender's scripts: the exception an except clause caught last (runtime.js's __pyexcept__), with
# the JS stack it was raised at.
def format_exc(limit=None, chain=True):
    return __pragma__('js', '{}', '(({ __class__, __args__, stack } = {}) => `${__class__?.__name__ ?? "Error"}: ${__args__?.[0] ?? ""}\\n${stack ?? ""}\\n`) (globalThis.__py_caught__)')


def print_exc(limit=None, file=None, chain=True):
    """Told on stderr; a missing add-on is none here: one the tree only lists runs in the module's CPython."""
    if not isinstance(__pragma__('js', '{}', 'globalThis.__py_caught__'), ImportError):
        __pragma__('js', '{}', 'console.error (`Python: ${format_exc ()}`);')
