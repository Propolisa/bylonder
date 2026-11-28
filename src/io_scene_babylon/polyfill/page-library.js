// SPDX-License-Identifier: GPL-3.0-or-later
// An exported page's Blender library: the package's (node-material-export.js materialLibrary), already parsed, in place
// of the app's, set before any module that compiles shaders as it loads (draw/curves.js) runs. node-materials.js
// imports it first.
import { useLibrary } from '../../nodes/blender/glsl.js';
import * as library from '../../nodes/blender/gpu-library.js';

if (library.symbols) useLibrary(library.symbols);
