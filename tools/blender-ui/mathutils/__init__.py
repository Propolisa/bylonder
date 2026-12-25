# Blender's mathutils (C) for Blender's scripts: Bylonder's module over Blender's math (src/python/mathutils.js).
import mathutils.geometry as geometry

__pragma__('js', '{}', '/* js-import {Vector as JS_Vector, Matrix as JS_Matrix, Euler as JS_Euler, Quaternion as JS_Quaternion, Color as JS_Color} from ../python/mathutils.js */')
Vector = __pragma__('js', '{}', 'JS_Vector')
Matrix = __pragma__('js', '{}', 'JS_Matrix')
Euler = __pragma__('js', '{}', 'JS_Euler')
Quaternion = __pragma__('js', '{}', 'JS_Quaternion')
Color = __pragma__('js', '{}', 'JS_Color')
