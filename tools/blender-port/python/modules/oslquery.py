"""What Blender's add-on for Cycles (cycles/osl.py) asks of Open Shading Language's Python module: a compiled shader's
parameters, read by the library (_cycles.osl_query, tools/blender-port/wasm/cycles-osl.cc)."""
from enum import IntEnum
from types import SimpleNamespace

import _cycles

# OpenImageIO's TypeDesc, whose values the add-on finds through a value of theirs.
BaseType = IntEnum('BaseType', {'INT': 7, 'FLOAT': 11, 'STRING': 13})
Aggregate = IntEnum('Aggregate', {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MATRIX33': 9, 'MATRIX44': 16})
VecSemantics = IntEnum('VecSemantics', {'NOSEMANTICS': 0, 'COLOR': 1, 'POINT': 2, 'VECTOR': 3, 'NORMAL': 4})


def _parameter(name, base, aggregate, semantics, arraylen, value, metadata=(), **flags):
    # A closure has no type: a float's stands in, which nothing asks of it.
    known = BaseType(base) if base in BaseType else BaseType.FLOAT
    type = SimpleNamespace(basetype=known, aggregate=Aggregate(aggregate), vecsemantics=VecSemantics(semantics), arraylen=arraylen)
    return SimpleNamespace(name=name, type=type, value=value, metadata=[_parameter(**m) for m in metadata], **flags)


class OSLQuery:
    def __init__(self, shadername):
        self.parameters = [_parameter(**p) for p in _cycles.osl_query(shadername) or ()]

    def __bool__(self):
        return bool(self.parameters)
